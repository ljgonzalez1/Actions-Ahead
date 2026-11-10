import { FORMAT_VERSION } from '@plan/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineQueue } from '../src/app/offline.ts';

const fake = vi.hoisted(() => ({
  state: {} as Record<string, any>,
  unauthorized: undefined as (() => void) | undefined,
  meFails: false,
  offered: [] as string[],
  stopped: 0,
  cookie: null as string | null,
  loginCalls: [] as string[],
  logoutCalls: 0,
  deferLogout: false,
  releaseLogout: null as (() => void) | null,
}));

const account = (uid: string) => ({ uid, username: uid, role: 'user' as const, locale: 'en_GB' as const });

vi.mock('../src/app/api.ts', () => {
  class ApiError extends Error {
    constructor(public status: number) { super('Unauthorized'); }
  }
  return {
    ApiError,
    setAckTimes: () => undefined,
    setUnauthorizedHandler: (handler: () => void) => { fake.unauthorized = handler; },
    api: {
      config: async () => ({}),
      me: async () => { if (fake.meFails) throw new ApiError(401); return { user: account('alice') }; },
      plan: async () => ({ seq: 2, seqHash: 'current', document: { plan: { uid: 'plan-1' } } }),
      login: async (username: string) => {
        fake.loginCalls.push(username);
        fake.cookie = username; // Simulate the Set-Cookie response.
        return { user: account(username) };
      },
      logout: async () => {
        fake.logoutCalls++;
        if (fake.deferLogout) await new Promise<void>((resolve) => { fake.releaseLogout = resolve; });
        fake.cookie = null; // Simulate the late Clear-Cookie response.
      },
    },
  };
});
vi.mock('../src/app/offlineProgress.ts', () => ({
  loadPendingProgress: async () => undefined,
  replayPendingProgress: () => { fake.offered.push(fake.state.session?.uid ?? 'none'); },
}));
vi.mock('../src/app/store.ts', () => {
  const initialState = () => ({
    boot: 'starting', session: null, config: null, conn: 'checking',
    prefs: { theme: 'system' }, device: {}, meta: null, offlineCount: 0, offlineReview: false,
  });
  return {
    initialState,
    getState: () => fake.state,
    update: (patch: Record<string, any> | ((state: Record<string, any>) => Record<string, any>)) => {
      Object.assign(fake.state, typeof patch === 'function' ? patch(fake.state) : patch);
    },
  };
});
vi.mock('../src/app/plan.ts', () => ({
  applySnapshot: () => true, rememberPlan: () => undefined, planOf: () => null,
}));
vi.mock('../src/app/connection.ts', () => ({ startConnectionMonitor: () => undefined }));
vi.mock('../src/app/leave.ts', () => ({ installLeaveGuard: () => undefined }));
vi.mock('../src/app/http.ts', () => ({ setOpTimes: () => undefined }));
vi.mock('../src/app/ops.ts', () => ({ setAppliedHandler: () => undefined }));
vi.mock('../src/app/setup.ts', () => ({ continueSetup: () => undefined }));
vi.mock('../src/app/account.ts', () => ({ adoptAccountPrefs: () => undefined }));
vi.mock('../src/app/admin.ts', () => ({ loadAdmin: async () => undefined }));
vi.mock('../src/app/files.ts', () => ({ warnStorage: () => undefined }));
vi.mock('../src/app/prefs.ts', () => ({
  applyTextSize: () => undefined, applyTheme: () => undefined,
  loadDevice: () => ({}), watchSystemTheme: () => undefined, watchTextSize: () => undefined,
}));
vi.mock('../src/app/push.ts', () => ({ refreshPushState: async () => undefined, startLocalReminders: () => undefined }));
vi.mock('../src/app/pwa.ts', () => ({ checkSiteVersion: async () => undefined, initPwa: () => undefined, purgeUserCaches: async () => undefined }));
vi.mock('../src/app/sync.ts', () => ({
  checkNow: async () => undefined, reloadSnapshot: async () => undefined,
  startSync: () => undefined, stopSync: () => { fake.stopped++; },
}));
vi.mock('../src/app/ui.ts', () => ({ openDialog: () => undefined, showOnDiagram: () => undefined, showSnack: () => undefined }));
vi.mock('../src/i18n/index.ts', () => ({
  setLocale: async () => undefined,
  t: () => ({ session: { expired: 'Expired', loggedOut: 'Signed out' } }),
}));

