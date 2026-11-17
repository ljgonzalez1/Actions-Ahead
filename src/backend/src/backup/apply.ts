import { BACKUP } from '@plan/config';
import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { TableDef } from '../db/schema.ts';
import { journalPage, pendingTxns, type JournalRow } from './capture.ts';
import { advanceCheckpoint, readCheckpoint } from './checkpoint.ts';
import { BackupFailure, describeFailure, failure, maskKey } from './failure.ts';
import { missingInSchema, REPLICATED_TABLES, replicatedTable, type Q } from './tables.ts';

/**
 * Applying a batch to the backup (REQ_BACKUP_SYNC). One backup transaction per batch:
 *  1. the checkpoint row is locked and compared with what the worker expects (generation and
 *     sequence): if it already moved (a lost answer after a commit, another worker), nothing is
 *     applied again;
 *  2. the journal rows of the batch's transactions are applied in commit order and, inside each
 *     transaction, in the order they were written. Consecutive rows of the same table and kind
 *     with distinct keys go in one statement («runs»). Inserts and updates are upserts of the whole
 *     row and deletes are by key, so applying a batch twice gives the same result (idempotent);
 *  3. every run is verified right after it ran (the backup rows contain the images, deleted keys
 *     are gone) before the next one;
 *  4. the checkpoint advances in the same transaction and the worker's last check runs right before
 *     the commit (a disable or a restore request stops the batch there, at a consistent point).
 * A failure rolls back everything: the checkpoint stays where it was. An incompatibility is located
 * (the failing row is found with savepoints) and described without row values.
 */

export interface BatchTxn {
  txid: number;
  seq: number;
}

export interface BatchPlan {
  fromSeq: number;
  toSeq: number;
  txns: BatchTxn[];
  rows: number;
}

export interface ApplyHooks {
  /** Last check before the commit of the batch: false stops it (rolled back, the checkpoint stays) */
  beforeCommit?: () => Promise<boolean>;
  /** After each statement of the batch (tests inject faults or concurrent requests here) */
  afterStatement?: (info: { table: string; kind: RunKind }) => Promise<void> | void;
  /** After the commit, before the worker hears about it (tests simulate a lost answer here) */
  afterCommit?: () => Promise<void> | void;
  /** The worker is stopping: give up before the commit */
  shouldStop?: () => boolean;
}

export type ApplyOutcome = { kind: 'applied'; toSeq: number; rows: number; txns: number } | { kind: 'moved'; seq: number } | { kind: 'aborted' };

class BatchAborted extends Error {
  override name = 'BatchAborted';
}

/** The next batch after a checkpoint: whole transactions, up to the limits of rows and bytes (null: nothing waits) */
export async function planBatch(main: Q, fromSeq: number): Promise<BatchPlan | null> {
  const txns = await pendingTxns(main, fromSeq, BACKUP.batchMaxTxns);
  if (!txns.length) return null;
  const stats = await sql<{ txid: number; n: number; bytes: number }>`select txid, count(*)::int as n, coalesce(sum(length(image)), 0)::bigint as bytes from backup_journal where txid in (${sql.join(txns.map((t) => t.txid))}) group by txid`.execute(
    main,
  );
  const byTxid = new Map(stats.rows.map((s) => [Number(s.txid), { rows: Number(s.n), bytes: Number(s.bytes ?? 0) }]));
  const chosen: BatchTxn[] = [];
  let rows = 0;
  let bytes = 0;
  for (const t of txns) {
    const s = byTxid.get(t.txid) ?? { rows: 0, bytes: 0 };
    if (chosen.length && (rows + s.rows > BACKUP.batchMaxRows || bytes + s.bytes > BACKUP.batchMaxBytes)) break;
    chosen.push({ txid: t.txid, seq: t.seq });
    rows += s.rows;
    bytes += s.bytes;
  }
  const last = chosen[chosen.length - 1];
  if (!last) return null;
  return { fromSeq, toSeq: last.seq, txns: chosen, rows };
}

export type RunKind = 'upsert' | 'delete' | 'truncate';

interface RunItem {
  key: string;
  image: string | null;
  op: JournalRow['op'];
}

export interface Run {
  table: TableDef;
  kind: RunKind;
  items: RunItem[];
}

