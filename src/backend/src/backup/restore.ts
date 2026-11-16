import { BACKUP } from '@plan/config';
import type { BackupTaskProgress } from '@plan/core';
import { sql, type Transaction } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { Database, TableDef } from '../db/schema.ts';
import { rotateSyncEpoch } from '../services/epoch.ts';
import { acquireBarrierLock, lowerBarrier, raiseBarrier, releaseBarrierLock, renewBarrier } from '../services/maintenance.ts';
import { createTriggers, CAPTURE_TRIGGER, TRUNCATE_TRIGGER } from './capture.ts';
import { readCheckpoint } from './checkpoint.ts';
import { failure } from './failure.ts';
import { keysInSchema, S3_KEY_COLUMNS } from './retention.ts';
import { checksumTable, chunkRows, createTableIn, currentSchema, insertJsonRows, keepSequenceAhead, missingInSchema, REPLICATED_TABLES, sequenceIsAhead, syncSequence, type TableSum, uidColumns } from './tables.ts';

/**
 * Restore of the main database from the verified backup (REQ_BACKUP_RESTORE):
 *  1. the backup is read in one REPEATABLE READ transaction whose checkpoint must be the point the
 *     administrator confirmed (and verified); its rows go to a candidate schema of the main database
 *     (the live tables are not touched), with every key and index, so constraints are checked while
 *     loading;
 *  2. the candidate is validated: same rows and checksums as the backup, schema, 64-character uids,
 *     an administrator account, sequences ahead of every id, and the S3 objects it references;
 *  3. the write barrier goes up (HTTP row + exclusive advisory lock, which waits for the writes
 *     that are committing) and ONE transaction on that same connection swaps the tables: the
 *     current ones move to the return-point schema, the candidate ones take their place, the capture
 *     is installed on them, the result is checked (rows, sequences), the journal of the discarded
 *     changes is emptied, the sync epoch rotates (offline queues of the old epoch go to review) and
 *     the task is closed. Either everything is committed or nothing is: the main database is never
 *     half replaced, and on any failure it stays as it was;
 *  4. the barrier comes down. The return point stays until the next restore (or until the admin
 *     discards it).
 * The backup worker does not copy while restoring (it is its own task), so the backup does not move.
 */

export interface RestoreHooks {
  /** Called at each stage; a test throws here to simulate a failure */
  stage?: (stage: RestoreStage) => Promise<void> | void;
  isCancelled?: () => Promise<boolean>;
  onProgress?: (p: BackupTaskProgress) => Promise<void>;
}

export type RestoreStage = 'read' | 'validate' | 'barrier' | 'switch' | 'verify-switch' | 'commit';

export interface RestoreOptions {
  live: string;
  candidate: string;
  returnPoint: string;
  point: { generation: number; seq: number };
  allowMissingObjects: boolean;
  taskId: string;
  at: () => string;
  /** ISO time `ms` from now (the lease of the barrier) */
  inMs: (ms: number) => string;
  /** Keys present in the object store (null: the store cannot be checked here) */
  storedKeys: (() => Promise<Set<string>>) | null;
  /** Writes of the caller inside the switch transaction (closing the task, the incidents, the audit) */
  inSwitch: (trx: Transaction<Database>, result: RestoreResult) => Promise<void>;
  tables?: readonly TableDef[];
  hooks?: RestoreHooks;
}

export interface RestoreResult {
  point: { generation: number; seq: number; at: string | null };
  rows: number;
  tables: number;
  /** Changes committed after the point that were discarded */
  discardedTransactions: number;
  missingObjects: number;
  objectsChecked: boolean;
  /** Rows whose account does not exist (kept, reported) */
  orphanRows: number;
  returnPoint: string;
  epochRotated: boolean;
}

/** Tables whose rows belong to an account through user_id (an orphan is reported, not refused) */
const OWNED_BY_USER = (def: TableDef): boolean => def.name !== 'users' && def.name !== 'audit_log' && def.name !== 'ip_users' && def.columns.some((c) => c.name === 'user_id');

async function stage(hooks: RestoreHooks, s: RestoreStage): Promise<void> {
  await hooks.stage?.(s);
}

async function dropCandidate(main: Db, candidate: string): Promise<void> {
  try {
    await sql`drop schema if exists ${sql.id(candidate)} cascade`.execute(main.kysely);
  } catch {
    /* Best effort: the next restore drops it first anyway */
  }
}

