import { DATABASE } from '@plan/config';
import awsProfiles from 'aws-ssl-profiles';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { DbConfig } from '../config/env.ts';
import type { Database } from './schema.ts';

/**
 * Database connection with Kysely (typed query builder, no native dependencies). The engine is
 * PostgreSQL, local or managed.
 *
 * SSL:
 *   DB_SSL=false     no encryption (Docker's internal network)
 *   DB_SSL=true      encrypted, certificate not verified
 *   DB_SSL=require   encrypted and verified (with DB_SSL_CA_FILE for a private authority)
 *   DB_SSL=aws-rds   encrypted and verified with the bundled Amazon RDS certificates
 */

export type Dialect = 'postgres';

export interface Db {
  kysely: Kysely<Database>;
  dialect: Dialect;
  engine: DbConfig['client'];
  describe: string;
  close: () => Promise<void>;
}

/** PostgreSQL type id of bigint (int8): read as a JavaScript number */
const PG_INT8 = 20;
/** Upper bound of the wait between connection attempts */
const RETRY_MAX_MS = 5000;
/** Attempts between two «still waiting» log lines */
const LOG_EVERY = 5;

function sslOptions(cfg: DbConfig): false | { rejectUnauthorized: boolean; ca?: string | string[] } {
  switch (cfg.ssl) {
    case 'off':
      return false;
    case 'on':
      return { rejectUnauthorized: false };
    case 'require':
      return cfg.sslCa ? { rejectUnauthorized: true, ca: cfg.sslCa } : { rejectUnauthorized: true };
    case 'aws-rds':
      return { rejectUnauthorized: true, ca: cfg.sslCa ? [cfg.sslCa, ...awsProfiles.ca] : awsProfiles.ca };
  }
}

/** Description for the log (without the password) */
export function describeDb(cfg: DbConfig): string {
  if (cfg.url) return cfg.url.replace(/\/\/([^:/@]+)(?::[^@]*)?@/, '//$1:***@');
  return `${cfg.client}://${cfg.user}:***@${cfg.host}:${cfg.port}/${cfg.database}${cfg.ssl === 'off' ? '' : ` (ssl: ${cfg.ssl})`}`;
}

export function pgClientOptions(cfg: DbConfig): pg.ClientConfig {
  const ssl = sslOptions(cfg) || undefined;
  return cfg.url
    ? { connectionString: cfg.url, ssl }
    : { host: cfg.host, port: cfg.port, database: cfg.database, user: cfg.user, password: cfg.password, ssl };
}

export function connect(cfg: DbConfig, applicationName = 'action-plan-api'): Db {
  pg.types.setTypeParser(PG_INT8, (v) => Number(v));
  const pool = new pg.Pool({ ...pgClientOptions(cfg), max: cfg.poolMax, application_name: applicationName });
  pool.on('error', () => {
    /* Dropped pool connections are replaced by the pool */
  });
  const kysely = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  return { kysely, dialect: 'postgres', engine: 'postgres', describe: describeDb(cfg), close: () => kysely.destroy() };
}

export async function ping(db: Db): Promise<boolean> {
  try {
    await sql`select 1`.execute(db.kysely);
    return true;
  } catch {
    return false;
  }
}

/** Waits until the database accepts connections (it may start together with this container) */
export async function waitForDb(db: Db, log: (msg: string) => void, attempts: number = DATABASE.connectAttempts): Promise<void> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      await sql`select 1`.execute(db.kysely);
      return;
    } catch (e) {
      last = e;
      if (i === 1 || i % LOG_EVERY === 0) log(`Waiting for the database (${db.describe})… attempt ${i}/${attempts}`);
      await new Promise((r) => setTimeout(r, Math.min(RETRY_MAX_MS, DATABASE.connectRetryMs)));
    }
  }
  throw new Error(`Cannot connect to the database (${db.describe}): ${last instanceof Error ? last.message : String(last)}`);
}
