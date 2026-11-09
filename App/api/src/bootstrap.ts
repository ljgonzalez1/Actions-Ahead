import type { ServerConfig } from './config/env.ts';
import { connect, waitForDb, type Db } from './db/connection.ts';
import { migrateToLatest, pendingMigrations, repairSchema } from './db/migrator.ts';

/**
 * Plain log before the HTTP server exists. It goes to stderr so it never mixes with what some
 * commands write to stdout.
 */
export const log = {
  info: (m: string) => console.error(`[plan] ${m}`),
  warn: (m: string) => console.warn(`[plan] WARNING: ${m}`),
  error: (m: string) => console.error(`[plan] ERROR: ${m}`),
};

export type Log = typeof log;

/** Waits between checks while the «migrate» service prepares the database */
const MIGRATION_WAIT_MS = 2000;
const MIGRATION_WAIT_TRIES = 90;

/**
 * Connects and waits for the database. With `migrate`, migrates to the latest version and repairs
 * what is missing (the «migrate» command); otherwise waits until the migrations are applied.
 */
export async function openDatabase(cfg: ServerConfig, opts: { migrate?: boolean; wait?: boolean } = {}): Promise<Db> {
  const db = connect(cfg.db);
  await waitForDb(db, log.info);
  if (opts.migrate) {
    for (const m of await migrateToLatest(db)) log.info(`Migration applied: ${m}`);
    for (const r of await repairSchema(db)) log.warn(`Schema repaired: ${r}`);
    return db;
  }
  if (opts.wait === false) return db;
  for (let i = 0; i < MIGRATION_WAIT_TRIES; i++) {
    const pending = await pendingMigrations(db);
    if (!pending.length) return db;
    if (i === 0) log.info(`Waiting for the database to be migrated (run «node api.mjs migrate»; pending: ${pending.join(', ')})`);
    await new Promise((r) => setTimeout(r, MIGRATION_WAIT_MS));
  }
  throw new Error('The database is not migrated: run «node api.mjs migrate» first');
}
