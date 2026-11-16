import { BACKUP } from '@plan/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readState } from '../../src/backup/state.ts';
import { schemaExists } from '../../src/backup/tables.ts';
import { BackupWorker, type WorkerHooks } from '../../src/backup/worker.ts';
import { quiet } from '../helpers.ts';
import { ADMIN_ACTOR, BACKUP_DB_NAME, createHarness, noteUid, type Harness } from './harness.ts';

// Two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/**
 * REQ_BACKUP_SYNC · the lease of the backup worker is renewed all along a long task (a clone, a
 * restore): a standby never takes over a task that is alive, a worker that lost its lease finishes
 * nothing, and a worker that died is still replaced.
 */

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A worker on the harness databases; `renewEveryMs` is real time (a dead worker never renews: a huge value) */
function worker(id: string, hooks: WorkerHooks, renewEveryMs: number): BackupWorker {
  return new BackupWorker({ main: h.main, backup: h.backup, cfg: { debounceMs: BACKUP.debounceMsDefault, maxWaitMs: null, alertIntervalMs: BACKUP.alertCheckMs }, log: quiet, sender: h.sender, store: h.store, clock: h.clock.now, workerId: id, heartbeatFile: null, hooks, renewEveryMs });
}

/** A pause the test opens and closes, at a stage of a task */
function pause() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const state = { reached: false };
  return {
    state,
    wait: async () => {
      state.reached = true;
      await gate;
    },
    release: () => release(),
  };
}

const LONG = BACKUP.leaseMs * 3;

describe('REQ_BACKUP_SYNC · the lease during a long clone', () => {
  it('a healthy clone keeps its lease and its heartbeat far beyond the lease time: the standby waits', async () => {
    h = await createHarness();
    const p = pause();
    const w1 = worker('w1', { clone: { onProgress: async (x) => (x.phase === 'verify' ? p.wait() : undefined) } }, 5);
    const w2 = worker('w2', {}, 5);
    await h.service.enable(ADMIN_ACTOR, { confirmTarget: BACKUP_DB_NAME }, null);
    const running = w1.tick();
    await vi.waitFor(() => expect(p.state.reached).toBe(true));
    h.clock.advance(LONG);
    // The keeper of w1 renews at the new time
    await vi.waitFor(async () => expect((await readState(h.main.kysely)).heartbeatAt).toBe(h.clock.iso()));
    expect(await w2.tick()).toEqual({ action: 'not-leader' });
    expect(await schemaExists(h.backup.kysely, BACKUP.schemas.staging)).toBe(true);
    p.release();
    expect(await running).toEqual({ action: 'task', kind: 'enable', status: 'done' });
    expect((await readState(h.main.kysely)).mode).toBe('available');
  });

  it('a worker that finds its lease taken stops without finishing the clone; the holder finishes it', async () => {
    h = await createHarness();
    const p = pause();
    const w1 = worker('w1', { clone: { onProgress: async (x) => (x.phase === 'verify' ? p.wait() : undefined) } }, 5);
    await h.service.enable(ADMIN_ACTOR, { confirmTarget: BACKUP_DB_NAME }, null);
    const running = w1.tick();
    await vi.waitFor(() => expect(p.state.reached).toBe(true));
    // Another worker holds the lease now (w1 could not renew in time, for example)
    await h.main.kysely.updateTable('backup_state').set({ worker_id: 'w2', lease_until: new Date(h.clock.ms + BACKUP.leaseMs).toISOString() }).where('id', '=', 'main').execute();
    await sleep(30);
    p.release();
    expect(await running).toEqual({ action: 'task', kind: 'enable', status: 'skipped' });
    const st = await readState(h.main.kysely);
    expect(st.mode).toBe('rebuilding');
    expect(st.workerId).toBe('w2');
    // The holder resumes the task (the clone is made again from the start)
    const w2 = worker('w2', {}, 5);
    expect(await w2.tick()).toEqual({ action: 'task', kind: 'enable', status: 'done' });
    expect((await readState(h.main.kysely)).mode).toBe('available');
  });

  it('a worker that died (no renewal) is replaced once its lease expires', async () => {
    h = await createHarness();
    const p = pause();
    const dead = worker('w1', { clone: { onProgress: async (x) => (x.phase === 'verify' ? p.wait() : undefined) } }, 3_600_000);
    await h.service.enable(ADMIN_ACTOR, { confirmTarget: BACKUP_DB_NAME }, null);
    const zombie = dead.tick();
    await vi.waitFor(() => expect(p.state.reached).toBe(true));
    const w2 = worker('w2', {}, 5);
    // Within the lease: the standby waits
    expect(await w2.tick()).toEqual({ action: 'not-leader' });
    h.clock.advance(BACKUP.leaseMs + 1);
    expect(await w2.tick()).toEqual({ action: 'task', kind: 'enable', status: 'done' });
    expect((await readState(h.main.kysely)).mode).toBe('available');
    // If the dead one ever wakes up, it finishes nothing (the fence) and the task stays done
    p.release();
    expect(await zombie).toEqual({ action: 'task', kind: 'enable', status: 'skipped' });
    const st = await h.service.status();
    expect(st.task).toMatchObject({ kind: 'enable', status: 'done' });
    expect(st.mode).toBe('available');
    expect(await h.sameData()).toEqual([]);
  });
});

