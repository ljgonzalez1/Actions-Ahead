import { BACKUP, SECOND_MS } from '@plan/config';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import type { Q } from '../db/util.ts';
import { AppError } from './errors.ts';

/**
 * Write barrier of a restore (AP2_BACKUP_RESTAURAR, AP2_DB_ESCRITURAS). Two layers, both shared by
 * every API replica because both live in the main database:
 *  · the HTTP layer: a row «maintenance_barrier» (with a lease the restore renews). Each replica
 *    reads it (cached for a second) and answers every write with 503 «maintenance», a Retry-After
 *    header and `params.retryMs`, before doing any work. Reads keep working;
 *  · the database layer: the capture's commit trigger needs the barrier advisory lock in shared
 *    mode, which the restore holds exclusively. A write that slipped past the HTTP check (its replica
 *    had not seen the row yet) fails at COMMIT with SQLSTATE PM503, which is answered the same way.
 *    Taking the exclusive lock also waits for the writes that were committing: none is left behind.
 * A restore that dies loses its connection (the lock goes) and stops renewing the row (it expires),
 * so the barrier can never stay up by itself.
 */

export const BARRIER_ID = 'restore';

export interface MaintenanceInfo {
  reason: string;
  until: string;
  retryAfterS: number;
}

/** 503 «maintenance» with Retry-After: the change was not applied; the client keeps it and tries later */
export function maintenanceError(retryAfterS: number = BACKUP.barrierRetryAfterS): AppError {
  return new AppError(503, 'maintenance', 'Changes are paused while the database is restored: try again later', { params: { retryMs: retryAfterS * SECOND_MS }, retryAfterS });
}

/** The error a write gets from the database while the barrier is up, as the API answers it (null: another error) */
export function asMaintenanceError(err: unknown): AppError | null {
  if (err instanceof AppError) return err.code === 'maintenance' ? err : null;
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return code === BACKUP.maintenanceSqlState ? maintenanceError() : null;
}

export class MaintenanceGate {
  private cached: { at: number; info: MaintenanceInfo | null } | null = null;

  constructor(
    private readonly db: Db,
    private readonly clock: () => number = Date.now,
  ) {}

  /** The barrier that is up right now (null: writes are allowed), cached for BACKUP.barrierCacheMs */
  async current(): Promise<MaintenanceInfo | null> {
    const now = this.clock();
    if (this.cached && now - this.cached.at < BACKUP.barrierCacheMs) return this.cached.info;
    let info: MaintenanceInfo | null = null;
    try {
      const r = await this.db.kysely.selectFrom('maintenance_barrier').selectAll().where('id', '=', BARRIER_ID).executeTakeFirst();
      if (r && (r.active === true || r.active === 1) && r.expires_at > new Date(now).toISOString()) info = { reason: r.reason, until: r.expires_at, retryAfterS: Number(r.retry_after_s) };
    } catch {
      // The database cannot be read: the write itself will fail or pass on its own; the gate does not block
      info = null;
    }
    this.cached = { at: now, info };
    return info;
  }

  invalidate(): void {
    this.cached = null;
  }
}

/** Requests that never change data, and the backup panel itself (it must work during a restore) */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const EXEMPT_PREFIXES = ['/api/admin/backup', '/api/health'];

/** Every replica refuses writes while the barrier is up (installed after the gateway check) */
export function installMaintenanceGate(app: FastifyInstance, gate: MaintenanceGate): void {
  app.addHook('onRequest', async (req) => {
    if (READ_METHODS.has(req.method)) return;
    const path = req.url.split('?')[0] ?? '';
    if (EXEMPT_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return;
    const info = await gate.current();
    if (info) throw maintenanceError(info.retryAfterS);
  });
}

/* ───────── Raising and lowering the barrier (the restore of the backup worker) ───────── */

export async function raiseBarrier(q: Q, taskId: string, at: string, until: string, retryAfterS: number = BACKUP.barrierRetryAfterS): Promise<void> {
  const row = { id: BARRIER_ID, active: true, reason: 'restore', task_id: taskId, started_at: at, expires_at: until, retry_after_s: retryAfterS };
  await q
    .insertInto('maintenance_barrier')
    .values(row)
    .onConflict((oc) => oc.column('id').doUpdateSet({ active: true, reason: row.reason, task_id: taskId, started_at: at, expires_at: until, retry_after_s: retryAfterS }))
    .execute();
}

export async function renewBarrier(q: Q, until: string): Promise<void> {
  await q.updateTable('maintenance_barrier').set({ expires_at: until }).where('id', '=', BARRIER_ID).where('active', '=', true).execute();
}

export async function lowerBarrier(q: Q): Promise<void> {
  await q.updateTable('maintenance_barrier').set({ active: false }).where('id', '=', BARRIER_ID).execute();
}

/**
 * Takes the barrier lock for this session (call it on a connection that stays the same until the
 * release: Kysely's `connection()`). It waits for the writes that are committing, with a limit.
 */
export async function acquireBarrierLock(conn: Kysely<Database>, waitMs: number): Promise<void> {
  const { space, barrier } = BACKUP.lockKeys;
  await sql`select set_config('lock_timeout', ${String(waitMs)}, false)`.execute(conn);
  try {
    await sql`select pg_advisory_lock(${space}, ${barrier})`.execute(conn);
  } finally {
    await sql`select set_config('lock_timeout', '0', false)`.execute(conn);
  }
}

export async function releaseBarrierLock(conn: Kysely<Database>): Promise<void> {
  const { space, barrier } = BACKUP.lockKeys;
  await sql`select pg_advisory_unlock(${space}, ${barrier})`.execute(conn);
}
