import { BACKUP } from '@plan/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readCheckpoint } from '../../src/backup/checkpoint.ts';
import { IdleWindow } from '../../src/backup/idle.ts';
import { BackupWorker } from '../../src/backup/worker.ts';
import { quiet } from '../helpers.ts';
import { createHarness, noteUid, type Harness } from './harness.ts';

// Two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** AP2_BACKUP_SYNC: the idle interval (5 s by default) and the optional cap under sustained load */

describe('AP2_BACKUP_SYNC · idle window', () => {
  it('is due exactly when the idle interval ends after the last observed commit (just before / at / after)', () => {
    const w = new IdleWindow(5000, null);
    w.observe(1, 0, 0);
    expect(w.due(0, 4999)).toBe(false);
    expect(w.due(0, 5000)).toBe(true);
    expect(w.due(0, 5001)).toBe(true);
    expect(w.remainingMs(0, 4000)).toBe(1000);
  });

  it('restarts with every commit and is never due without pending changes', () => {
    const w = new IdleWindow(5000, null);
    expect(w.due(0, 10_000)).toBe(false);
    expect(w.remainingMs(0, 10_000)).toBeNull();
    w.observe(1, 0, 0);
    w.observe(2, 0, 3000);
    expect(w.due(0, 7999)).toBe(false);
    expect(w.due(0, 8000)).toBe(true);
    // The same head seen again does not restart it
    w.observe(2, 0, 7000);
    expect(w.due(0, 8000)).toBe(true);
    // Caught up: nothing pending
    w.observe(2, 2, 9000);
    expect(w.due(2, 20_000)).toBe(false);
  });

  it('lets a batch through at the cap under sustained load, and the cap does not change the behaviour at rest', () => {
    const capped = new IdleWindow(5000, 20_000);
    for (let t = 0; t <= 19_000; t += 1000) {
      capped.observe(t / 1000 + 1, 0, t);
      expect(capped.due(0, t)).toBe(false);
    }
    capped.observe(21, 0, 20_000);
    expect(capped.due(0, 20_000)).toBe(true);
    capped.applied(21, 20_000);
    // At rest, with and without a cap, due at the same moment
    const plain = new IdleWindow(5000, null);
    const withCap = new IdleWindow(5000, 20_000);
    for (const w of [plain, withCap]) {
      w.observe(1, 0, 100);
      expect(w.due(0, 5099)).toBe(false);
      expect(w.due(0, 5100)).toBe(true);
    }
  });
});

describe('AP2_BACKUP_SYNC · the worker loop with fake timers', () => {
  let h: Harness | null = null;
  let loop: BackupWorker | null = null;
  afterEach(async () => {
    await loop?.stop();
    vi.useRealTimers();
    await h?.close();
    h = null;
    loop = null;
  });

  it('several writes inside the window give one batch 5 s after the last one', async () => {
    h = await createHarness();
    await h.enable();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(h.clock.ms);
    loop = new BackupWorker({ main: h.main, backup: h.backup, cfg: { debounceMs: 5000, maxWaitMs: null, alertIntervalMs: 6 * 3600_000 }, log: quiet, sender: h.sender, store: h.store, workerId: 'w1', heartbeatFile: null });
    loop.start();
    const batches = async () => (await readCheckpoint(h!.backup.kysely))?.batches ?? 0;
    for (let i = 1; i <= 4; i++) {
      await h.addNote(noteUid(i), `n${i}`);
      await vi.advanceTimersByTimeAsync(2000);
    }
    // 2 s after the last write: nothing copied yet
    expect(await h.liveRows('notes')).toEqual([]);
    await vi.advanceTimersByTimeAsync(2500);
    expect(await h.liveRows('notes')).toEqual([]);
    await vi.advanceTimersByTimeAsync(BACKUP.pollMs * 3);
    expect((await h.liveRows('notes')).length).toBe(4);
    expect(await batches()).toBe(1);
  });
});
