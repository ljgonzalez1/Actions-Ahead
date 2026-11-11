import { sql } from 'kysely';
import type { Q } from './tables.ts';

/**
 * The checkpoint, in the backup database (AP2_BACKUP_SYNC): the generation of the copy (a new one
 * per clone), the last commit sequence applied and whether the generation was verified. It is
 * changed in the same transaction that applies a batch (or that swaps a new clone in), so the copy
 * and its checkpoint can never disagree: after a crash or a lost answer the worker reads it again
 * and goes on from there, without losing or repeating anything.
 */

export interface Checkpoint {
  generation: number;
  commitSeq: number;
  appliedAt: string | null;
  clonedAt: string | null;
  verified: boolean;
  /** schemaFingerprint() of the definitions the live tables were built (or repaired) from */
  fingerprint: string;
  batches: number;
}

interface Row {
  generation: number;
  commit_seq: number;
  applied_at: string | null;
  cloned_at: string | null;
  verified: boolean;
  fingerprint: string;
  batches: number;
}

const toCheckpoint = (r: Row): Checkpoint => ({
  generation: Number(r.generation),
  commitSeq: Number(r.commit_seq),
  appliedAt: r.applied_at,
  clonedAt: r.cloned_at,
  verified: r.verified === true,
  fingerprint: r.fingerprint,
  batches: Number(r.batches),
});

export async function ensureCheckpointTable(q: Q): Promise<void> {
  await sql`create table if not exists backup_checkpoint (id varchar(32) primary key, generation integer not null, commit_seq bigint not null, applied_at varchar(32), cloned_at varchar(32), verified boolean not null default false, fingerprint varchar(64) not null default '', batches bigint not null default 0)`.execute(
    q,
  );
}

/** null: never cloned (or the table does not exist yet) */
export async function readCheckpoint(q: Q, lock = false): Promise<Checkpoint | null> {
  const exists = await sql<{ t: string | null }>`select to_regclass('backup_checkpoint')::text as t`.execute(q);
  if (!exists.rows[0]?.t) return null;
  const r = await sql<Row>`select generation, commit_seq, applied_at, cloned_at, verified, fingerprint, batches from backup_checkpoint where id = 'main' ${lock ? sql`for update` : sql``}`.execute(q);
  const row = r.rows[0];
  return row ? toCheckpoint(row) : null;
}

/** A new generation (the clone was swapped in): its capture position, verified */
export async function writeNewGeneration(q: Q, generation: number, commitSeq: number, fingerprint: string, at: string): Promise<void> {
  await sql`insert into backup_checkpoint (id, generation, commit_seq, applied_at, cloned_at, verified, fingerprint, batches) values ('main', ${generation}, ${commitSeq}, ${at}, ${at}, true, ${fingerprint}, 0)
    on conflict (id) do update set generation = excluded.generation, commit_seq = excluded.commit_seq, applied_at = excluded.applied_at, cloned_at = excluded.cloned_at, verified = true, fingerprint = excluded.fingerprint, batches = 0`.execute(q);
}

export async function advanceCheckpoint(q: Q, commitSeq: number, at: string): Promise<void> {
  await sql`update backup_checkpoint set commit_seq = ${commitSeq}, applied_at = ${at}, batches = batches + 1 where id = 'main'`.execute(q);
}

export async function setFingerprint(q: Q, fingerprint: string): Promise<void> {
  await sql`update backup_checkpoint set fingerprint = ${fingerprint} where id = 'main'`.execute(q);
}
