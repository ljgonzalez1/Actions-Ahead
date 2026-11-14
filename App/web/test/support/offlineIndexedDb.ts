/**
 * Transaction-aware, in-memory IndexedDB fixture for offline regression tests.
 *
 * Keep this in step with the stores opened by web/src/app/offline.ts. A fixture
 * missing one of those stores previously made explicit logout fail silently,
 * even though a real version-4 IndexedDB database has all four stores.
 *
 * This fixture implements the IDB operations used by offline.ts. It can inject a
 * put failure to exercise transaction rollback. Browser quota,
 * crashes and upgrades remain browser-level scenarios.
 */
export function offlineIndexedDbFixture(options: {
  missingStores?: Array<'snapshots' | 'queue' | 'assistant-drafts' | 'replay-locks'>;
  upgrade?: boolean;
  putError?: (store: string) => Error | undefined;
} = {}) {
  const stores = {
    snapshots: new Map<string, unknown>(),
    queue: new Map<string, unknown>(),
    'assistant-drafts': new Map<string, unknown>(),
    'replay-locks': new Map<string, unknown>(),
  };
  // Simulate a partially migrated version-4 database without optional stores.
  for (const name of options.missingStores ?? []) delete (stores as Record<string, Map<string, unknown>>)[name];
  const storeFor = (name: string): Map<string, unknown> => {
    const store = stores[name as keyof typeof stores];
    if (!store) throw new Error(`NotFoundError: object store ${name} is missing`);
    return store;
  };

  const db = {
    objectStoreNames: { contains: (name: string) => Object.hasOwn(stores, name) },
    createObjectStore: (name: string) => {
      if (!Object.hasOwn(stores, name)) (stores as Record<string, Map<string, unknown>>)[name] = new Map();
      return storeFor(name);
    },
    transaction: (names: string | string[], mode: 'readonly' | 'readwrite' = 'readonly') => {
      const selected = typeof names === 'string' ? [names] : names;
      for (const name of selected) storeFor(name);
      const before = mode === 'readwrite'
        ? selected.map((name) => [name, new Map(storeFor(name))] as const)
        : [];
      let pending = 0;
      let completed = false;
      let aborted = false;
      let completionScheduled = false;
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onabort: null as (() => void) | null,
        abort: () => {
          if (aborted || completed) return;
          aborted = true;
          for (const [name, old] of before) {
            const store = storeFor(name);
            store.clear();
            for (const [key, value] of old) store.set(key, value);
          }
          queueMicrotask(() => tx.onabort?.());
        },
        objectStore: (name: string) => {
          if (!selected.includes(name)) throw new Error(`NotFoundError: ${name} not in transaction`);
          const store = storeFor(name);
          const scheduleCompletion = () => {
            if (pending || completed || aborted || completionScheduled) return;
            completionScheduled = true;
            queueMicrotask(() => {
              completionScheduled = false;
              if (!pending && !completed && !aborted) {
                completed = true;
                tx.oncomplete?.();
              }
            });
          };
          const queueRequest = (operation: () => void) => {
            if (aborted || completed) throw new Error('TransactionInactiveError');
            pending++;
            queueMicrotask(() => {
              if (aborted) return;
              try { operation(); }
              catch (error) { tx.error = error instanceof Error ? error : new Error(String(error)); tx.abort(); }
              finally { pending--; scheduleCompletion(); }
            });
          };
          const writable = () => {
            if (mode !== 'readwrite') throw new Error('ReadOnlyError');
          };
          return {
            get: (key: string) => {
              const request = {
                result: undefined as unknown,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
              };
              queueRequest(() => { request.result = store.get(key); request.onsuccess?.(); });
              return request;
            },
            put: (value: unknown, key: string) => {
              writable();
              queueRequest(() => {
                const error = options.putError?.(name);
                if (error) throw error;
                store.set(key, value);
              });
            },
            delete: (key: string) => {
              writable();
              queueRequest(() => { store.delete(key); });
            },
            clear: () => {
              writable();
              queueRequest(() => { store.clear(); });
            },
            openCursor: () => {
              const keys = [...store.keys()];
              let index = 0;
              const request = {
                result: null as { key: string; delete: () => void; continue: () => void } | null,
                onsuccess: null as (() => void) | null,
              };
              if (aborted || completed) throw new Error('TransactionInactiveError');
              pending++;
              const advance = () => queueMicrotask(() => {
                if (aborted) return;
                const key = keys[index++];
                request.result = key === undefined ? null : {
                  key,
                  delete: () => { writable(); store.delete(key); },
                  continue: () => advance(),
                };
                try { request.onsuccess?.(); }
                catch (error) { tx.error = error instanceof Error ? error : new Error(String(error)); tx.abort(); }
                if (key === undefined) { pending--; scheduleCompletion(); }
              });
              advance();
              return request;
            },
          };
        },
      };
      return tx;
    },
  };
  const indexedDB = {
    open: () => {
      const request = {
        result: db,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        error: null,
      };
      queueMicrotask(() => { if (options.upgrade !== false) request.onupgradeneeded?.(); request.onsuccess?.(); });
      return request;
    },
  };
  return { stores, indexedDB };
}
