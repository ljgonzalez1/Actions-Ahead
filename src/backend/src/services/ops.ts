import { OPS } from '@plan/config';
import type { OpInfo, OpStatus } from '@plan/core';
import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { nowIso, parseJson } from '../db/util.ts';
import { AppError } from './errors.ts';

export { confirmOp, opAbandoned, opScope, type OpScope } from '../db/opScope.ts';

/**
 * Changes that can be asked about (APP_TIMEOUT_BACKEND, APP_TIMEOUT_ROLLBACK).
 *
 * The app sends every change with an identifier of its own («X-Op-Id»). The API registers it
 * («running») before running it, and the transaction that writes the change marks it «applied»
 * in the same commit (confirmOp, called by withAccount): the change and its mark are committed
 * together or not at all, so the mark always tells the truth. Once the route answered, the answer
 * is kept («done», or «failed» with its error), and a retry with the same identifier gets that
 * answer instead of applying the change again.
 *
 * When the app gives a change up (its window ended without an answer), the API marks it
 * «abandoned» unless it was applied already: the row lock makes both exclusive, so a change in
 * the middle of its commit is either committed first (and the app is told: the confirmation is
 * recovered, nothing is undone) or finds the mark and rolls back (the only rollback needed). An
 * identifier the API never saw is kept as abandoned too: if the request arrives later, it is
 * refused.
 */

export const opUnknown = () => new AppError(404, 'op-unknown', 'There is no change with this identifier');

const ROUTE_MAX = 120;
/** Waiting for the commit of a change that is being given up (PostgreSQL lock_timeout; AP2_TIMEOUT_AUMENTAR: 6.5 s) */
const ABANDON_LOCK_MS = OPS.abandonLockMs;

type Row = Pick<Database['operations'], 'op_id' | 'status' | 'http_status' | 'result' | 'route'>;

function info(r: Row): OpInfo {
  return { id: r.op_id, status: r.status as OpStatus, httpStatus: r.http_status, result: r.result ? parseJson<unknown>(r.result, null) : null };
}

export class Ops {
  constructor(private readonly db: Db) {}

  private async row(userId: number, opId: string): Promise<(Row & { fingerprint: string | null }) | undefined> {
    return this.db.kysely.selectFrom('operations').select(['op_id', 'status', 'http_status', 'result', 'route', 'fingerprint']).where('user_id', '=', userId).where('op_id', '=', opId).executeTakeFirst();
  }

  /** Inserts a row unless one exists (two requests with the same identifier: only one runs) */
  private async insert(userId: number, opId: string, route: string, status: OpStatus, fingerprint: string | null = null): Promise<boolean> {
    const now = nowIso();
    const values = { user_id: userId, op_id: opId, route: route.slice(0, ROUTE_MAX), status, http_status: null, result: null, created_at: now, updated_at: now, fingerprint };
    const q = this.db.kysely.insertInto('operations').values(values);
    const r = await q.onConflict((oc) => oc.columns(['user_id', 'op_id']).doNothing()).executeTakeFirst();
    return Number(r.numInsertedOrUpdatedRows ?? 0n) > 0;
  }

  /**
   * Registers a change before it runs. null: it is new (run it); otherwise what is known of it
   * (a retry, or the same request twice). Another route with the same identifier is refused.
   */
  async begin(userId: number, opId: string, route: string, fingerprint: string | null = null): Promise<OpInfo | null> {
    if (await this.insert(userId, opId, route, 'running', fingerprint)) return null;
    const row = await this.row(userId, opId);
    if (!row) return null;
    if (row.status !== 'abandoned' && row.route !== route.slice(0, ROUTE_MAX)) throw new AppError(409, 'invalid-body', 'This identifier belongs to another change', { params: { field: 'x-op-id' } });
    // AP2_DB_ESCRITURAS: the same identifier with another request body is another change, never a retry
    if (row.status !== 'abandoned' && fingerprint && row.fingerprint && row.fingerprint !== fingerprint) throw new AppError(409, 'op-mismatch', 'This identifier was used for a different request', { params: { field: 'x-op-id' } });
    return info(row);
  }

  /**
   * Keeps the answer of a change. A failure is kept only for a change that did not commit (one that
   * committed and broke afterwards stays applied: the app reloads the plan); an answer larger than
   * OPS.resultMaxBytes is not kept (the app reloads the plan too).
   */
  async finish(userId: number, opId: string, httpStatus: number, body: unknown, failed: boolean): Promise<void> {
    let text: string | null = JSON.stringify(body ?? null);
    if (Buffer.byteLength(text) > OPS.resultMaxBytes) text = null;
    const set = { status: failed ? 'failed' : 'done', http_status: httpStatus, result: text, updated_at: nowIso() };
    const q = this.db.kysely.updateTable('operations').set(set).where('user_id', '=', userId).where('op_id', '=', opId);
    if (failed) await q.where('status', '=', 'running').execute();
    else await q.where('status', 'in', ['running', 'applied']).execute();
  }

  async get(userId: number, opId: string): Promise<OpInfo | null> {
    const row = await this.row(userId, opId);
    return row ? info(row) : null;
  }

  /**
   * The app gives a change up. It is never applied after this, unless it was already: then what is
   * known of it is returned (its confirmation is recovered, nothing is undone).
   */
  async abandon(userId: number, opId: string): Promise<OpInfo> {
    // Never seen: kept as abandoned, so a request that arrives late is refused
    if (await this.insert(userId, opId, 'abandoned', 'abandoned')) return { id: opId, status: 'abandoned', httpStatus: null, result: null };
    const set = { status: 'abandoned', http_status: 409, updated_at: nowIso() };
    await this.db.kysely.transaction().execute(async (trx) => {
      await sql`select set_config('lock_timeout', ${String(ABANDON_LOCK_MS)}, true)`.execute(trx);
      // Waits for a change in the middle of its commit (the row lock taken by confirmOp)
      await trx.updateTable('operations').set(set).where('user_id', '=', userId).where('op_id', '=', opId).where('status', '=', 'running').execute();
    });
    const row = await this.row(userId, opId);
    return row ? info(row) : { id: opId, status: 'abandoned', httpStatus: null, result: null };
  }

  /** Results are only asked about for a few seconds: a day is plenty */
  async prune(): Promise<number> {
    const cutoff = new Date(Date.now() - OPS.keepMs).toISOString();
    const r = await this.db.kysely.deleteFrom('operations').where('created_at', '<', cutoff).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0n);
  }
}
