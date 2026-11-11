import { AsyncLocalStorage } from 'node:async_hooks';
import type { Transaction } from 'kysely';
import { SYNC_EPOCH_SETTING } from '../services/epoch.ts';
import { AppError } from '../services/errors.ts';
import type { Database } from './schema.ts';

/**
 * The change being run (APP_TIMEOUT_BACKEND): routes of changes run inside this scope, and the
 * transactions of withAccount mark the change as applied in the same commit as its writes.
 */
export interface OpScope {
  userId: number;
  opId: string;
  /**
   * The sync epoch the client prepared the change on (header X-Sync-Epoch), when it sent one. The
   * preHandler refuses a stale epoch early; confirmOp checks it again inside the write transaction,
   * after the account lock, so a restore that switches the data between the two cannot let an old
   * change through (AP2_BACKUP_RESTAURAR · AP2_OFFLINE_SINCRONIZAR).
   */
  epoch?: string;
}

export const opScope = new AsyncLocalStorage<OpScope>();

export const opAbandoned = () => new AppError(409, 'op-abandoned', 'The app gave this change up, so it was not applied');

export const epochMismatch = (current: string) => new AppError(409, 'epoch-mismatch', 'This change was prepared on another generation of the data (a restore or a new instance)', { params: { epoch: current } });

/**
 * Marks the change of the current scope as applied, inside the transaction that writes it (after
 * the lock of the account), holding the lock of its row until the commit. A change that was given
 * up, or that was prepared on another sync epoch, stops here and its transaction is rolled back.
 */
export async function confirmOp(trx: Transaction<Database>, userId: number): Promise<void> {
  const scope = opScope.getStore();
  if (!scope || scope.userId !== userId) return;
  const row = await trx.selectFrom('operations').select('status').where('user_id', '=', userId).where('op_id', '=', scope.opId).forUpdate().executeTakeFirst();
  if (!row || row.status === 'abandoned' || row.status === 'failed') throw opAbandoned();
  if (scope.epoch !== undefined) {
    // Read committed: the restore switch holds its locks until its commit, so this read sees the new epoch
    const current = await trx.selectFrom('app_settings').select('value').where('key', '=', SYNC_EPOCH_SETTING).executeTakeFirst();
    if ((current?.value ?? '') !== scope.epoch) throw epochMismatch(current?.value ?? '');
  }
  if (row.status === 'running') await trx.updateTable('operations').set({ status: 'applied', updated_at: new Date().toISOString() }).where('user_id', '=', userId).where('op_id', '=', scope.opId).execute();
}

/** Largest answer kept with its change (the same bound as the answers kept after it, OPS.resultMaxBytes) */
const KEEP_MAX_BYTES = 1024 * 1024;

/**
 * Keeps the answer of the change of the current scope INSIDE the transaction that writes it
 * (AP2_DB_ESCRITURAS): if the replica dies after the commit, before answering, a retry with the same
 * X-Op-Id gets this answer instead of «applied» without one. Outside a change, nothing happens.
 */
export async function keepOpResult(trx: Transaction<Database>, userId: number, body: unknown, httpStatus = 200): Promise<void> {
  const scope = opScope.getStore();
  if (!scope || scope.userId !== userId) return;
  const text = JSON.stringify(body ?? null);
  if (Buffer.byteLength(text) > KEEP_MAX_BYTES) return;
  await trx.updateTable('operations').set({ result: text, http_status: httpStatus, updated_at: new Date().toISOString() }).where('user_id', '=', userId).where('op_id', '=', scope.opId).where('status', '=', 'applied').execute();
}