export async function restoreFromBackup(main: Db, backup: Db, opts: RestoreOptions): Promise<RestoreResult> {
  const tables = opts.tables ?? REPLICATED_TABLES;
  const hooks = opts.hooks ?? {};
  const { live, candidate, returnPoint } = opts;
  const cur = await currentSchema(main.kysely);
  if ([live, candidate, returnPoint].includes(cur)) throw failure('restore-invalid', 'failed', { detail: 'the schemas of the restore collide with the schema of the app' });

  await dropCandidate(main, candidate);
  try {
    // 1 · Read the backup at the confirmed point into the candidate
    await stage(hooks, 'read');
    await sql`create schema ${sql.id(candidate)}`.execute(main.kysely);
    for (const t of tables) await createTableIn(main.kysely, candidate, t);
    const expected: Record<string, TableSum> = {};
    let rows = 0;
    let pointAt: string | null = null;
    await backup.kysely
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        const cp = await readCheckpoint(trx);
        if (!cp || !cp.verified) throw failure('restore-invalid', 'failed', { detail: 'the backup has no verified copy' });
        if (cp.generation !== opts.point.generation || cp.commitSeq !== opts.point.seq)
          throw failure('restore-point-changed', 'failed', { detail: `the backup is at ${cp.generation}/${cp.commitSeq}, not at the confirmed ${opts.point.generation}/${opts.point.seq}` });
        pointAt = cp.appliedAt;
        const missing = await missingInSchema(trx, live, tables);
        if (missing) throw failure('schema-mismatch', 'incompatible', { table: missing.table, column: missing.column, detail: 'the backup lacks what this version expects' });
        for (const t of tables) {
          expected[t.name] = await checksumTable(trx, live, t.name);
          await opts.hooks?.onProgress?.({ phase: 'read', table: t.name, done: 0, total: expected[t.name]?.rows ?? 0 });
          const cursor = `plan_restore_${t.name}`;
          await sql`declare ${sql.id(cursor)} no scroll cursor for select to_jsonb(t)::text as r from ${sql.id(live, t.name)} as t`.execute(trx);
          let copied = 0;
          for (;;) {
            if (hooks.isCancelled && (await hooks.isCancelled())) throw failure('cancelled', 'failed', { detail: 'the restore was cancelled' });
            const page = await sql<{ r: string }>`fetch forward ${sql.lit(BACKUP.statementRows)} from ${sql.id(cursor)}`.execute(trx);
            if (!page.rows.length) break;
            for (const chunk of chunkRows(
              page.rows.map((x) => x.r),
              BACKUP.statementRows,
              BACKUP.statementBytes,
            ))
              copied += await insertJsonRows(main.kysely, candidate, t, chunk);
          }
          await sql`close ${sql.id(cursor)}`.execute(trx);
          rows += copied;
        }
      });
    for (const t of tables) await syncSequence(main.kysely, candidate, t);

    // 2 · Validate the candidate
    await stage(hooks, 'validate');
    await hooks.onProgress?.({ phase: 'validate' });
    for (const t of tables) {
      const got = await checksumTable(main.kysely, candidate, t.name);
      const want = expected[t.name];
      if (!want || got.rows !== want.rows || got.sum !== want.sum) throw failure('restore-invalid', 'failed', { table: t.name, detail: 'the candidate differs from the backup' });
      for (const col of uidColumns(t)) {
        const bad = await sql<{ n: number }>`select count(*)::int as n from ${sql.id(candidate, t.name)} where ${sql.id(col)} is not null and ${sql.id(col)} !~ '^[A-Za-z0-9]{64}$'`.execute(main.kysely);
        if (Number(bad.rows[0]?.n ?? 0) > 0) throw failure('restore-invalid', 'failed', { table: t.name, column: col, detail: 'identifiers that are not 64 letters and digits' });
      }
      if (!(await sequenceIsAhead(main.kysely, candidate, t))) throw failure('restore-invalid', 'failed', { table: t.name, detail: 'its sequence is behind its ids' });
    }
    const admins = await sql<{ n: number }>`select count(*)::int as n from ${sql.id(candidate, 'users')} where role = 'admin'`.execute(main.kysely);
    if (Number(admins.rows[0]?.n ?? 0) < 1) throw failure('restore-invalid', 'failed', { table: 'users', detail: 'the backup has no administrator account' });
    let orphanRows = 0;
    for (const t of tables.filter(OWNED_BY_USER)) {
      const r = await sql<{ n: number }>`select count(*)::int as n from ${sql.id(candidate, t.name)} as x where not exists (select 1 from ${sql.id(candidate, 'users')} as u where u.id = x.user_id)`.execute(main.kysely);
      orphanRows += Number(r.rows[0]?.n ?? 0);
    }
    let missingObjects = 0;
    const objectsChecked = opts.storedKeys !== null;
    if (opts.storedKeys) {
      const stored = await opts.storedKeys();
      for (const k of await keysInSchema(main.kysely, candidate, S3_KEY_COLUMNS)) if (!stored.has(k)) missingObjects++;
      if (missingObjects > 0 && !opts.allowMissingObjects) throw failure('restore-objects-missing', 'failed', { detail: `${missingObjects} file(s) the backup references are not in the storage` });
    }
    if (hooks.isCancelled && (await hooks.isCancelled())) throw failure('cancelled', 'failed', { detail: 'the restore was cancelled' });

    // 3 · Barrier and switch, on one connection
    await stage(hooks, 'barrier');
    await hooks.onProgress?.({ phase: 'switch' });
    await raiseBarrier(main.kysely, opts.taskId, opts.at(), opts.inMs(BACKUP.barrierLeaseMs));
    const renew = setInterval(() => void renewBarrier(main.kysely, opts.inMs(BACKUP.barrierLeaseMs)).catch(() => undefined), Math.max(1, Math.floor(BACKUP.barrierLeaseMs / 3)));
    renew.unref();
    try {
      return await main.kysely.connection().execute(async (conn) => {
        await acquireBarrierLock(conn, BACKUP.switchLockTimeoutMs);
        try {
          return await conn.transaction().execute(async (trx) => {
            await sql`select set_config('lock_timeout', ${String(BACKUP.switchLockTimeoutMs)}, true)`.execute(trx);
            await stage(hooks, 'switch');
            await sql`drop schema if exists ${sql.id(returnPoint)} cascade`.execute(trx);
            await sql`create schema ${sql.id(returnPoint)}`.execute(trx);
            for (const t of tables) {
              await sql`alter table ${sql.id(cur, t.name)} set schema ${sql.id(returnPoint)}`.execute(trx);
              await sql`drop trigger if exists ${sql.id(CAPTURE_TRIGGER)} on ${sql.id(returnPoint, t.name)}`.execute(trx);
              await sql`drop trigger if exists ${sql.id(TRUNCATE_TRIGGER)} on ${sql.id(returnPoint, t.name)}`.execute(trx);
              await sql`alter table ${sql.id(candidate, t.name)} set schema ${sql.id(cur)}`.execute(trx);
            }
            await sql`drop schema ${sql.id(candidate)}`.execute(trx);
            // An id used after the point (an account created since, its tokens) is never handed out again
            for (const t of tables) await keepSequenceAhead(trx, cur, t, returnPoint);
            await createTriggers(trx, cur, tables);
            await stage(hooks, 'verify-switch');
            for (const t of tables) {
              const n = await sql<{ n: number }>`select count(*)::bigint as n from ${sql.id(t.name)}`.execute(trx);
              if (Number(n.rows[0]?.n ?? -1) !== (expected[t.name]?.rows ?? -2)) throw failure('restore-invalid', 'failed', { table: t.name, detail: 'the switched table does not have the rows of the backup' });
              if (!(await sequenceIsAhead(trx, cur, t))) throw failure('restore-invalid', 'failed', { table: t.name, detail: 'its sequence is behind its ids after the switch' });
            }
            const discarded = await sql<{ n: number }>`select count(*)::int as n from backup_txn where commit_seq is not null`.execute(trx);
            await sql`delete from backup_journal`.execute(trx);
            await sql`delete from backup_txn`.execute(trx);
            await rotateSyncEpoch(trx);
            const out: RestoreResult = {
              point: { generation: opts.point.generation, seq: opts.point.seq, at: pointAt },
              rows,
              tables: tables.length,
              discardedTransactions: Number(discarded.rows[0]?.n ?? 0),
              missingObjects,
              objectsChecked,
              orphanRows,
              returnPoint,
              epochRotated: true,
            };
            await opts.inSwitch(trx, out);
            await stage(hooks, 'commit');
            return out;
          });
        } finally {
          await releaseBarrierLock(conn).catch(() => undefined);
        }
      });
    } finally {
      clearInterval(renew);
      await lowerBarrier(main.kysely).catch(() => undefined);
    }
  } finally {
    await dropCandidate(main, candidate);
  }
}
