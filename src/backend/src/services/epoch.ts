import { randomBytes } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/schema.ts';
import { getSetting, setSetting } from '../db/util.ts';

/**
 * Synchronization epoch of the instance (shared contract of the offline queue and the backup
 * service, AP2_BACKUP_RESTAURAR · AP2_OFFLINE_SINCRONIZAR). Every revision, offline anchor and
 * pending command a client holds belongs to one epoch; restoring the database (or recreating the
 * instance) rotates it, so commands written against an older generation of the data go to review
 * instead of being replayed automatically.
 *
 * Stored in `app_settings` under SYNC_EPOCH_SETTING. The first read of a new instance creates it.
 */

export const SYNC_EPOCH_SETTING = 'sync_epoch';
/** 16 random bytes in hexadecimal */
const EPOCH_BYTES = 16;

type Q = Kysely<Database> | Transaction<Database>;

function generateEpoch(): string {
  return randomBytes(EPOCH_BYTES).toString('hex');
}

/** The current epoch (created once, race-free across replicas, on the first read) */
export async function readSyncEpoch(q: Q): Promise<string> {
  const current = await getSetting(q, SYNC_EPOCH_SETTING);
  if (current) return current;
  const fresh = generateEpoch();
  await q
    .insertInto('app_settings')
    .values({ key: SYNC_EPOCH_SETTING, value: fresh, updated_at: new Date().toISOString() })
    .onConflict((oc) => oc.column('key').doNothing())
    .execute();
  return (await getSetting(q, SYNC_EPOCH_SETTING)) ?? fresh;
}

/** Starts a new epoch (after a restore): returns it. Run it inside the transaction that restores */
export async function rotateSyncEpoch(q: Q): Promise<string> {
  const next = generateEpoch();
  await setSetting(q, SYNC_EPOCH_SETTING, next);
  return next;
}
