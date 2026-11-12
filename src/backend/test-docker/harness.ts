import type { FastifyInstance } from 'fastify';
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { openDatabase } from '../src/bootstrap.ts';
import { loadConfig, type ServerConfig } from '../src/config/env.ts';
import type { Db } from '../src/db/connection.ts';
import { buildApp } from '../src/http/app.ts';
import type { AppDeps } from '../src/http/context.ts';
import { initInstance } from '../src/services/init.ts';
import { createServices, waitForStore } from '../src/wiring.ts';
import { ADMIN, ANA, Client, GATEWAY, quiet } from '../test/helpers.ts';

/**
 * Harness of the integration tests against real services (AP2_TEST_ENTORNO): the real PostgreSQL
 * of TEST_PG_URL (and TEST_PG_BACKUP_URL for the backup area) and the real S3-compatible storage of
 * TEST_S3_*, started by test-docker/run.sh inside the test stage of the image. Every test file
 * starts from an empty database (its schema is dropped and the migrations run again), as a new
 * instance of v0.8.1 does (AP2_INSTANCIA_NUEVA). Without the variables the tests are skipped.
 */

export const REAL = {
  pgUrl: process.env['TEST_PG_URL'] ?? '',
  pgBackupUrl: process.env['TEST_PG_BACKUP_URL'] ?? '',
  s3Endpoint: process.env['TEST_S3_ENDPOINT'] ?? '',
  s3AccessKey: process.env['TEST_S3_ACCESS_KEY'] ?? '',
  s3SecretKey: process.env['TEST_S3_SECRET_KEY'] ?? '',
  s3Bucket: process.env['TEST_S3_BUCKET'] ?? 'action-plan-test',
};

/** The real services are there (inside the test stage, or given by hand) */
export const hasRealServices = REAL.pgUrl !== '' && REAL.s3Endpoint !== '';

/** Drops every table, type and sequence of the database (a new, empty instance) */
export async function emptyDatabase(url: string): Promise<void> {
  const k = new Kysely<Record<string, never>>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 1 }) }) });
  try {
    await sql`drop schema if exists public cascade`.execute(k);
    await sql`create schema public`.execute(k);
  } finally {
    await k.destroy();
  }
}

/** The settings of one API instance on the real services (.env of a deployment, as compose.yml passes it) */
export function realConfig(extra: Record<string, string> = {}): ServerConfig {
  return loadConfig({
    NODE_ENV: 'production',
    ADMIN_USERNAME: ADMIN.username,
    ADMIN_PASSWORD: ADMIN.password,
    INITIAL_USER_USERNAME: ANA.username,
    INITIAL_USER_PASSWORD: ANA.password,
    DATABASE_URL: REAL.pgUrl,
    DB_POOL_MAX: '5',
    S3_ENDPOINT: REAL.s3Endpoint,
    S3_REGION: 'us-east-1',
    S3_BUCKET: REAL.s3Bucket,
    S3_ACCESS_KEY: REAL.s3AccessKey,
    S3_SECRET_KEY: REAL.s3SecretKey,
    S3_PREFIX: `test-${process.pid}/`,
    S3_FORCE_PATH_STYLE: 'true',
    GATEWAY_SECRET: GATEWAY,
    JWT_SECRET: 'docker-test-session-secret-0123456789-abcdefghijk',
    DATA_DIR: '/tmp/ap-test-docker-data',
    IP_COUNTRY_FILE: '',
    LOG_LEVEL: 'silent',
    ...extra,
  } as NodeJS.ProcessEnv);
}

export interface Instance {
  app: FastifyInstance;
  deps: AppDeps;
  db: Db;
  cfg: ServerConfig;
  client: (ip?: string) => Client;
  login: (creds: { username: string; password: string }) => Promise<Client>;
  close: () => Promise<void>;
}

/** What «migrate» does on a new instance: schema, secrets, administrator, first user, bucket */
export async function migrateInstance(cfg: ServerConfig): Promise<string[]> {
  const db = await openDatabase(cfg, { migrate: true });
  try {
    const deps = await createServices(cfg, db, quiet);
    await initInstance(cfg, db, quiet, deps.accounts);
    await waitForStore(deps.attachments.objectStore, quiet);
    await deps.worker.stop();
    const rows = await sql<{ name: string }>`select name from schema_migration order by name`.execute(db.kysely);
    return rows.rows.map((r) => r.name);
  } finally {
    await db.close();
  }
}

let ipSeq = 0;

/** One API instance (as one replica of «backend»): its own pool, services and HTTP server */
export async function startInstance(cfg: ServerConfig = realConfig()): Promise<Instance> {
  const db = await openDatabase(cfg);
  const deps = await createServices(cfg, db, quiet);
  const app = buildApp(deps);
  await app.ready();
  const client = (ip?: string) => new Client(app, ip ?? `10.1.0.${(ipSeq++ % 200) + 10}`);
  return {
    app,
    deps,
    db,
    cfg,
    client,
    login: async (creds) => {
      const c = client();
      await c.ok(c.post('/api/auth/login', creds));
      return c;
    },
    close: async () => {
      await app.close();
      await deps.worker.stop();
      await db.close();
    },
  };
}

/** The same signed-in person on another instance: the session cookie travels with them */
export function sameSessionOn(other: Instance, from: Client): Client {
  const c = other.client();
  c.cookie = from.cookie;
  c.bearer = from.bearer;
  return c;
}
