import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Db, Dialect } from './connection.ts';
import { confirmOp } from './opScope.ts';
import type { Database } from './schema.ts';

/** Small helpers shared by the services (portable between PostgreSQL and MySQL/MariaDB) */

export type Q = Kysely<Database> | Transaction<Database>;

/** MySQL returns booleans as 0/1 */
export const toBool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 't' || v === 'true';
export const nowIso = (): string => new Date().toISOString();

export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
export const randomToken = (bytes: number): string => randomBytes(bytes).toString('base64url');

/** Constant-time comparison of two secrets */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** JSON read from a text column (the fallback when it is missing or broken) */
export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** Settings of the instance (secrets generated at the first start, …) */
export async function getSetting(q: Q, key: string): Promise<string | null> {
  const r = await q.selectFrom('app_settings').select('value').where('key', '=', key).executeTakeFirst();
  return r?.value ?? null;
}

export async function setSetting(q: Q, dialect: Dialect, key: string, value: string): Promise<void> {
  const row = { key, value, updated_at: nowIso() };
  const ins = q.insertInto('app_settings').values(row);
  if (dialect === 'postgres') await ins.onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_at: row.updated_at })).execute();
  else await ins.onDuplicateKeyUpdate({ value, updated_at: row.updated_at }).execute();
}

/** Inserts a setting only when it does not exist yet (several instances may try at once) */
export async function setSettingOnce(q: Q, dialect: Dialect, key: string, value: string): Promise<string> {
  const row = { key, value, updated_at: nowIso() };
  const ins = q.insertInto('app_settings').values(row);
  if (dialect === 'postgres') await ins.onConflict((oc) => oc.column('key').doNothing()).execute();
  else await ins.onDuplicateKeyUpdate({ key }).execute();
  return (await getSetting(q, key)) ?? value;
}

/**
 * Runs `fn` in a transaction that holds the lock of an account (its row in «plans»): changes of
 * the same account are applied one after the other, whichever API instance receives them.
 * PostgreSQL also gets a statement timeout so a slow query cannot pass the deadline. Inside a
 * change sent with an identifier (X-Op-Id), the change is marked as applied in the same commit
 * (or stops here when the app gave it up).
 */
export async function withAccount<T>(db: Db, userId: number, remainingMs: number | null, fn: (trx: Transaction<Database>) => Promise<T>): Promise<T> {
  return db.kysely.transaction().execute(async (trx) => {
    if (db.dialect === 'postgres' && remainingMs !== null) await sql`select set_config('statement_timeout', ${String(Math.max(1, Math.floor(remainingMs)))}, true)`.execute(trx);
    await trx.selectFrom('plans').select('user_id').where('user_id', '=', userId).forUpdate().executeTakeFirst();
    await confirmOp(trx, userId);
    return fn(trx);
  });
}

/** Rows deleted by a query (both drivers) */
export function affected(r: { numDeletedRows?: bigint; numUpdatedRows?: bigint } | Array<{ numDeletedRows?: bigint; numUpdatedRows?: bigint }>): number {
  const list = Array.isArray(r) ? r : [r];
  return list.reduce((n, x) => n + Number(x.numDeletedRows ?? x.numUpdatedRows ?? 0n), 0);
}