/** Minimal asynchronous IndexedDB implementation for the two production object stores. */
function database() {
  const stores = {
    snapshots: new Map<string, unknown>(),
    queue: new Map<string, unknown>(),
  };
  const db = {
    objectStoreNames: { contains: (name: string) => Object.hasOwn(stores, name) },
    createObjectStore: () => undefined,
    transaction: (_names: string | string[]) => {
      const tx = {
        error: null,
        oncomplete: null as (() => void) | null,
        onabort: null as (() => void) | null,
        objectStore: (name: string) => {
          const store = stores[name as keyof typeof stores];
          const finish = () => queueMicrotask(() => tx.oncomplete?.());
          return {
            get: (key: string) => {
              const request = {
                result: undefined as unknown,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
              };
              queueMicrotask(() => {
                request.result = store.get(key);
                request.onsuccess?.();
                finish();
              });
              return request;
            },
            put: (value: unknown, key: string) => { store.set(key, value); },
            delete: (key: string) => { store.delete(key); },
            clear: () => { store.clear(); finish(); },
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
      queueMicrotask(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
      return request;
    },
  };
  return { stores, indexedDB };
}

const queued: OfflineQueue = {
  anchor: { at: 1_800_000_000_000, token: 'token', device: 'device-1', planUid: 'plan-1' },
  base: { seq: 1, hash: 'before' },
  entries: [{ id: 'unsent-1', request: { intent: { type: 'check', nodeId: 'step-1' }, version: 0 }, projection: {} }],
};

let memory: ReturnType<typeof database>;
let local: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  fake.state = { boot: 'starting', session: null, config: null, conn: 'checking', prefs: { theme: 'system' }, meta: null };
  fake.unauthorized = undefined;
  fake.meFails = false;
  fake.offered = [];
  fake.stopped = 0;
  fake.cookie = null;
  fake.loginCalls = [];
  fake.logoutCalls = 0;
  fake.deferLogout = false;
  fake.releaseLogout = null;
  memory = database();
  local = new Map();
  vi.stubGlobal('indexedDB', memory.indexedDB);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => { local.set(key, value); },
  });
  vi.stubGlobal('window', { setTimeout: () => 1, addEventListener: () => undefined });
  vi.stubGlobal('document', { addEventListener: () => undefined });
  vi.stubGlobal('location', { search: '' });
});
afterEach(() => vi.unstubAllGlobals());

async function prepareQueue() {
  const offline = await import('../src/app/offline.ts');
  offline.authorizeOfflineAccount('alice');
  await offline.accessOfflineQueue('alice', () => queued);
  memory.stores.snapshots.set('alice', {
    user: account('alice'),
    plan: { document: { format: FORMAT_VERSION } },
    device: {}, prefs: {}, savedAt: 123,
  });
  return offline;
}

describe('logout and login response ordering', () => {
  it('does not send a new login until a delayed logout response has cleared the old cookie', async () => {
    const session = await import('../src/app/session.ts');
    await session.login('alice', 'password');
    expect(fake.cookie).toBe('alice');
    fake.deferLogout = true;

    const signingOut = session.logout();
    expect(fake.state.session).toBeNull(); // The sign-in screen may already be visible.
    expect(fake.logoutCalls).toBe(1);
    expect(fake.releaseLogout).toBeTypeOf('function');

    const signingIn = session.login('bob', 'password');
    await Promise.resolve();
    expect(fake.loginCalls).toEqual(['alice']); // Never send Set-Cookie before Clear-Cookie.
    expect(fake.cookie).toBe('alice');

    fake.releaseLogout?.();
    await Promise.all([signingOut, signingIn]);
    expect(fake.loginCalls).toEqual(['alice', 'bob']);
    expect(fake.cookie).toBe('bob');
    expect(fake.state.session?.uid).toBe('bob');
  });

  it('coalesces concurrent logout calls and permits subsequent login', async () => {
    const session = await import('../src/app/session.ts');
    await session.login('alice', 'password');
    fake.deferLogout = true;
    const first = session.logout();
    const second = session.logout();
    expect(first).toBe(second);
    expect(fake.logoutCalls).toBe(1);
    fake.releaseLogout?.();
    await Promise.all([first, second]);
    await session.login('bob', 'password');
    expect(fake.cookie).toBe('bob');
  });
});

describe('session expiry and offline work', () => {
  it('keeps queued progress after a 401, then makes it available only to the same account', async () => {
    const offline = await prepareQueue();
    const session = await import('../src/app/session.ts');
    await session.boot();
    expect(fake.state.session.uid).toBe('alice');
    expect(fake.unauthorized).toBeTypeOf('function');

    fake.unauthorized?.();
    expect(fake.state.session).toBeNull();
    expect(await offline.accessOfflineQueue('alice')).toBeNull(); // No authentication, no readable queue.
    await session.login('bob', 'password'); // Await expiry cleanup before writing new account data.
    expect(memory.stores.snapshots.size).toBe(0);
    expect(memory.stores.queue.get('alice')).toEqual(queued);
    expect(await offline.accessOfflineQueue('alice')).toBeNull();
    expect(fake.offered.at(-1)).toBe('bob');

    // An explicit logout of Bob must not erase Alice's unrelated unsent work.
    await session.logout();
    expect(memory.stores.queue.get('alice')).toEqual(queued);
    await session.login('alice', 'password');
    expect(await offline.accessOfflineQueue('alice')).toEqual(queued);
    expect(fake.offered.at(-1)).toBe('alice');
    expect(fake.state.session.uid).toBe('alice');
  });

  it('keeps the queue after a 401 during boot, but explicit logout deletes it', async () => {
    const offline = await prepareQueue();
    fake.meFails = true;
    const session = await import('../src/app/session.ts');
    await session.boot();
    expect(fake.state.session).toBeNull();
    expect(await offline.accessOfflineQueue('alice')).toBeNull();
    expect(memory.stores.queue.get('alice')).toEqual(queued);

    await session.login('alice', 'password');
    expect(await offline.accessOfflineQueue('alice')).toEqual(queued);
    await session.logout();
    expect(memory.stores.queue.size).toBe(0);
    expect(memory.stores.snapshots.size).toBe(0);
    expect(await offline.accessOfflineQueue('alice')).toBeNull();
  });
});
