import { BACKUP } from '@plan/config';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readHead } from '../src/backup/capture.ts';
import { checksumTable, REPLICATED_TABLES } from '../src/backup/tables.ts';
import { BackupWorker, type TickReport, type WorkerHooks } from '../src/backup/worker.ts';
import { BackupService } from '../src/backup/service.ts';
import { loadConfig } from '../src/config/env.ts';
import type { Db } from '../src/db/connection.ts';
import { migrateToLatest } from '../src/db/migrator.ts';
import type { Database } from '../src/db/schema.ts';
import { Audit } from '../src/services/audit.ts';
import { readSyncEpoch } from '../src/services/epoch.ts';
import { MemoryStore } from '../src/services/storage/objectStore.ts';
import { FakeSender, ManualClock } from '../test/backup/harness.ts';
import { quiet } from '../test/helpers.ts';

/**
 * REQ_BACKUP_* against a real PostgreSQL (the parts an embedded single-session PostgreSQL cannot
 * show): commits in an order different from their start, from several sessions; the write barrier
 * seen by another session; a clone with writes committed during its snapshot; a restore while
 * another session tries to write.
 *
 * Skipped unless TEST_PG_URL (main) and TEST_PG_BACKUP_URL (backup) are set — the Docker test stage
 * of the infra area starts both. They may be two databases of one server. Each run works in its own
 * schema of the main database and drops what it created.
 *   TEST_PG_URL=postgres://u:p@localhost:5432/plan_test TEST_PG_BACKUP_URL=postgres://u:p@localhost:5432/plan_test_backup \
 *     npx vitest run --config vitest.docker.config.ts
 */

const MAIN_URL = process.env['TEST_PG_URL'];
const BACKUP_URL = process.env['TEST_PG_BACKUP_URL'];
const enabled = !!MAIN_URL && !!BACKUP_URL;

pg.types.setTypeParser(20, (v) => Number(v));
const schema = `bk_${randomBytes(4).toString('hex')}`;
const metaSchema = `${schema}_meta`;

function pool(url: string, searchPath: string): pg.Pool {
  return new pg.Pool({ connectionString: url, max: 6, options: `-c search_path=${searchPath}` });
}

function dbOf(p: pg.Pool): Db {
  const kysely = new Kysely<Database>({ dialect: new PostgresDialect({ pool: p }) });
  return { kysely, dialect: 'postgres', engine: 'postgres', describe: 'test', close: () => kysely.destroy() };
}

