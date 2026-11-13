import './offline/env.ts';
import { describe, expect, it } from 'vitest';
import { ACCOUNT, OTHER } from './offline/fakeServer.ts';

/**
 * REQ_OFFLINE_CONNECTION, REQ_LOAD_RENDER, REQ_OFFLINE_OPEN: how the start reads the network (a
 * missing network is never a revocation; only the API's own answers decide) and the race between
 * the local copy, a slow or late network answer and the watchdog — the bug seen on phones was the
 * «try again» screen replacing a valid copy.
 */

const { checkServer, orchestrateStart, problemOf } = await import('../src/app/offline/start.ts');
type StartEffects = Parameters<typeof orchestrateStart>[0];
type LocalStart = Awaited<ReturnType<StartEffects['readLocal']>>;
type ServerCheck = Awaited<ReturnType<StartEffects['checkServer']>>;

const json = (status: number, body: unknown, init: { redirected?: boolean } = {}) => {
  const r = new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (init.redirected) Object.defineProperty(r, 'redirected', { value: true });
  return r;
};
const html = (status = 200) => new Response('<html>Portal</html>', { status, headers: { 'Content-Type': 'text/html' } });
const me = { user: { id: 1, uid: ACCOUNT.uid, username: 'ana', role: 'user', locale: 'es_CL', prefs: {} } };

type Route = (url: string, init?: RequestInit) => Promise<Response>;
const fakeFetch =
  (routes: Record<string, Route | Response | 'throw' | 'hang'>) =>
  (url: string, init?: RequestInit): Promise<Response> => {
    const r = routes[url];
    if (r === undefined || r === 'throw') return Promise.reject(new TypeError('Failed to fetch'));
    if (r === 'hang')
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    return typeof r === 'function' ? r(url, init) : Promise.resolve(r.clone());
  };

