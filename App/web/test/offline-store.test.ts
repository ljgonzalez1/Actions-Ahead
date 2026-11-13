import { FORMAT_VERSION } from '@plan/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accessOfflineQueue, authorizeOfflineAccount, clearOfflineCommands, clearOfflineSnapshot, readOfflineSnapshot, settleOfflineCommand, writeOfflineSnapshot, type OfflineQueue, type OfflineSnapshot } from '../src/app/offline.ts';
import { DEFAULT_PREFS } from '../src/app/prefs.ts';

type Request = { result?: unknown; onsuccess?: () => void };
const accounts = new Map<string, string>();
const snapshots = new Map<string, unknown>();
const queues = new Map<string, unknown>();
const db = {
  close() {},
  onversionchange: () => {},
  transaction() {
    const tx = {
      oncomplete: () => {},
      objectStore(name: string) {
        const data = name === 'snapshots' ? snapshots : queues;
        return {
          get(key: string) {
            const request: Request = {};
            queueMicrotask(() => {
              request.result = structuredClone(data.get(key));
              request.onsuccess?.();
            });
            return request;
          },
          put: (value: unknown, key: string) => data.set(key, structuredClone(value)),
          delete: (key: string) => data.delete(key),
        };
      },
    };
    setTimeout(() => tx.oncomplete(), 0);
    return tx;
  },
};
const alice = 'a'.repeat(64);
const bob = 'b'.repeat(64);
const planUid = 'p'.repeat(64);
const anchor = { planUid, epoch: 1, at: 100, device: 'dev-qa', token: 'anchor-qa' };
const head = (seq: number) => ({ seq, hash: String(seq).padStart(64, '0') });
const snapshot = (seq: number, uid = alice, epoch = 1): OfflineSnapshot => ({
  user: {
    id: 1, username: 'alice', role: 'user', uid, locale: 'en_GB',
    profile: { firstNames: null, lastNames: null, birthDate: null, phone: null, email: null },
    profileIncomplete: true, apiAccess: false, prefs: {},
  },
  plan: {
    document: { format: FORMAT_VERSION, plan: { uid: planUid, title: 'Private plan' }, lines: [] },
    offlineAnchor: { ...anchor, epoch }, rev: seq, hash: '', seq, seqHash: head(seq).hash,
    updatedAt: '', nodes: {}, lines: {}, tabs: [], lineTabs: {}, attachments: [],
    storage: { used: 0, warn: 10, quota: 20 }, backup: null, issues: [],
  },
  device: { view: 'diagram', sidebarOpen: true }, prefs: DEFAULT_PREFS, savedAt: 100 + seq,
});
const queue = (): OfflineQueue => ({
  anchor, base: head(1),
  entries: ['first', 'second'].map((id) => ({ id, kind: 'edit' as const, request: { rev: 1, ops: [] } })),
});

beforeEach(() => {
  accounts.clear();
  snapshots.clear();
  queues.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => accounts.get(key) ?? null,
    setItem: (key: string, value: string) => accounts.set(key, value),
  });
  vi.stubGlobal('indexedDB', {
    open() {
      const request = { result: db, onsuccess: () => {} };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  });
  authorizeOfflineAccount(alice);
});
afterEach(() => {
  db.onversionchange();
  vi.unstubAllGlobals();
});

describe('offline snapshot and command storage', () => {
  it('distinguishes a missing cache, corrupt data and an unavailable store', async () => {
    expect(await readOfflineSnapshot()).toEqual({ problem: 'missing' });
    snapshots.set(alice, snapshot(1, bob));
    expect(await readOfflineSnapshot()).toEqual({ problem: 'unreadable' });
    db.onversionchange();
    vi.stubGlobal('indexedDB', { open() { throw new Error('Unavailable'); } });
    expect(await readOfflineSnapshot()).toEqual({ problem: 'storage' });
  });

  it('isolates accounts and preserves pending work across expiry until explicitly cleared', async () => {
    expect(await writeOfflineSnapshot(snapshot(1))).toBe(true);
    await accessOfflineQueue(alice, queue);
    authorizeOfflineAccount(bob);
    expect(await readOfflineSnapshot()).toEqual({ problem: 'missing' });
    expect(await accessOfflineQueue(alice)).toBeNull();
    expect(await writeOfflineSnapshot(snapshot(2))).toBe(false);
    expect(await writeOfflineSnapshot(snapshot(1, bob))).toBe(true);

    authorizeOfflineAccount(null);
    await clearOfflineSnapshot(alice);
    expect(await readOfflineSnapshot()).toEqual({ problem: 'missing' });
    authorizeOfflineAccount(alice);
    expect(await accessOfflineQueue(alice)).toEqual(queue());
    await clearOfflineCommands(alice);
    expect(await accessOfflineQueue(alice)).toBeNull();
    authorizeOfflineAccount(bob);
    expect(await readOfflineSnapshot()).toMatchObject({ snapshot: { user: { uid: bob } } });
  });

  it('keeps the newest epoch and sequence when snapshots arrive out of order', async () => {
    expect(await writeOfflineSnapshot(snapshot(8))).toBe(true);
    expect(await writeOfflineSnapshot({ ...snapshot(7), savedAt: 9_999 })).toBe(false);
    expect(await writeOfflineSnapshot(snapshot(1, alice, 2))).toBe(true);
    expect(await writeOfflineSnapshot(snapshot(9))).toBe(false);
    expect(await readOfflineSnapshot()).toMatchObject({ snapshot: { plan: { seq: 1, offlineAnchor: { epoch: 2 } } } });
  });

  it('updates the queue and snapshot with a receipt for exactly the current command', async () => {
    await accessOfflineQueue(alice, queue);
    await settleOfflineCommand(snapshot(9), 'different', head(9), 9);
    expect(await readOfflineSnapshot()).toEqual({ problem: 'missing' });
    expect(await settleOfflineCommand(snapshot(2), 'first', head(2), 2)).toMatchObject({
      base: head(2), rev: 2, entries: [{ id: 'second' }],
    });
    expect((await accessOfflineQueue(alice))?.review).toBeUndefined();
    expect(await settleOfflineCommand(snapshot(3), 'second', head(3), 3)).toBeNull();
    expect(await readOfflineSnapshot()).toMatchObject({ snapshot: { plan: { seq: 3 } } });
    expect(await accessOfflineQueue(alice)).toBeNull();
  });

  it.each([false, true])('opens review if another change is already in the %s cached snapshot', async (cached) => {
    await accessOfflineQueue(alice, queue);
    if (cached) await writeOfflineSnapshot(snapshot(5));
    expect(await settleOfflineCommand(snapshot(cached ? 2 : 5), 'first', head(2), 2)).toMatchObject({
      base: head(2), rev: 2, entries: [{ id: 'second' }], review: true, reason: 'conflict',
    });
    expect(await readOfflineSnapshot()).toMatchObject({ snapshot: { plan: { seq: 5 } } });
  });
});
