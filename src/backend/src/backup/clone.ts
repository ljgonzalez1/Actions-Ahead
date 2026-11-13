import { BACKUP } from '@plan/config';
import type { BackupTaskProgress } from '@plan/core';
import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { TableDef } from '../db/schema.ts';
import { snapshotPosition } from './capture.ts';
import { ensureCheckpointTable, writeNewGeneration } from './checkpoint.ts';
import { failure } from './failure.ts';
import { checksumTable, chunkRows, createTableIn, currentSchema, insertJsonRows, REPLICATED_TABLES, schemaFingerprint, type TableSum } from './tables.ts';

/**
 * A full, consistent clone of the main database into the backup (REQ_BACKUP_TOGGLE: turning it on, and the
 * initial clone of REQ_BACKUP_TOGGLE):
 *  1. the capture is already installed (the caller does it first), so every commit from now on is
 *     in the journal;
 *  2. a REPEATABLE READ, read-only transaction on the main database is the snapshot. Inside it the
 *     capture position P is read: every transaction with a sequence ≤ P is in the snapshot and every
 *     later one is not (see capture.ts). The rows, their counts and checksums come from the snapshot;
 *  3. the rows go to a staging schema of the backup database (never the live copy), are counted
 *     and checksummed again and compared;
 *  4. one backup transaction drops the live copy, renames the staging schema to it and writes the
 *     checkpoint (new generation, P, verified). Until that commit the old copy is untouched: a
 *     failure or a crash only leaves a staging schema that the next attempt drops;
 *  5. the worker then applies the journal after P (the writes made during the clone): nothing
 *     committed while cloning is lost.
 * Nothing here writes to the main database: a failing clone only affects the backup.
 */

/**
 * Inside the snapshot transaction the clone never waits for another query on the main database
 * (an embedded single-connection PostgreSQL would wait for itself): progress is reported without
 * waiting and cancellation is read from a flag the caller keeps up to date.
 */
export interface CloneHooks {
  /** After each chunk copied (tests inject failures here; it must not query the main database) */
  afterChunk?: (table: string, copied: number) => Promise<void> | void;
  /** True when the clone must stop (checked before and after the snapshot) */
  isCancelled?: () => Promise<boolean>;
  /** The same, without waiting (checked between chunks inside the snapshot) */
  cancelRequested?: () => boolean;
  /** Progress (not awaited inside the snapshot) */
  onProgress?: (p: BackupTaskProgress) => Promise<void>;
}

function report(hooks: CloneHooks, p: BackupTaskProgress): void {
  void hooks.onProgress?.(p).catch(() => undefined);
}

export interface CloneResult {
  generation: number;
  position: number;
  rows: number;
  tables: Record<string, TableSum>;
}

export interface CloneOptions {
  live: string;
  staging: string;
  generation: number;
  at: () => string;
  tables?: readonly TableDef[];
  hooks?: CloneHooks;
}

async function checkCancelled(hooks: CloneHooks): Promise<void> {
  if (hooks.isCancelled && (await hooks.isCancelled())) throw failure('cancelled', 'failed', { detail: 'the clone was cancelled' });
}

export async function cloneMainToBackup(main: Db, backup: Db, opts: CloneOptions): Promise<CloneResult> {
  const tables = opts.tables ?? REPLICATED_TABLES;
  const hooks = opts.hooks ?? {};
  const { live, staging } = opts;
  await ensureCheckpointTable(backup.kysely);
  await sql`drop schema if exists ${sql.id(staging)} cascade`.execute(backup.kysely);
  await sql`create schema ${sql.id(staging)}`.execute(backup.kysely);
  for (const t of tables) await createTableIn(backup.kysely, staging, t);
  await checkCancelled(hooks);
  await hooks.onProgress?.({ phase: 'snapshot' });

  const source = await currentSchema(main.kysely);
  const expected: Record<string, TableSum> = {};
  let position = 0;
  let rows = 0;
  await main.kysely
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (trx) => {
      position = await snapshotPosition(trx);
      for (const t of tables) expected[t.name] = await checksumTable(trx, source, t.name);
      for (const t of tables) {
        const total = expected[t.name]?.rows ?? 0;
        report(hooks, { phase: 'copy', table: t.name, done: 0, total });
        const cursor = `plan_clone_${t.name}`;
        await sql`declare ${sql.id(cursor)} no scroll cursor for select to_jsonb(t)::text as r from ${sql.id(source, t.name)} as t`.execute(trx);
        let copied = 0;
        for (;;) {
          if (hooks.cancelRequested?.()) throw failure('cancelled', 'failed', { detail: 'the clone was cancelled' });
          const page = await sql<{ r: string }>`fetch forward ${sql.lit(BACKUP.statementRows)} from ${sql.id(cursor)}`.execute(trx);
          if (!page.rows.length) break;
          for (const chunk of chunkRows(
            page.rows.map((x) => x.r),
            BACKUP.statementRows,
            BACKUP.statementBytes,
          ))
            copied += await insertJsonRows(backup.kysely, staging, t, chunk);
          await hooks.afterChunk?.(t.name, copied);
          report(hooks, { phase: 'copy', table: t.name, done: copied, total });
        }
        await sql`close ${sql.id(cursor)}`.execute(trx);
        rows += copied;
      }
    });

  await hooks.onProgress?.({ phase: 'verify' });
  for (const t of tables) {
    const got = await checksumTable(backup.kysely, staging, t.name);
    const want = expected[t.name];
    if (!want || got.rows !== want.rows || got.sum !== want.sum) throw failure('clone-mismatch', 'failed', { table: t.name, detail: `the copy has ${got.rows} row(s), the snapshot ${want?.rows ?? 0}` });
  }
  await checkCancelled(hooks);

  await hooks.onProgress?.({ phase: 'swap' });
  await backup.kysely.transaction().execute(async (trx) => {
    await sql`select 1 from backup_checkpoint where id = 'main' for update`.execute(trx);
    await sql`drop schema if exists ${sql.id(live)} cascade`.execute(trx);
    await sql`alter schema ${sql.id(staging)} rename to ${sql.id(live)}`.execute(trx);
    await writeNewGeneration(trx, opts.generation, position, schemaFingerprint(tables), opts.at());
  });
  return { generation: opts.generation, position, rows, tables: expected };
}
