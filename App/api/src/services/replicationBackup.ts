import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';
import { conflict, unavailable } from './errors.ts';

/** Operator-visible health of the separate PostgreSQL logical subscriber. No credentials or row values leave this API. */
export interface ReplicationBackupStatus {
  configured: boolean;
  enabled: boolean;
  state: string;
  generation: number;
  lastSuccessAt: string | null;
  stalledSince: string | null;
  errorCode: string | null;
  pendingBytes: number | null;
}

export async function readReplicationBackup(db: Db): Promise<ReplicationBackupStatus> {
  try {
    const result = await sql<{
      enabled: boolean;
      generation: string | number;
      state: string;
      last_success_at: Date | string | null;
      stalled_since: Date | string | null;
      error_code: string | null;
      pending_bytes: string | number | null;
    }>`select enabled, generation, state, last_success_at, stalled_since, error_code, pending_bytes from public.backup_control where singleton = true`.execute(db.kysely);
    const row = result.rows[0];
    if (!row) return { configured: false, enabled: false, state: 'not-configured', generation: 0, lastSuccessAt: null, stalledSince: null, errorCode: null, pendingBytes: null };
    return {
      configured: true,
      enabled: row.enabled,
      generation: Number(row.generation),
      state: row.state,
      lastSuccessAt: row.last_success_at ? new Date(row.last_success_at).toISOString() : null,
      stalledSince: row.stalled_since ? new Date(row.stalled_since).toISOString() : null,
      errorCode: row.error_code,
      pendingBytes: row.pending_bytes === null ? null : Number(row.pending_bytes),
    };
  } catch (error) {
    // The optional backup profile has not provisioned its control table.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42P01')
      return { configured: false, enabled: false, state: 'not-configured', generation: 0, lastSuccessAt: null, stalledSince: null, errorCode: null, pendingBytes: null };
    throw error;
  }
}

/** Set desired state; only the backup worker operates subscriptions and never destroys the source. */
export async function setReplicationBackupEnabled(db: Db, enabled: boolean, expectedGeneration: number): Promise<ReplicationBackupStatus> {
  const previous = await readReplicationBackup(db);
  if (!previous.configured) throw unavailable('unavailable', 'Enable the backup Compose profile and start the backup worker first');
  if (previous.generation !== expectedGeneration) throw conflict('plan-conflict', 'Backup state changed: reload before changing it');
  if (previous.enabled === enabled) return previous;
  const changed = await sql<{ generation: string | number }>`update public.backup_control
    set enabled=${enabled}, state=${enabled ? 'initializing' : 'disabling'},
        generation=generation+1, changed_at=clock_timestamp(), stalled_since=null, error_code=null
    where singleton=true and generation=${expectedGeneration}
    returning generation`.execute(db.kysely);
  if (!changed.rows.length) throw conflict('plan-conflict', 'Backup state changed while the request was being processed');
  return readReplicationBackup(db);
}