describe('REQ_OFFLINE_CONNECTION · what the server answered', () => {
  const quick = { pingTimeoutMs: 40, sessionTimeoutMs: 60 };

  it('a valid session: ok (with the settings)', async () => {
    const r = await checkServer(fakeFetch({ '/api/ping': new Response(null, { status: 204 }), '/api/auth/session': json(200, me), '/api/config': json(200, { version: '8' }) }), quick);
    expect(r).toMatchObject({ kind: 'ok', user: { uid: ACCOUNT.uid }, config: { version: '8' } });
  });

  it('no session ({ user: null }, 200: nothing failed in the console): definitive', async () => {
    expect(await checkServer(fakeFetch({ '/api/ping': new Response(null, { status: 204 }), '/api/auth/session': json(200, { user: null }) }), quick)).toEqual({ kind: 'auth' });
  });

  it('the API itself asks to sign in (401 with its error body): definitive', async () => {
    expect(await checkServer(fakeFetch({ '/api/ping': new Response(null, { status: 204 }), '/api/auth/session': json(401, { error: { code: 'unauthorized', message: 'x' } }) }), quick)).toEqual({ kind: 'auth' });
  });

  it('the API refuses the account (403): definitive', async () => {
    expect(await checkServer(fakeFetch({ '/api/ping': new Response(null, { status: 204 }), '/api/auth/session': json(403, { error: { code: 'forbidden', message: 'x' } }) }), quick)).toEqual({ kind: 'denied' });
  });

  it('a 401 that is not the API (a proxy page) is NOT a revocation: captive', async () => {
    expect(await checkServer(fakeFetch({ '/api/ping': html(401), '/api/auth/session': html(401) }), quick)).toEqual({ kind: 'captive' });
  });

  it('a network portal answering 200 with its page, or redirecting: captive (the ping does not confirm access)', async () => {
    expect(await checkServer(fakeFetch({ '/api/ping': html(200), '/api/auth/session': html(200) }), quick)).toEqual({ kind: 'captive' });
    expect(await checkServer(fakeFetch({ '/api/ping': new Response(null, { status: 204 }), '/api/auth/session': json(200, {}, { redirected: true }) }), quick)).toEqual({ kind: 'captive' });
  });

  it('a gateway error (502/503/504): the server is unreachable', async () => {
    expect(await checkServer(fakeFetch({ '/api/ping': html(502), '/api/auth/session': html(503) }), quick)).toEqual({ kind: 'unreachable', cause: 'server' });
  });

  it('a slow server: bounded waits, then unreachable (timeout)', async () => {
    const t0 = Date.now();
    expect(await checkServer(fakeFetch({ '/api/ping': 'hang', '/api/auth/session': 'hang' }), quick)).toEqual({ kind: 'unreachable', cause: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('the API answers the ping but the session check fails: unreachable, never «signed out»', async () => {
    expect(await checkServer(fakeFetch({ '/api/ping': new Response(null, { status: 204 }), '/api/auth/me': 'throw' }), quick)).toEqual({ kind: 'unreachable', cause: 'server' });
  });

  it('no network at all: offline', async () => {
    expect(await checkServer(fakeFetch({}), quick)).toEqual({ kind: 'unreachable', cause: 'offline' });
  });
});

/* ───────────── The race ───────────── */

const copyOf = (account = ACCOUNT.uid): LocalStart => ({ kind: 'copy', record: { accountUid: account } as never, pointer: {} as never, pending: [] });
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

interface Screen {
  shown: string | null;
  problem: string | null;
  ready: number;
  offline: boolean;
  signedOut: string | null;
  cleared: number;
  online: boolean;
  log: string[];
}

function effects(opts: { local: Promise<LocalStart>; server: Promise<ServerCheck>; online?: 'ok' | 'network' | 'auth'; pending?: number }): { fx: StartEffects; screen: Screen; fireWatchdog: () => void } {
  const screen: Screen = { shown: null, problem: null, ready: 0, offline: false, signedOut: null, cleared: 0, online: false, log: [] };
  let watchdog: (() => void) | null = null;
  const fx: StartEffects = {
    readLocal: () => opts.local,
    checkServer: () => opts.server,
    restoreLocal: async (l) => {
      screen.shown = l.record.accountUid;
      screen.problem = null;
      screen.log.push('local');
    },
    startOnline: async (c) => {
      screen.log.push(`online:${c.user.uid.slice(0, 1)}`);
      if ((opts.online ?? 'ok') === 'ok') {
        screen.shown = null;
        screen.online = true;
      }
      return opts.online ?? 'ok';
    },
    clearView: () => {
      screen.shown = null;
      screen.cleared++;
      screen.log.push('clear');
    },
    signedOut: (kind) => {
      screen.signedOut = kind;
    },
    showProblem: (p) => {
      screen.problem = p;
      screen.log.push(`problem:${p}`);
    },
    markOffline: () => {
      screen.offline = true;
    },
    ready: () => {
      screen.ready++;
    },
    shownAccount: () => screen.shown,
    pending: () => opts.pending ?? 0,
    watchdogMs: 1000,
    setTimer: (fn) => {
      watchdog = fn;
      return () => {
        watchdog = null;
      };
    },
  };
  return { fx, screen, fireWatchdog: () => watchdog?.() };
}

const ok = (uid = ACCOUNT.uid): ServerCheck => ({ kind: 'ok', user: { ...me.user, uid } as never, config: null });

describe('REQ_LOAD_RENDER · the race of the start', () => {
  it('cold start in airplane mode with a valid copy: the copy shows and stays; never the retry screen', async () => {
    const server = deferred<ServerCheck>();
    const { fx, screen } = effects({ local: Promise.resolve(copyOf()), server: server.promise });
    const run = orchestrateStart(fx);
    await new Promise((r) => setTimeout(r, 0));
    // Usable view before the network answered: the splash may leave now
    expect(screen.shown).toBe(ACCOUNT.uid);
    expect(screen.ready).toBe(1);
    server.resolve({ kind: 'unreachable', cause: 'offline' });
    expect(await run).toBe('local');
    expect(screen).toMatchObject({ shown: ACCOUNT.uid, offline: true, problem: null, ready: 1 });
  });

  it('a late network failure or a watchdog never replaces a copy already on the screen', async () => {
    const server = deferred<ServerCheck>();
    const { fx, screen, fireWatchdog } = effects({ local: Promise.resolve(copyOf()), server: server.promise });
    const run = orchestrateStart(fx);
    await new Promise((r) => setTimeout(r, 0));
    fireWatchdog();
    expect(screen.problem).toBeNull();
    server.resolve({ kind: 'unreachable', cause: 'timeout' });
    await run;
    expect(screen.shown).toBe(ACCOUNT.uid);
    expect(screen.log).not.toContain('problem:slow');
  });

  it('nothing answers: the watchdog shows an actionable error; a copy read later still replaces it', async () => {
    const local = deferred<LocalStart>();
    const server = deferred<ServerCheck>();
    const { fx, screen, fireWatchdog } = effects({ local: local.promise, server: server.promise });
    const run = orchestrateStart(fx);
    fireWatchdog();
    expect(screen.problem).toBe('slow');
    expect(screen.ready).toBe(1);
    local.resolve(copyOf());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.shown).toBe(ACCOUNT.uid);
    expect(screen.problem).toBeNull();
    server.resolve({ kind: 'unreachable', cause: 'timeout' });
    expect(await run).toBe('local');
  });

  it('online with the same account: the copy shows first, the server plan replaces it when loaded', async () => {
    const server = deferred<ServerCheck>();
    const { fx, screen } = effects({ local: Promise.resolve(copyOf()), server: server.promise });
    const run = orchestrateStart(fx);
    await new Promise((r) => setTimeout(r, 0));
    server.resolve(ok());
    expect(await run).toBe('online');
    expect(screen.log).toEqual(['local', 'online:A']);
    expect(screen.cleared).toBe(0);
  });

  it('the server answers first: the late copy is not restored over the connected start', async () => {
    const local = deferred<LocalStart>();
    const { fx, screen } = effects({ local: local.promise, server: Promise.resolve(ok()) });
    expect(await orchestrateStart(fx)).toBe('online');
    local.resolve(copyOf());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.log).toEqual(['online:A']);
  });

  it('a session of ANOTHER account: the copy of the first is hidden before anything of the second shows', async () => {
    const server = deferred<ServerCheck>();
    const { fx, screen } = effects({ local: Promise.resolve(copyOf(ACCOUNT.uid)), server: server.promise });
    const run = orchestrateStart(fx);
    await new Promise((r) => setTimeout(r, 0));
    server.resolve(ok(OTHER.uid));
    await run;
    expect(screen.log).toEqual(['local', 'clear', 'online:B']);
  });

  it('the API asks to sign in: the copy is hidden (its pending changes stay private)', async () => {
    const server = deferred<ServerCheck>();
    const { fx, screen } = effects({ local: Promise.resolve(copyOf()), server: server.promise, pending: 3 });
    const run = orchestrateStart(fx);
    await new Promise((r) => setTimeout(r, 0));
    server.resolve({ kind: 'auth' });
    expect(await run).toBe('signed-out');
    expect(screen).toMatchObject({ shown: null, signedOut: 'auth', cleared: 1 });
  });

  it('a session that is valid but the plan cannot be downloaded: the copy stays (offline)', async () => {
    const { fx, screen } = effects({ local: Promise.resolve(copyOf()), server: Promise.resolve(ok()), online: 'network' });
    expect(await orchestrateStart(fx)).toBe('local');
    expect(screen.offline).toBe(true);
    expect(screen.shown).toBe(ACCOUNT.uid);
  });

  it('a first visit without a copy and no network: the cause and «try again»', async () => {
    const { fx, screen } = effects({ local: Promise.resolve({ kind: 'none' }), server: Promise.resolve({ kind: 'unreachable', cause: 'offline' }) });
    expect(await orchestrateStart(fx)).toBe('problem');
    expect(screen.problem).toBe('first-visit');
  });

  it('the causes are told apart: evicted, unreadable, newer version, portal, denied', () => {
    const down: ServerCheck = { kind: 'unreachable', cause: 'offline' };
    expect(problemOf({ kind: 'evicted' }, down)).toBe('evicted');
    expect(problemOf({ kind: 'corrupt' }, down)).toBe('corrupt');
    expect(problemOf({ kind: 'incompatible' }, down)).toBe('incompatible');
    expect(problemOf({ kind: 'none' }, { kind: 'captive' })).toBe('captive');
    expect(problemOf({ kind: 'none' }, { kind: 'denied' })).toBe('denied');
    expect(problemOf({ kind: 'unavailable' }, down)).toBe('unreachable');
  });
});
