import type { Head } from '@plan/core';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Transaction } from 'kysely';
import { AppError } from '../services/errors.ts';
import type { Database } from './schema.ts';

/**
 * The change being run (APP_TIMEOUT_BACKEND): routes of changes run inside this scope, and the
 * transactions of withAccount mark the change as applied in the same commit as its writes.
 */
export interface OpScope {
  userId: number;
  opId: string;
}

export const opScope = new AsyncLocalStorage<OpScope>();

export const opAbandoned = () => new AppError(409, 'op-abandoned', 'The app gave this change up, so it was not applied');

/**
 * Marks the change of the current scope as applied, inside the transaction that writes it (after
 * the lock of the account), holding the lock of its row until the commit. A change that was given
 * up stops here and its transaction is rolled back.
 */
export async function confirmOp(trx: Transaction<Database>, userId: number): Promise<void> {
  const scope = opScope.getStore();
  if (!scope || scope.userId !== userId) return;
  const row = await trx.selectFrom('operations').select('status').where('user_id', '=', userId).where('op_id', '=', scope.opId).forUpdate().executeTakeFirst();
  if (!row || row.status === 'abandoned' || row.status === 'failed') throw opAbandoned();
  if (row.status === 'running') await trx.updateTable('operations').set({ status: 'applied', updated_at: new Date().toISOString() }).where('user_id', '=', userId).where('op_id', '=', scope.opId).execute();
}

/** Record the exact committed plan position even if the process dies before saving its HTTP answer. */
export async function keepCommittedHead(trx: Transaction<Database>, userId: number, head: Head & { rev: number }): Promise<void> {
  const scope = opScope.getStore();
  if (scope?.userId !== userId) return;
  await trx.updateTable('operations').set({ committed_head: JSON.stringify(head) })
    .where('user_id', '=', userId).where('op_id', '=', scope.opId).where('status', '=', 'applied').execute();
}
