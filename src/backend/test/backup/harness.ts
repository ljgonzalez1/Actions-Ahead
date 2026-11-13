import { PGlite } from '@electric-sql/pglite';
import { BACKUP, HOUR_MS } from '@plan/config';
import { Kysely, sql } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import type { AdminAlertSender } from '../../src/backup/alerts.ts';
import { BackupService } from '../../src/backup/service.ts';
import { checksumTable, REPLICATED_TABLES } from '../../src/backup/tables.ts';
import { BackupWorker, type TickReport, type WorkerHooks } from '../../src/backup/worker.ts';
import { loadConfig } from '../../src/config/env.ts';
import type { Db } from '../../src/db/connection.ts';
import { migrateToLatest } from '../../src/db/migrator.ts';
import type { Database } from '../../src/db/schema.ts';
import { Audit } from '../../src/services/audit.ts';
import { MemoryStore } from '../../src/services/storage/objectStore.ts';
import { quiet } from '../helpers.ts';

/**
 * Two PGlite databases play the main and the backup PostgreSQL (REQ_BACKUP_*): the main one is
 * migrated with the real schema; the worker runs with a fake clock and is driven tick by tick; the
 * BackupService is the one the API routes use. The mail side is a fake AdminAlertSender.
 */

export const T0 = Date.parse('2026-11-09T12:00:00.000Z');
export const BACKUP_DB_NAME = 'plan_backup';
export const ADMIN_ACTOR = { id: 1, username: 'boss' };

export class ManualClock {
  constructor(public ms: number = T0) {}
  readonly now = (): number => this.ms;
  advance(ms: number): number {
    this.ms += ms;
    return this.ms;
  }
  iso(): string {
    return new Date(this.ms).toISOString();
  }
}

export class FakeSender implements AdminAlertSender {
  ready = true;
  fail = false;
  sent: Array<{ key: string; subject: string; text: string }> = [];
  async isReady(): Promise<boolean> {
    return this.ready;
  }
  async send(input: { key: string; subject: string; text: string }): Promise<void> {
    if (this.fail) throw new Error('550 rejected for boss@example.com');
    this.sent.push(input);
  }
}

export function pgliteDb(): Db {
  const pg = new PGlite({ parsers: { 20: (v: string) => Number(v) } });
  const kysely = new Kysely<Database>({ dialect: new PGliteDialect(pg) });
  return { kysely, dialect: 'postgres', engine: 'postgres', describe: 'pglite', close: () => kysely.destroy() };
}

export interface HarnessOptions {
  debounceMs?: number;
  maxWaitMs?: number | null;
  alertIntervalMs?: number;
  hooks?: WorkerHooks;
  store?: MemoryStore | null;
}

export interface Harness {
  main: Db;
  backup: Db;
  clock: ManualClock;
  sender: FakeSender;
  store: MemoryStore;
  service: BackupService;
  worker: BackupWorker;
  hooks: WorkerHooks;
  /** A new worker on the same databases (a restart, or a second container) */
  newWorker: (id?: string) => BackupWorker;
  tick: (w?: BackupWorker) => Promise<TickReport>;
  /** Ticks until the report matches (each tick moves the clock by `stepMs`) */
  tickUntil: (pred: (r: TickReport) => boolean, opts?: { stepMs?: number; max?: number; w?: BackupWorker }) => Promise<TickReport>;
  /** Turns the backup on (as the panel does) and runs the initial clone */
  enable: () => Promise<void>;
  /** Waits for the idle interval and applies what is pending */
  flush: () => Promise<TickReport>;
  addNote: (uid: string, body: string, position?: number) => Promise<void>;
  setNote: (uid: string, body: string) => Promise<void>;
  liveRows: <T = Record<string, unknown>>(table: string, order?: string) => Promise<T[]>;
  mainRows: <T = Record<string, unknown>>(table: string, order?: string) => Promise<T[]>;
  /** Every replicated table has the same rows in both databases */
  sameData: () => Promise<string[]>;
  close: () => Promise<void>;
}

export const noteUid = (n: number | string): string => `note${n}`.padEnd(64, 'x');