describe('REQ_BACKUP_RESTORE · the lease during a long restore', () => {
  async function requestRestore(): Promise<void> {
    await h.enable();
    await h.addNote(noteUid(1), 'uno');
    await h.flush();
    const st = await h.service.status();
    await h.service.restore(ADMIN_ACTOR, { point: { generation: st.generation, seq: st.lastCopy.seq }, acknowledgeLoss: true }, null);
  }

  it('a healthy restore keeps its lease beyond the lease time: the standby never touches its candidate', async () => {
    h = await createHarness();
    await requestRestore();
    const p = pause();
    const r1 = worker('r1', { restore: { stage: async (s) => (s === 'validate' ? p.wait() : undefined) } }, 5);
    const r2 = worker('r2', {}, 5);
    // The harness worker held the lease: it is released as when it stops
    await h.worker.stop();
    const running = r1.tick();
    await vi.waitFor(() => expect(p.state.reached).toBe(true));
    h.clock.advance(LONG);
    await vi.waitFor(async () => expect((await readState(h.main.kysely)).heartbeatAt).toBe(h.clock.iso()));
    expect(await r2.tick()).toEqual({ action: 'not-leader' });
    expect(await schemaExists(h.main.kysely, BACKUP.schemas.candidate)).toBe(true);
    p.release();
    expect(await running).toEqual({ action: 'task', kind: 'restore', status: 'done' });
  });

  it('a restore whose worker died is ended as interrupted by the worker that takes the lease; the main database is as it was', async () => {
    h = await createHarness();
    await requestRestore();
    const p = pause();
    const dead = worker('r1', { restore: { stage: async (s) => (s === 'validate' ? p.wait() : undefined) } }, 3_600_000);
    await h.worker.stop();
    const zombie = dead.tick();
    await vi.waitFor(() => expect(p.state.reached).toBe(true));
    const notes = await h.mainRows<{ uid: string }>('notes', 'uid');
    h.clock.advance(BACKUP.leaseMs + 1);
    const r2 = worker('r2', {}, 5);
    expect(await r2.tick()).toEqual({ action: 'task', kind: 'restore', status: 'failed' });
    expect(await schemaExists(h.main.kysely, BACKUP.schemas.candidate)).toBe(false);
    expect((await h.service.status()).lastRestore).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
    // The dead one wakes up: it switches nothing
    p.release();
    expect(['skipped', 'failed']).toContain(((await zombie) as { status: string }).status);
    expect(await h.mainRows<{ uid: string }>('notes', 'uid')).toEqual(notes);
  });
});