/** Groups journal rows into statements, keeping their order (a key appears once per statement) */
export function buildRuns(rows: readonly JournalRow[]): Run[] {
  const runs: Run[] = [];
  let cur: Run | null = null;
  let keys = new Set<string>();
  let bytes = 0;
  const start = (table: TableDef, kind: RunKind): Run => {
    const run: Run = { table, kind, items: [] };
    runs.push(run);
    keys = new Set();
    bytes = 0;
    cur = run;
    return run;
  };
  const push = (table: TableDef, kind: RunKind, item: RunItem) => {
    const size = item.image?.length ?? item.key.length;
    let run: Run | null = cur;
    if (!run || run.table.name !== table.name || run.kind !== kind || keys.has(item.key) || run.items.length >= BACKUP.statementRows || (run.items.length > 0 && bytes + size > BACKUP.statementBytes)) run = start(table, kind);
    run.items.push(item);
    keys.add(item.key);
    bytes += size;
  };
  for (const r of rows) {
    const table = replicatedTable(r.tbl);
    if (!table) throw failure('schema-mismatch', 'incompatible', { table: r.tbl, operation: r.op, detail: 'a table this version does not know' });
    switch (r.op) {
      case 'I':
        push(table, 'upsert', { key: r.newKey ?? '', image: r.image, op: r.op });
        break;
      case 'U':
        // A changed primary key: the old row goes away, the new one comes in
        if (r.oldKey && r.newKey && r.oldKey !== r.newKey) push(table, 'delete', { key: r.oldKey, image: null, op: r.op });
        push(table, 'upsert', { key: r.newKey ?? '', image: r.image, op: r.op });
        break;
      case 'D':
        push(table, 'delete', { key: r.oldKey ?? '', image: null, op: r.op });
        break;
      case 'T':
        start(table, 'truncate').items.push({ key: '', image: null, op: 'T' });
        cur = null;
        break;
    }
  }
  return runs;
}

const keyMatch = (def: TableDef, left: string, right: string) =>
  sql.join(
    def.primaryKey.map((k) => sql`${sql.ref(`${left}.${k}`)} = ${sql.ref(`${right}.${k}`)}`),
    sql` and `,
  );

async function runStatement(trx: Q, live: string, run: Run): Promise<void> {
  const def = run.table;
  const target = sql.id(live, def.name);
  if (run.kind === 'truncate') {
    await sql`delete from ${target}`.execute(trx);
    return;
  }
  if (run.kind === 'delete') {
    const keys = `[${run.items.map((i) => i.key).join(',')}]`;
    await sql`delete from ${target} as b using jsonb_populate_recordset(null::${target}, ${keys}::jsonb) as k where ${keyMatch(def, 'b', 'k')}`.execute(trx);
    return;
  }
  const images = `[${run.items.map((i) => i.image ?? 'null').join(',')}]`;
  const cols = sql.join(def.columns.map((c) => sql.id(c.name)));
  const rest = def.columns.filter((c) => !def.primaryKey.includes(c.name));
  const onConflict = rest.length ? sql`do update set ${sql.join(rest.map((c) => sql`${sql.id(c.name)} = excluded.${sql.id(c.name)}`))}` : sql`do nothing`;
  await sql`insert into ${target} (${cols}) select ${cols} from jsonb_populate_recordset(null::${target}, ${images}::jsonb) with ordinality as r order by r.ordinality on conflict (${sql.join(def.primaryKey.map((k) => sql.id(k)))}) ${onConflict}`.execute(
    trx,
  );
}

/** The run left the backup as the journal says: rows contain their images, deleted keys are gone */
async function verifyRun(trx: Q, live: string, run: Run, seq: number): Promise<void> {
  const def = run.table;
  const target = sql.id(live, def.name);
  let bad = 0;
  if (run.kind === 'truncate') {
    const r = await sql<{ n: number }>`select count(*)::int as n from ${target}`.execute(trx);
    bad = Number(r.rows[0]?.n ?? 0);
  } else if (run.kind === 'delete') {
    const keys = `[${run.items.map((i) => i.key).join(',')}]`;
    const r = await sql<{ n: number }>`select count(*)::int as n from jsonb_populate_recordset(null::${target}, ${keys}::jsonb) as k join ${target} as b on ${keyMatch(def, 'b', 'k')}`.execute(trx);
    bad = Number(r.rows[0]?.n ?? 0);
  } else {
    const images = `[${run.items.map((i) => i.image ?? 'null').join(',')}]`;
    const r = await sql<{
      n: number;
    }>`select count(*)::int as n from jsonb_array_elements(${images}::jsonb) as e(img) cross join lateral jsonb_populate_record(null::${target}, e.img) as f where not exists (select 1 from ${target} as b where ${keyMatch(def, 'b', 'f')} and to_jsonb(b) @> e.img)`.execute(
      trx,
    );
    bad = Number(r.rows[0]?.n ?? 0);
  }
  if (bad > 0) throw failure('verify-mismatch', 'incompatible', { table: def.name, operation: run.items[0]?.op ?? null, failedSeq: seq, detail: `${bad} row(s) differ after applying` });
}

