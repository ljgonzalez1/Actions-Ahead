import { BACKUP } from '@plan/config';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database, TableDef } from '../db/schema.ts';
import { currentSchema, quoteIdent, REPLICATED_TABLES, type Q } from './tables.ts';

/**
 * Change capture of the main database (REQ_BACKUP_SYNC): design (b) of the spec, a transactional
 * journal whose sequence follows the real commit order.
 *
 *  · A row trigger on every replicated table writes, in the same transaction as the change, a
 *    journal row (table, operation, primary key before/after, whole new row as JSON) and, once per
 *    transaction, a marker in backup_txn. Whatever API replica writes, the journal is in the shared
 *    database, so it is durable and complete. A rolled-back transaction (or savepoint) takes its
 *    journal rows and marker with it: they never reach the backup.
 *  · A DEFERRABLE INITIALLY DEFERRED constraint trigger on the marker runs at COMMIT time. It takes
 *    a global transaction-scoped advisory lock and only then draws the commit sequence. The lock is
 *    held until the transaction has ended (committed and visible), so the next transaction draws a
 *    larger number only after this one is visible: the sequence equals the commit order (a sequence
 *    drawn when the transaction starts would not prove it). Reading «commit_seq > checkpoint» in any
 *    snapshot therefore never misses a transaction that becomes visible later with a smaller number.
 *  · The same trigger is the database side of the restore's write barrier: it needs the barrier
 *    advisory lock in shared mode, so while a restore holds it exclusively every write of every
 *    replica fails at commit with SQLSTATE PM503 (answered as 503 «maintenance» by the API).
 *
 * Installing the triggers takes table locks, so it waits for the transactions writing those tables:
 * a transaction that wrote a table without the trigger has committed before the trigger exists, which
 * is what makes a clone snapshot taken after the installation consistent with the journal.
 */

export const CAPTURE_TRIGGER = 'plan_backup_capture';
export const TRUNCATE_TRIGGER = 'plan_backup_truncate';
export const COMMIT_TRIGGER = 'plan_backup_commit';
const SEQUENCE = 'backup_commit_seq';
const NOW_TEXT = `to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

function functionsSql(schema: string): string[] {
  const s = quoteIdent(schema);
  const { space, order, barrier } = BACKUP.lockKeys;
  const marker = `
  if current_setting('plan_backup.txid', true) is distinct from x::text then
    insert into ${s}.backup_txn (txid, created_at) values (x, ${NOW_TEXT}) on conflict (txid) do nothing;
    perform set_config('plan_backup.txid', x::text, true);
  end if;`;
  return [
    `create sequence if not exists ${s}.${SEQUENCE}`,
    `create or replace function ${s}.plan_backup_capture() returns trigger language plpgsql as $fn$
declare
  x bigint := txid_current();
  old_row jsonb;
  new_row jsonb;
  old_key text;
  new_key text;
begin${marker}
  if tg_op in ('UPDATE', 'DELETE') then
    old_row := to_jsonb(old);
    select jsonb_object_agg(k, old_row -> k)::text into old_key from unnest(tg_argv) as k;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    new_row := to_jsonb(new);
    select jsonb_object_agg(k, new_row -> k)::text into new_key from unnest(tg_argv) as k;
  end if;
  insert into ${s}.backup_journal (txid, tbl, op, old_key, new_key, image) values (x, tg_table_name, left(tg_op, 1), old_key, new_key, new_row::text);
  return null;
end $fn$`,
    `create or replace function ${s}.plan_backup_capture_truncate() returns trigger language plpgsql as $fn$
declare
  x bigint := txid_current();
begin${marker}
  insert into ${s}.backup_journal (txid, tbl, op) values (x, tg_table_name, 'T');
  return null;
end $fn$`,
    `create or replace function ${s}.plan_backup_commit() returns trigger language plpgsql as $fn$
begin
  if not pg_try_advisory_xact_lock_shared(${space}, ${barrier}) then
    raise exception 'Writes are paused while the database is restored' using errcode = '${BACKUP.maintenanceSqlState}';
  end if;
  perform pg_advisory_xact_lock(${space}, ${order});
  update ${s}.backup_txn set commit_seq = nextval('${s}.${SEQUENCE}'), committed_at = ${NOW_TEXT} where txid = new.txid;
  return null;