describe.skipIf(!enabled)('REQ_BACKUP_* on a real PostgreSQL', () => {
  let mainPool: pg.Pool;
  let backupPool: pg.Pool;
  let main: Db;
  let backup: Db;
  let clock: ManualClock;
  let worker: BackupWorker;
  let service: BackupService;
  const hooks: WorkerHooks = {};
  const admin = { id: 1, username: 'boss' };

  const tick = (): Promise<TickReport> => worker.tick();
  async function flush(): Promise<TickReport> {
    await tick();
    clock.advance(BACKUP.debounceMsDefault);
    return tick();
  }
  async function sameData(): Promise<string[]> {
    const diff: string[] = [];
    for (const t of REPLICATED_TABLES) {
      const a = await checksumTable(main.kysely, schema, t.name);
      const b = await checksumTable(backup.kysely, BACKUP.schemas.live, t.name);
      if (a.rows !== b.rows || a.sum !== b.sum) diff.push(`${t.name}: ${a.rows} / ${b.rows}`);
    }
    return diff;
  }
  /** A separate session of the main database (another API replica) */
  async function session(): Promise<pg.PoolClient> {
    return mainPool.connect();
  }
  const note = (n: number) => `n${n}`.padEnd(64, 'x');
  const insertNote = (c: pg.PoolClient | pg.Pool, n: number, body: string) => c.query(`insert into notes (uid, user_id, body, position, created_at, updated_at) values ($1, 2, $2, 0, 'x', 'x')`, [note(n), body]);

  beforeAll(async () => {
    const setup = new pg.Pool({ connectionString: MAIN_URL, max: 1 });
    await setup.query(`create schema ${schema}`);
    await setup.end();
    const bsetup = new pg.Pool({ connectionString: BACKUP_URL, max: 1 });
    await bsetup.query(`create schema if not exists ${metaSchema}`);
    await bsetup.end();
    mainPool = pool(MAIN_URL ?? '', schema);
    backupPool = pool(BACKUP_URL ?? '', metaSchema);
    main = dbOf(mainPool);
    backup = dbOf(backupPool);
    await migrateToLatest(main);
    await mainPool.query(
      `insert into users (uid, username, username_key, password_hash, role, status, api_access, token_version, created_at, updated_at) values ($1, 'boss', 'boss', 'x', 'admin', 'active', false, 1, 'x', 'x'), ($2, 'ana', 'ana', 'x', 'user', 'active', false, 1, 'x', 'x')`,
      ['A'.repeat(64), 'B'.repeat(64)],
    );
    clock = new ManualClock();
    worker = new BackupWorker({
      main,
      backup,
      cfg: { debounceMs: BACKUP.debounceMsDefault, maxWaitMs: null, alertIntervalMs: 6 * 3600_000 },
      log: quiet,
      sender: new FakeSender(),
      store: new MemoryStore(),
      clock: clock.now,
      workerId: 'docker',
      heartbeatFile: null,
      hooks,
    });
    const cfg = loadConfig({ NODE_ENV: 'test', ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'Boss-pass-1234', IP_COUNTRY_FILE: '', DB_HOST: 'db', BACKUP_DB_HOST: 'backup', BACKUP_DB_NAME: 'plan_backup' } as NodeJS.ProcessEnv);
    service = new BackupService(cfg, main, quiet, new Audit(main), { backupDb: backup, clock: clock.now });
    await service.enable(admin, { confirmTarget: 'plan_backup' }, null);
    // The first full copy must have finished before every test (a hook: no expect here)
    const first = await tick();
    if (first?.action !== 'task' || first.status !== 'done') throw new Error(`the first copy did not finish: ${JSON.stringify(first)}`);
  });

  afterEach(() => {
    delete hooks.clone;
    delete hooks.restore;
    delete hooks.apply;
  });

  afterAll(async () => {
    await main.kysely.destroy();
    await backup.kysely.destroy();
    const cleanup = new pg.Pool({ connectionString: MAIN_URL, max: 1 });
    await cleanup.query(`drop schema if exists ${schema} cascade`);
    await cleanup.query(`drop schema if exists ${BACKUP.schemas.candidate} cascade`);
    await cleanup.query(`drop schema if exists ${BACKUP.schemas.returnPoint} cascade`);
    await cleanup.end();
    const bcleanup = new pg.Pool({ connectionString: BACKUP_URL, max: 1 });
    await bcleanup.query(`drop schema if exists ${metaSchema} cascade`);
    await bcleanup.query(`drop schema if exists ${BACKUP.schemas.live} cascade`);
    await bcleanup.query(`drop schema if exists ${BACKUP.schemas.staging} cascade`);
    await bcleanup.end();
  });

  it('REQ_BACKUP_SYNC: a transaction that started first but committed last is applied last (commit order, not start order)', async () => {
    await insertNote(mainPool, 1, 'start');
    await flush();
    const a = await session();
    const b = await session();
    try {
      await a.query('begin');
      const ta = await a.query<{ x: number }>('select txid_current() as x');
      await a.query(`update users set updated_at = 'a' where id = 1`);
      await b.query('begin');
      const tb = await b.query<{ x: number }>('select txid_current() as x');
      await b.query(`update notes set body = 'from B (started second, committed first)' where uid = $1`, [note(1)]);
      await b.query('commit');
      await a.query(`update notes set body = 'from A (started first, committed last)' where uid = $1`, [note(1)]);
      await a.query('commit');
      expect(Number(ta.rows[0]?.x)).toBeLessThan(Number(tb.rows[0]?.x));
      const seqs = await mainPool.query<{ txid: number; commit_seq: number }>('select txid, commit_seq from backup_txn order by commit_seq');
      const byTxid = new Map(seqs.rows.map((r) => [Number(r.txid), Number(r.commit_seq)]));
      expect(byTxid.get(Number(tb.rows[0]?.x))).toBeLessThan(byTxid.get(Number(ta.rows[0]?.x)) ?? 0);
    } finally {
      a.release();
      b.release();
    }
    expect((await flush()).action).toBe('applied');
    const r = await sql<{ body: string }>`select body from ${sql.id(BACKUP.schemas.live, 'notes')} where uid = ${note(1)}`.execute(backup.kysely);
    expect(r.rows[0]?.body).toBe('from A (started first, committed last)');
    expect(await sameData()).toEqual([]);
  });

  it('REQ_BACKUP_SYNC: an open transaction is never skipped: it is copied after it commits, rolled back ones never', async () => {
    const open = await session();
    const doomed = await session();
    try {
      await open.query('begin');
      await insertNote(open, 10, 'committed late');
      await doomed.query('begin');
      await insertNote(doomed, 11, 'rolled back');
      await insertNote(mainPool, 12, 'committed meanwhile');
      expect((await flush()).action).toBe('applied');
      await doomed.query('rollback');
      await open.query('commit');
    } finally {
      open.release();
      doomed.release();
    }
    expect((await flush()).action).toBe('applied');
    expect(await sameData()).toEqual([]);
    const uids = await sql<{ uid: string }>`select uid from ${sql.id(BACKUP.schemas.live, 'notes')} order by uid`.execute(backup.kysely);
    expect(uids.rows.map((r) => r.uid)).toEqual(expect.arrayContaining([note(10), note(12)]));
    expect(uids.rows.map((r) => r.uid)).not.toContain(note(11));
  });

  it('REQ_BACKUP_SYNC: many sessions updating the same row concurrently end equal in the backup (commit order under contention)', async () => {
    await mainPool.query(`insert into app_settings (key, value, updated_at) values ('counter', '0', 'x') on conflict (key) do update set value = '0'`);
    const sessions = await Promise.all(Array.from({ length: 6 }, () => session()));
    try {
      await Promise.all(
        sessions.map(async (c, i) => {
          for (let k = 0; k < 15; k++) {
            await c.query('begin');
            await c.query(`update app_settings set value = (value::int + 1)::text, updated_at = $1 where key = 'counter'`, [`s${i}-${k}`]);
            await insertNote(c, 1000 + i * 100 + k, `s${i}-${k}`);
            if (k % 5 === 4) await c.query('rollback');
            else await c.query('commit');
          }
        }),
      );
    } finally {
      for (const c of sessions) c.release();
    }
    expect((await mainPool.query(`select value from app_settings where key = 'counter'`)).rows[0]?.value).toBe(String(6 * 12));
    expect((await flush()).action).toBe('applied');
    expect(await sameData()).toEqual([]);
  });

  it('REQ_BACKUP_RESTORE: while the barrier lock is held, a write of another session fails at commit with PM503; reads work', async () => {
    const holder = await session();
    const writer = await session();
    try {
      await writer.query('begin');
      await insertNote(writer, 20, 'in flight when the barrier went up');
      await holder.query('select pg_advisory_lock($1, $2)', [BACKUP.lockKeys.space, BACKUP.lockKeys.barrier]);
      await expect(writer.query('commit')).rejects.toMatchObject({ code: BACKUP.maintenanceSqlState });
      await expect(insertNote(writer, 21, 'new write')).rejects.toMatchObject({ code: BACKUP.maintenanceSqlState });
      expect((await writer.query('select count(*)::int as n from notes')).rows[0]).toBeTruthy();
      await holder.query('select pg_advisory_unlock($1, $2)', [BACKUP.lockKeys.space, BACKUP.lockKeys.barrier]);
      await insertNote(writer, 22, 'after the barrier');
    } finally {
      holder.release();
      writer.release();
    }
    const n = await mainPool.query<{ uid: string }>('select uid from notes where uid in ($1, $2, $3)', [note(20), note(21), note(22)]);
    expect(n.rows.map((r) => r.uid)).toEqual([note(22)]);
  });

  it('REQ_BACKUP_TOGGLE: turned off and on again, writes committed during the snapshot of the clone are copied right after it', async () => {
    let written = false;
    hooks.clone = {
      afterChunk: async (table) => {
        if (written || table !== 'notes') return;
        written = true;
        await insertNote(mainPool, 30, 'committed during the clone');
        await mainPool.query(`update notes set body = 'changed during the clone' where uid = $1`, [note(1)]);
      },
    };
    // The copy is rebuilt only by turning the backup off and on again
    await service.disable(admin, null);
    expect((await tick()).action).toBe('disabled');
    await service.enable(admin, { confirmTarget: 'plan_backup' }, null);
    expect(await tick()).toMatchObject({ action: 'task', kind: 'enable', status: 'done' });
    expect(written).toBe(true);
    expect(await sameData()).not.toEqual([]);
    expect((await flush()).action).toBe('applied');
    expect(await sameData()).toEqual([]);
  });

  it('REQ_BACKUP_RESTORE: restores while another session tries to write (refused, not lost silently), rotates the epoch', async () => {
    await flush();
    await insertNote(mainPool, 40, 'after the point: lost by the restore');
    const epoch = await readSyncEpoch(main.kysely);
    const st = await service.status();
    let refused: unknown = null;
    hooks.restore = {
      stage: async (s) => {
        if (s !== 'switch') return;
        const other = await session();
        try {
          await insertNote(other, 41, 'during the switch');
        } catch (e) {
          refused = e;
        } finally {
          other.release();
        }
      },
    };
    await service.restore(admin, { point: { generation: st.generation, seq: st.lastCopy.seq }, acknowledgeLoss: true }, null);
    expect(await tick()).toMatchObject({ action: 'task', kind: 'restore', status: 'done' });
    expect(refused).toMatchObject({ code: BACKUP.maintenanceSqlState });
    const uids = await mainPool.query<{ uid: string }>('select uid from notes where uid in ($1, $2)', [note(40), note(41)]);
    expect(uids.rows).toEqual([]);
    expect(await readSyncEpoch(main.kysely)).not.toBe(epoch);
    // Writes work again and the copy goes on
    await insertNote(mainPool, 42, 'after the restore');
    expect(await readHead(main.kysely)).toBeGreaterThan(st.lastCopy.seq);
    expect((await flush()).action).toBe('applied');
    expect(await sameData()).toEqual([]);
  });
});