/** Applies a run inside a savepoint; when it is rejected, finds and describes the row that causes it */
async function applyRun(trx: Q, live: string, run: Run, seq: number): Promise<void> {
  await sql`savepoint plan_backup_run`.execute(trx);
  try {
    await runStatement(trx, live, run);
    await verifyRun(trx, live, run, seq);
    await sql`release savepoint plan_backup_run`.execute(trx);
    return;
  } catch (e) {
    const info = describeFailure(e, { table: run.table.name, operation: run.items[0]?.op ?? null, failedSeq: seq });
    if (info.kind !== 'incompatible' || run.items.length <= 1) throw new BackupFailure({ ...info, record: info.record ?? maskKey(run.items[0]?.key ?? null) });
    await sql`rollback to savepoint plan_backup_run`.execute(trx);
    for (const item of run.items) {
      await sql`savepoint plan_backup_row`.execute(trx);
      try {
        const one: Run = { ...run, items: [item] };
        await runStatement(trx, live, one);
        await verifyRun(trx, live, one, seq);
        await sql`release savepoint plan_backup_row`.execute(trx);
      } catch (e2) {
        const row = describeFailure(e2, { table: run.table.name, operation: item.op, failedSeq: seq });
        throw new BackupFailure({ ...row, record: maskKey(item.key) });
      }
    }
    throw new BackupFailure(info);
  }
}

/**
 * Applies one batch. `expected` is the checkpoint the worker believes in; `at` the time written as
 * the moment of the copy. Throws a BackupFailure (or a driver error) when the batch cannot be applied.
 */
export async function applyBatch(main: Db, backup: Db, live: string, expected: { generation: number; seq: number }, plan: BatchPlan, at: string, hooks: ApplyHooks = {}): Promise<ApplyOutcome> {
  let outcome: ApplyOutcome;
  try {
    outcome = await backup.kysely.transaction().execute(async (trx): Promise<ApplyOutcome> => {
      const cp = await readCheckpoint(trx, true);
      if (!cp) throw failure('generation-mismatch', 'incompatible', { detail: 'the backup has no checkpoint: turn it off and on again to rebuild it' });
      if (cp.generation !== expected.generation) throw failure('generation-mismatch', 'incompatible', { detail: `the backup holds generation ${cp.generation}, not ${expected.generation}` });
      if (cp.commitSeq !== expected.seq) return { kind: 'moved', seq: cp.commitSeq };
      const missing = await missingInSchema(trx, live, REPLICATED_TABLES);
      if (missing)
        throw failure('schema-mismatch', 'incompatible', { table: missing.table, column: missing.column, failedSeq: plan.txns[0]?.seq ?? null, detail: missing.column ? 'a column is missing in the backup' : 'a table is missing in the backup' });
      let rows = 0;
      for (const t of plan.txns) {
        let after = 0;
        for (;;) {
          if (hooks.shouldStop?.()) throw new BatchAborted();
          const page = await journalPage(main.kysely, t.txid, after, BACKUP.journalPageRows);
          const lastRow = page[page.length - 1];
          if (!lastRow) break;
          after = lastRow.id;
          for (const run of buildRuns(page)) {
            await applyRun(trx, live, run, t.seq);
            await hooks.afterStatement?.({ table: run.table.name, kind: run.kind });
          }
          rows += page.length;
        }
      }
      await advanceCheckpoint(trx, plan.toSeq, at);
      if (hooks.shouldStop?.() || (hooks.beforeCommit && !(await hooks.beforeCommit()))) throw new BatchAborted();
      return { kind: 'applied', toSeq: plan.toSeq, rows, txns: plan.txns.length };
    });
  } catch (e) {
    if (e instanceof BatchAborted) return { kind: 'aborted' };
    throw e;
  }
  if (outcome.kind === 'applied') await hooks.afterCommit?.();
  return outcome;
}