export async function createHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const main = pgliteDb();
  const backup = pgliteDb();
  await migrateToLatest(main);
  // An administrator and a user, like an instance after «migrate»
  const now = new Date(T0).toISOString();
  await main.kysely
    .insertInto('users')
    .values([
      { uid: 'A'.repeat(64), username: 'boss', username_key: 'boss', password_hash: 'x', role: 'admin', status: 'active', locale: 'en_US', api_access: false, created_at: now, updated_at: now },
      { uid: 'B'.repeat(64), username: 'ana', username_key: 'ana', password_hash: 'x', role: 'user', status: 'active', api_access: false, created_at: now, updated_at: now },
    ])
    .execute();
  const clock = new ManualClock();
  const sender = new FakeSender();
  const store = opts.store ?? new MemoryStore();
  const hooks: WorkerHooks = opts.hooks ?? {};
  const cfg = {
    debounceMs: opts.debounceMs ?? BACKUP.debounceMsDefault,
    maxWaitMs: opts.maxWaitMs ?? null,
    alertIntervalMs: opts.alertIntervalMs ?? 6 * HOUR_MS,
  };
  const serverCfg = loadConfig({
    NODE_ENV: 'test',
    ADMIN_USERNAME: 'boss',
    ADMIN_PASSWORD: 'Boss-pass-1234',
    IP_COUNTRY_FILE: '',
    DB_HOST: 'db',
    DB_NAME: 'plan',
    BACKUP_DB_HOST: 'backup-db',
    BACKUP_DB_NAME,
    BACKUP_DEBOUNCE_MS: String(cfg.debounceMs),
    ...(cfg.maxWaitMs ? { BACKUP_MAX_WAIT_MS: String(cfg.maxWaitMs) } : {}),
  } as NodeJS.ProcessEnv);
  const service = new BackupService(serverCfg, main, quiet, new Audit(main), { backupDb: backup, clock: clock.now });
  const newWorker = (id = 'w1') => new BackupWorker({ main, backup, cfg, log: quiet, sender, store, clock: clock.now, workerId: id, heartbeatFile: null, hooks });
  const worker = newWorker('w1');
  const tick = (w: BackupWorker = worker) => w.tick();
  const tickUntil: Harness['tickUntil'] = async (pred, o = {}) => {
    const max = o.max ?? 50;
    let last: TickReport = { action: 'idle' };
    for (let i = 0; i < max; i++) {
      last = await tick(o.w ?? worker);
      if (pred(last)) return last;
      clock.advance(o.stepMs ?? BACKUP.pollMs);
    }
    throw new Error(`No matching tick after ${max} ticks (last: ${JSON.stringify(last)})`);
  };
  const h: Harness = {
    main,
    backup,
    clock,
    sender,
    store,
    service,
    worker,
    hooks,
    newWorker,
    tick,
    tickUntil,
    enable: async () => {
      await service.enable(ADMIN_ACTOR, { confirmTarget: BACKUP_DB_NAME }, null);
      const r = await tick();
      if (r.action !== 'task' || r.status !== 'done') throw new Error(`The clone did not finish: ${JSON.stringify(r)}`);
    },
    flush: async () => {
      await tick();
      clock.advance(cfg.debounceMs);
      return tickUntil((r) => r.action === 'applied' || r.action === 'caught-up' || r.action === 'failed');
    },
    addNote: async (uid, body, position = 0) => {
      const at = clock.iso();
      await main.kysely.insertInto('notes').values({ uid, user_id: 2, body, position, created_at: at, updated_at: at }).execute();
    },
    setNote: async (uid, body) => {
      await main.kysely.updateTable('notes').set({ body, updated_at: clock.iso() }).where('uid', '=', uid).execute();
    },
    liveRows: async <T>(table: string, order = '1') => (await sql<T>`select * from ${sql.id(BACKUP.schemas.live, table)} order by ${sql.raw(order)}`.execute(backup.kysely)).rows,
    mainRows: async <T>(table: string, order = '1') => (await sql<T>`select * from ${sql.id(table)} order by ${sql.raw(order)}`.execute(main.kysely)).rows,
    sameData: async () => {
      const diff: string[] = [];
      for (const t of REPLICATED_TABLES) {
        const a = await checksumTable(main.kysely, 'public', t.name);
        const b = await checksumTable(backup.kysely, BACKUP.schemas.live, t.name);
        if (a.rows !== b.rows || a.sum !== b.sum) diff.push(`${t.name}: main ${a.rows}, backup ${b.rows}`);
      }
      return diff;
    },
    close: async () => {
      await main.close();
      await backup.close();
    },
  };
  return h;
}
