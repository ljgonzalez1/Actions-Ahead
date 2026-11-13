import type { DatabaseBackupStatus } from '@plan/core';
import { sql } from 'kysely';
import type { Db } from '../../db/connection.ts';
import type { Q } from '../../db/util.ts';
import { conflict } from '../errors.ts';
import { BACKUP_CONTROL_LOCK, BACKUP_WRITE_LOCK } from './journal.ts';
import { backupMaintenance } from './references.ts';

export async function backupConfigured(q: Q): Promise<boolean> {
  return !!(await sql<{ configured: boolean }>`select to_regclass('plan_backup.control') is not null as configured`.execute(q)).rows[0]?.configured;
}

export async function databaseBackupStatus(q: Q): Promise<DatabaseBackupStatus> {
  if (!await backupConfigured(q)) return { state: 'unconfigured' };
  const r = await sql<{
    enabled: boolean; target: string; generation: number; completed: number; checkpoint: string;
    last_success: Date | null; blocked_since: Date | null; failure: string | null; failure_batch: string | null; pending: number;
  }>`
    select c.enabled, c.target, c.generation, s.generation as completed, s.checkpoint::text,
      s.last_success, s.blocked_since, s.failure, s.failure_batch::text,
      (select count(*)::int from plan_backup.batches b where b.seq > s.checkpoint) as pending
    from plan_backup.control c cross join plan_backup.status s where c.singleton and s.singleton
  `.execute(q);
  const s = r.rows[0];
  if (!s) return { state: 'unconfigured' };
  return {
    state: !s.enabled ? 'disabled' : s.failure ? 'blocked' : s.generation !== s.completed ? 'rebuilding' : 'ready',
    target: s.target, generation: s.generation, checkpoint: s.checkpoint, pending: s.pending,
    lastSuccess: s.last_success?.toISOString() ?? null,
    failure: s.enabled && s.failure ? { since: s.blocked_since?.toISOString() ?? null, batch: s.failure_batch, reason: s.failure } : null,
  };
}

export async function changeBackup(db: Db, action: 'enable' | 'disable' | 'reclone', target: string, generation: number): Promise<DatabaseBackupStatus> {
  return db.kysely.transaction().execute(async (trx) => {
    const reject = () => conflict('state-conflict', 'The backup changed. Review the destination and try again.');
    if (!await backupConfigured(trx)) throw reject();
    const lock = await sql<{ locked: boolean }>`select pg_try_advisory_xact_lock(${BACKUP_CONTROL_LOCK}) as locked`.execute(trx);
    if (!lock.rows[0]?.locked) throw conflict('state-conflict', 'A backup batch is finishing. Try again shortly.');
    if (await backupMaintenance(trx)) throw conflict('state-conflict', 'A database restore is in progress.');
    const current = await databaseBackupStatus(trx);
    if (current.state === 'unconfigured' || current.target !== target || current.generation !== generation) throw reject();
    if (action === 'enable' && current.state !== 'disabled' || action === 'reclone' && current.state === 'disabled') throw reject();
    await sql`select pg_advisory_xact_lock(${BACKUP_WRITE_LOCK})`.execute(trx);
    await sql`update plan_backup.control set enabled=${action !== 'disable'}, generation=generation+1 where singleton`.execute(trx);
    await sql`update plan_backup.status set blocked_since=null, failure=null, failure_batch=null, notice_interval=-1 where singleton`.execute(trx);
    return databaseBackupStatus(trx);
  });
}
