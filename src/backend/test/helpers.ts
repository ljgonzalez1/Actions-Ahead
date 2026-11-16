import { PGlite } from '@electric-sql/pglite';
import { SESSION_COOKIE } from '@plan/config';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { Kysely } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type ServerConfig } from '../src/config/env.ts';
import type { Db } from '../src/db/connection.ts';
import { migrateToLatest } from '../src/db/migrator.ts';
import type { Database } from '../src/db/schema.ts';
import { buildApp } from '../src/http/app.ts';
import type { AppDeps } from '../src/http/context.ts';
import { initInstance } from '../src/services/init.ts';
import { MemoryStore } from '../src/services/storage/objectStore.ts';
import { Mailer, type TransportFactory } from '../src/services/mailer.ts';
import { createServices } from '../src/wiring.ts';

/**
 * Test harness: a real API (Fastify, every service, the real migrations) over PGlite, an
 * in-memory PostgreSQL, and the file storage in memory (`store`, what S3 would hold). Requests go
 * through `inject` with the gateway key, as nginx sends them.
 */

export const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

export const GATEWAY = 'test-gateway-key-0123456789-abcdefghijklmnop';
export const ADMIN = { username: 'boss', password: 'Boss-pass-1234' };
export const ANA = { username: 'ana', password: 'Ana-pass-12345' };

/** A complete profile (every account has one, except the administrator) */
export const profile = (n: number | string, extra: Record<string, string> = {}) => ({
  firstNames: 'Ana María',
  lastNames: 'Pérez Soto',
  birthDate: '1990-04-12',
  phone: '+56 9 1234 5678',
  email: `persona${n}@example.com`,
  ...extra,
});

export interface TestApp {
  app: FastifyInstance;
  deps: AppDeps;
  db: Db;
  cfg: ServerConfig;
  /** The objects of the file storage (keys relative to S3_PREFIX) */
  store: MemoryStore;
  /** A client without a session */
  client: (ip?: string) => Client;
  /** A signed-in client */
  login: (creds: { username: string; password: string }, ip?: string) => Promise<Client>;
  close: () => Promise<void>;
}

export class Client {
  cookie: string | null = null;
  bearer: string | null = null;

  constructor(
    private readonly app: FastifyInstance,
    private readonly ip: string,
  ) {}