end $fn$`,
  ];
}

const isLockTimeout = (e: unknown): boolean => {
  const code = (e as { code?: unknown }).code;
  return code === '55P03' || code === '40P01';
};

/** Runs DDL in a transaction with a short lock wait, again a few times (it yields to the app's writes) */
async function withDdlRetry(db: Kysely<Database>, fn: (trx: Transaction<Database>) => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.transaction().execute(async (trx) => {
        await sql`select set_config('lock_timeout', ${String(BACKUP.captureLockTimeoutMs)}, true)`.execute(trx);
        await fn(trx);
      });
      return;
    } catch (e) {
      if (!isLockTimeout(e) || attempt >= BACKUP.captureAttempts) throw e;
      await new Promise((r) => setTimeout(r, BACKUP.captureLockTimeoutMs / 4));
    }
  }
}

/** Creates the triggers of the tables (and of the marker table) in `schema` */
export async function createTriggers(trx: Q, schema: string, tables: readonly TableDef[] = REPLICATED_TABLES): Promise<void> {
  for (const stmt of functionsSql(schema)) await sql.raw(stmt).execute(trx);
  for (const t of tables) {
    const target = sql.id(schema, t.name);
    const args = sql.join(t.primaryKey.map((k) => sql.lit(k)));
    await sql`drop trigger if exists ${sql.id(CAPTURE_TRIGGER)} on ${target}`.execute(trx);
    await sql`create trigger ${sql.id(CAPTURE_TRIGGER)} after insert or update or delete on ${target} for each row execute function ${sql.id(schema, 'plan_backup_capture')}(${args})`.execute(trx);
    await sql`drop trigger if exists ${sql.id(TRUNCATE_TRIGGER)} on ${target}`.execute(trx);
    await sql`create trigger ${sql.id(TRUNCATE_TRIGGER)} after truncate on ${target} for each statement execute function ${sql.id(schema, 'plan_backup_capture_truncate')}()`.execute(trx);
  }
  const marker = sql.id(schema, 'backup_txn');
  await sql`drop trigger if exists ${sql.id(COMMIT_TRIGGER)} on ${marker}`.execute(trx);
  await sql`create constraint trigger ${sql.id(COMMIT_TRIGGER)} after insert on ${marker} deferrable initially deferred for each row execute function ${sql.id(schema, 'plan_backup_commit')}()`.execute(trx);
}

/** Installs the capture on the app tables (idempotent) */
export async function installCapture(db: Kysely<Database>): Promise<void> {
  const schema = await currentSchema(db);
  await withDdlRetry(db, (trx) => createTriggers(trx, schema));
}

/** Removes the capture (the backup is disabled) and empties the journal: nothing is kept for a copy that stopped */
export async function removeCapture(db: Kysely<Database>): Promise<void> {
  const schema = await currentSchema(db);
  await withDdlRetry(db, async (trx) => {
    for (const t of REPLICATED_TABLES) {
      await sql`drop trigger if exists ${sql.id(CAPTURE_TRIGGER)} on ${sql.id(schema, t.name)}`.execute(trx);
      await sql`drop trigger if exists ${sql.id(TRUNCATE_TRIGGER)} on ${sql.id(schema, t.name)}`.execute(trx);
    }
    await sql`drop trigger if exists ${sql.id(COMMIT_TRIGGER)} on ${sql.id(schema, 'backup_txn')}`.execute(trx);
    await sql`delete from ${sql.id(schema, 'backup_journal')}`.execute(trx);
    await sql`delete from ${sql.id(schema, 'backup_txn')}`.execute(trx);
  });
}

/** Replicated tables of the current schema that have the capture trigger, and whether the commit trigger exists */
export async function captureStatus(q: Q): Promise<{ tables: number; expected: number; commit: boolean }> {
  const r = await sql<{
    tgname: string;
    n: number;
  }>`select t.tgname, count(*)::int as n from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = current_schema() and t.tgname in (${CAPTURE_TRIGGER}, ${COMMIT_TRIGGER}) group by t.tgname`.execute(
    q,
  );
  const count = (name: string) => Number(r.rows.find((x) => x.tgname === name)?.n ?? 0);
  return { tables: count(CAPTURE_TRIGGER), expected: REPLICATED_TABLES.length, commit: count(COMMIT_TRIGGER) > 0 };
}

export async function captureInstalled(q: Q): Promise<boolean> {
  const s = await captureStatus(q);
  return s.commit && s.tables === s.expected;
}

/* ───────── Reading the journal ───────── */

export interface PendingTxn {
  txid: number;
  seq: number;
  committedAt: string | null;
}

export interface JournalRow {
  id: number;
  txid: number;
  tbl: string;
  op: 'I' | 'U' | 'D' | 'T';
  oldKey: string | null;
  newKey: string | null;
  image: string | null;
}

/** The newest committed sequence (what was pruned counts: after a batch the journal may be empty) */
export async function readHead(q: Q): Promise<number> {
  return snapshotPosition(q);
}

/** Committed transactions after a checkpoint, in commit order */
export async function pendingTxns(q: Q, afterSeq: number, limit: number): Promise<PendingTxn[]> {
  const rows = await q.selectFrom('backup_txn').select(['txid', 'commit_seq', 'committed_at']).where('commit_seq', '>', afterSeq).orderBy('commit_seq').limit(limit).execute();
  return rows.map((r) => ({ txid: Number(r.txid), seq: Number(r.commit_seq), committedAt: r.committed_at }));
}

/** What is waiting after a checkpoint: transactions, journal rows and the oldest and newest commit */
export async function pendingSummary(q: Q, afterSeq: number): Promise<{ transactions: number; rows: number; oldestAt: string | null; newestAt: string | null }> {
  const r = await sql<{ n: number; o: string | null; w: string | null }>`select count(*)::int as n, min(committed_at) as o, max(committed_at) as w from backup_txn where commit_seq > ${afterSeq}`.execute(q);
  const rows = await sql<{ n: number }>`select count(*)::int as n from backup_journal j join backup_txn x on x.txid = j.txid where x.commit_seq > ${afterSeq}`.execute(q);
  return { transactions: Number(r.rows[0]?.n ?? 0), rows: Number(rows.rows[0]?.n ?? 0), oldestAt: r.rows[0]?.o ?? null, newestAt: r.rows[0]?.w ?? null };
}

/** A page of the journal rows of one transaction, in the order they were written */
export async function journalPage(q: Q, txid: number, afterId: number, limit: number): Promise<JournalRow[]> {
  const rows = await q.selectFrom('backup_journal').select(['id', 'txid', 'tbl', 'op', 'old_key', 'new_key', 'image']).where('txid', '=', txid).where('id', '>', afterId).orderBy('id').limit(limit).execute();
  return rows.map((r) => ({ id: Number(r.id), txid: Number(r.txid), tbl: r.tbl, op: r.op as JournalRow['op'], oldKey: r.old_key, newKey: r.new_key, image: r.image }));
}

/** Forgets the transactions already in the backup (up to and including `uptoSeq`) */
export async function pruneJournal(q: Q, uptoSeq: number): Promise<void> {
  await sql`delete from backup_journal where txid in (select txid from backup_txn where commit_seq <= ${uptoSeq})`.execute(q);
  await sql`delete from backup_txn where commit_seq <= ${uptoSeq}`.execute(q);
  await sql`update backup_state set pruned_upto = greatest(pruned_upto, ${uptoSeq}) where id = 'main'`.execute(q);
}

/**
 * The capture position of a snapshot: run inside the (repeatable read) transaction of the snapshot.
 * Every transaction with a sequence up to it is in the snapshot, every later one is not.
 */
export async function snapshotPosition(q: Q): Promise<number> {
  const r = await sql<{ p: number | null }>`select greatest(coalesce((select max(commit_seq) from backup_txn), 0), coalesce((select pruned_upto from backup_state where id = 'main'), 0)) as p`.execute(q);
  return Number(r.rows[0]?.p ?? 0);
}
