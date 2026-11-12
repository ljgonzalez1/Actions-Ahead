import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalAssistantDraft } from '../src/app/offline.ts';

import { offlineIndexedDbFixture } from './support/offlineIndexedDb.ts';

let database: ReturnType<typeof offlineIndexedDbFixture>;
let storage: Map<string, string>;
const draft = (request: string, savedAt: number): LocalAssistantDraft => ({ request, structure: '', serverVersion: 0, savedAt, dirty: true });

beforeEach(() => {
  vi.resetModules();
  database = offlineIndexedDbFixture();
  storage = new Map();
  vi.stubGlobal('indexedDB', database.indexedDB);
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); } });
});
afterEach(() => vi.unstubAllGlobals());

describe('assistant draft IndexedDB isolation', () => {
  it('preserves a request after expiry but protects it from a different account', async () => {
    const offline = await import('../src/app/offline.ts');
    offline.authorizeOfflineAccount('alice');
    await offline.writeLocalAssistantDraft('alice', 'create', '', draft('A request before the session expires', 100));
    await offline.clearExpiredOfflineSnapshots();
    offline.authorizeOfflineAccount(null);
    expect(await offline.readLocalAssistantDraft('alice', 'create', '')).toBeNull();
    offline.authorizeOfflineAccount('bob');
    expect(await offline.readLocalAssistantDraft('alice', 'create', '')).toBeNull();
    offline.authorizeOfflineAccount('alice');
    expect((await offline.readLocalAssistantDraft('alice', 'create', ''))?.request).toBe('A request before the session expires');
    await offline.clearOfflineSnapshots('alice');
    expect(await offline.readLocalAssistantDraft('alice', 'create', '')).toBeNull();
  });

  it('deletes available private data even if an older database lacks the replay-lock store', async () => {
    // A version-4 IndexedDB database can be partially migrated after an interrupted upgrade.
    // Missing optional stores must never make the entire explicit sign-out a no-op.
    database = offlineIndexedDbFixture({ missingStores: ['replay-locks'], upgrade: false });
    vi.stubGlobal('indexedDB', database.indexedDB);
    const offline = await import('../src/app/offline.ts');
    offline.authorizeOfflineAccount('alice');
    await offline.writeLocalAssistantDraft('alice', 'create', '', draft('Unsent user request', 101));
    await offline.accessOfflineQueue('alice', () => ({
      anchor: { at: 1_800_000_000_000, token: 'token', device: 'device-1', planUid: 'plan-1' },
      base: { seq: 1, hash: 'h' }, entries: [],
    }));
    await offline.clearOfflineSnapshots('alice');
    expect(database.stores.queue.size).toBe(0);
    expect(database.stores['assistant-drafts'].size).toBe(0);
    expect(await offline.readLocalAssistantDraft('alice', 'create', '')).toBeNull();
  });

  it('does not delete another account’s unsent request when the current account signs out', async () => {
    const offline = await import('../src/app/offline.ts');
    offline.authorizeOfflineAccount('alice');
    await offline.writeLocalAssistantDraft('alice', 'create', '', draft('Alice request', 1));
    database.stores['assistant-drafts'].set('bob:create:', draft('Bob request', 2));
    database.stores.queue.set('bob', { pending: true });
    await offline.clearOfflineSnapshots('alice');
    expect(database.stores['assistant-drafts'].has('alice:create:')).toBe(false);
    expect(database.stores['assistant-drafts'].get('bob:create:')).toEqual(draft('Bob request', 2));
    expect(database.stores.queue.get('bob')).toEqual({ pending: true });
  });

  it('keeps the latest request when an earlier asynchronous write arrives later', async () => {
    const offline = await import('../src/app/offline.ts');
    offline.authorizeOfflineAccount('alice');
    await offline.writeLocalAssistantDraft('alice', 'update', 'plan-1', draft('Latest text', 200));
    await offline.writeLocalAssistantDraft('alice', 'update', 'plan-1', draft('Stale text', 150));
    expect((await offline.readLocalAssistantDraft('alice', 'update', 'plan-1'))?.request).toBe('Latest text');
    await expect(offline.writeLocalAssistantDraft('alice', 'update', 'plan-1', draft('Conflicting write', 200))).rejects.toThrow();
    expect((await offline.readLocalAssistantDraft('alice', 'update', 'plan-1'))?.request).toBe('Latest text');
  });

  it('retains a saved draft through a quota error and writes again after space is available', async () => {
    let full = false;
    database = offlineIndexedDbFixture({
      putError: (store) => store === 'assistant-drafts' && full ? new DOMException('Storage is full', 'QuotaExceededError') : undefined,
    });
    vi.stubGlobal('indexedDB', database.indexedDB);
    const offline = await import('../src/app/offline.ts');
    offline.authorizeOfflineAccount('alice');
    await offline.writeLocalAssistantDraft('alice', 'create', '', draft('Saved text', 100));
    full = true;
    await expect(offline.writeLocalAssistantDraft('alice', 'create', '', draft('New unsent text', 101)))
      .rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(await offline.readLocalAssistantDraft('alice', 'create', '')).toEqual(draft('Saved text', 100));
    full = false;
    await offline.writeLocalAssistantDraft('alice', 'create', '', draft('New unsent text', 101));
    expect(await offline.readLocalAssistantDraft('alice', 'create', '')).toEqual(draft('New unsent text', 101));
  });

  it('does not expose a delayed draft read after switching accounts', async () => {
    const offline = await import('../src/app/offline.ts');
    offline.authorizeOfflineAccount('alice');
    await offline.writeLocalAssistantDraft('alice', 'create', '', draft('Alice’s private text', 100));
    const loading = offline.readLocalAssistantDraft('alice', 'create', '');
    offline.authorizeOfflineAccount('bob');
    expect(await loading).toBeNull();
    await offline.writeLocalAssistantDraft('bob', 'create', '', draft('Bob’s text', 101));
    expect(await offline.readLocalAssistantDraft('bob', 'create', '')).toEqual(draft('Bob’s text', 101));
  });
});