  async send(method: InjectOptions['method'], url: string, body?: unknown, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> {
    const h: Record<string, string> = { 'x-gateway-key': GATEWAY, 'x-forwarded-for': this.ip, host: 'localhost', ...headers };
    if (this.cookie) h['cookie'] = `${SESSION_COOKIE}=${this.cookie}`;
    if (this.bearer) h['authorization'] = `Bearer ${this.bearer}`;
    const opts: InjectOptions = { method, url, headers: h };
    if (body !== undefined) {
      if (Buffer.isBuffer(body) || typeof body === 'string') opts.payload = body;
      else {
        opts.payload = JSON.stringify(body);
        h['content-type'] = 'application/json';
      }
    }
    const r = await this.app.inject(opts);
    const set = r.cookies.find((c) => c.name === SESSION_COOKIE);
    if (set) this.cookie = set.value || null;
    return r;
  }

  get = (url: string, headers?: Record<string, string>) => this.send('GET', url, undefined, headers);
  post = (url: string, body?: unknown, headers?: Record<string, string>) => this.send('POST', url, body ?? {}, headers);
  put = (url: string, body?: unknown, headers?: Record<string, string>) => this.send('PUT', url, body ?? {}, headers);
  patch = (url: string, body?: unknown, headers?: Record<string, string>) => this.send('PATCH', url, body ?? {}, headers);
  del = (url: string, headers?: Record<string, string>) => this.send('DELETE', url, undefined, headers);

  /** JSON of a request that must succeed */
  async ok<T>(r: Promise<LightMyRequestResponse> | LightMyRequestResponse): Promise<T> {
    const res = await r;
    if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}: ${res.body.slice(0, 600)}`);
    return (res.body ? res.json() : null) as T;
  }
}

/** The error code of a response */
export const codeOf = (r: LightMyRequestResponse): string => (r.json() as { error?: { code?: string } }).error?.code ?? '';

/** A key for stored secrets (the SMTP password of the mail panel); tests may pass SECRETS_KEY: '' to go without */
export const SECRETS_KEY = 'test-secrets-key-0123456789-abcdefghijklmnopqrstuv';

export interface StartOptions {
  /** SMTP transport (a local sink) for the e-mails of the outbox */
  transport?: TransportFactory;
  /** The clock of the services (catalog, mail, recovery) */
  now?: () => number;
  /** The file storage (default: a fresh MemoryStore) */
  store?: MemoryStore;
  /** The backup PostgreSQL of the tests (an embedded database; with BACKUP_DB_* in `env`) */
  backupDb?: Db;
}

/**
 * The transport of the tests that bring no mail server: whatever host the settings name, it knocks on
 * a closed local port (refused at once: no test ever reaches a real server, or waits for one)
 */
export const nowhereTransport: TransportFactory = (cfg, logger) => Mailer.transportOf({ ...cfg, host: '127.0.0.1', port: 9, security: 'none' }, logger);

/** `routes` adds routes of the test itself before the server starts */
export async function startApp(env: Record<string, string> = {}, routes?: (app: FastifyInstance, deps: AppDeps) => void, opts: StartOptions = {}): Promise<TestApp> {
  const pg = new PGlite({ parsers: { 20: (v: string) => Number(v) } });
  const kysely = new Kysely<Database>({ dialect: new PGliteDialect(pg) });
  const db: Db = { kysely, dialect: 'postgres', engine: 'postgres', describe: 'pglite', close: () => kysely.destroy() };
  await migrateToLatest(db);
  const dataDir = mkdtempSync(join(tmpdir(), 'plan-test-'));
  const cfg = loadConfig({
    NODE_ENV: 'test',
    ADMIN_USERNAME: ADMIN.username,
    ADMIN_PASSWORD: ADMIN.password,
    INITIAL_USER_USERNAME: ANA.username,
    INITIAL_USER_PASSWORD: ANA.password,
    DATA_DIR: dataDir,
    IP_COUNTRY_FILE: '',
    GATEWAY_SECRET: GATEWAY,
    JWT_SECRET: 'test-session-secret-0123456789-abcdefghijklmnopq',
    LOG_LEVEL: 'silent',
    SECRETS_KEY,
    SECRETS_KEY_FILE: join(dataDir, 'no-such-secrets-key'),
    ...env,
  } as NodeJS.ProcessEnv);
  const store = opts.store ?? new MemoryStore();
  const deps = await createServices(cfg, db, quiet, { store, transport: opts.transport ?? nowhereTransport, ...(opts.now ? { now: opts.now } : {}), ...(opts.backupDb ? { backupDb: opts.backupDb } : {}) });
  await initInstance(cfg, db, quiet, deps.accounts);
  const app = buildApp(deps);
  if (routes) void app.register(async (scope) => routes(scope, deps));
  await app.ready();
  let n = 0;
  const client = (ip?: string) => new Client(app, ip ?? `10.0.0.${(n++ % 200) + 10}`);
  return {
    app,
    deps,
    db,
    cfg,
    store,
    client,
    login: async (creds, ip) => {
      const c = client(ip);
      await c.ok(c.post('/api/auth/login', creds));
      return c;
    },
    close: async () => {
      deps.outbox.stop();
      await deps.outbox.settle().catch(() => undefined);
      await app.close();
      await deps.worker.stop();
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * E-mail enabled and verified, as after Administration → E-mail (a request for an account needs a
 * working mail server: without it the form is not offered and the API refuses it)
 */
export async function mailReady(t: Pick<TestApp, 'deps' | 'db'>): Promise<void> {
  await t.deps.mailSettings.readiness();
  const r = await t.db.kysely.selectFrom('mail_settings').select(['revision']).where('id', '=', 1).executeTakeFirstOrThrow();
  await t.db.kysely
    .updateTable('mail_settings')
    .set({ enabled: true, host: 'smtp.example.org', port: 2525, security: 'starttls', from_address: 'no-reply@example.org', verified_revision: Number(r.revision), verified_at: new Date().toISOString(), verified_to: 'admin@example.org' })
    .where('id', '=', 1)
    .execute();
  t.deps.accounts.forgetRegistrationCache();
}

/** 64-character identifiers like the ones the site generates */
export const uid = (seed: string): string => (seed.replace(/[^A-Za-z0-9]/g, '') + 'x'.repeat(64)).slice(0, 64);
