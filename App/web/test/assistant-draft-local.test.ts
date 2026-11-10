import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalAssistantDraft } from '../src/app/offline.ts';

/** AP2_DOC_BORRADORES: local drafts do not share the lifecycle of readable plan snapshots. */
function makeDatabase() {
  const stores = {
    snapshots: new Map<string, unknown>(),
    queue: new Map<string, unknown>(),
    'assistant-drafts': new Map<string, unknown>(),
  };
  const db = {
    objectStoreNames: { contains: (name: string) => Object.hasOwn(stores, name) },
    createObjectStore: () => undefined,
    transaction: () => {
      let aborted = false;
      const transaction = {
        error: null,
        oncomplete: null as (() => void) | null,
        onabort: null as (() => void) | null,
        abort: () => { aborted = true; queueMicrotask(() => transaction.onabort?.()); },
        objectStore: (name: string) => {
          const store = stores[name as keyof typeof stores];
          const finish = () => { if (!aborted) queueMicrotask(() => { if (!aborted) transaction.oncomplete?.(); }); };
          return {
            get: (key: string) => {
              const request = { result: undefined as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
              queueMicrotask(() => { request.result = store.get(key); request.onsuccess?.(); finish(); });
              return request;
            },
            put: (value: unknown, key: string) => { store.set(key, value); finish(); },
            delete: (key: string) => { store.delete(key); finish(); },
            clear: () => { store.clear(); finish(); },
            openCursor: () => {
              const keys = [...store.keys()];
              let index = 0;
              const request = { result: null as { key: string; delete: () => void; continue: () => void } | null, onsuccess: null as (() => void) | null };
              const advance = () => queueMicrotask(() => {
                if (aborted) return;
                const key = keys[index++];
                request.result = key === undefined ? null : { key, delete: () => { store.delete(key); }, continue: advance };
                request.onsuccess?.();
                if (key === undefined) finish();
              });
              advance();
              return request;
            },
          };
        },
      };
      return transaction;
    },
  };
  return {
    stores,
    indexedDB: {
      open: () => {
        const request = { result: db, onupgradeneeded: null as (() => void) | null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null, error: null };
        queueMicrotask(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
        return request;
      },
    },
  };
}

let database: ReturnType<typeof makeDatabase>;
let storage: Map<string, string>;
const draft = (request: string, savedAt: number): LocalAssistantDraft => ({ request, structure: '', serverVersion: 0, savedAt, dirty: true });

beforeEach(() => {
  vi.resetModules();
  database = makeDatabase();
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

  it('keeps the latest request when an earlier asynchronous write arrives later', async () => {
    const offline = await import('../src/app/offline.ts');
    offline.authorizeOfflineAccount('alice');
    await offline.writeLocalAssistantDraft('alice', 'update', 'plan-1', draft('Latest text', 200));
    await offline.writeLocalAssistantDraft('alice', 'update', 'plan-1', draft('Stale text', 150));
    expect((await offline.readLocalAssistantDraft('alice', 'update', 'plan-1'))?.request).toBe('Latest text');
    await expect(offline.writeLocalAssistantDraft('alice', 'update', 'plan-1', draft('Conflicting write', 200))).rejects.toThrow();
    expect((await offline.readLocalAssistantDraft('alice', 'update', 'plan-1'))?.request).toBe('Latest text');
  });
});
