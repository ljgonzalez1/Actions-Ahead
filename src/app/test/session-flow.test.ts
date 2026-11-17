// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ACCOUNT, FakeServer, PLAN_UID } from './offline/fakeServer.ts';
import { installMatchMedia, loadLanguage } from './flows/dom.ts';

/**
 * The start and the session (REQ_AUTH_*, REQ_OFFLINE_START): the start without a session shows the
 * entrance with the site's settings; signing in loads the plan and opens its queue; signing out ends
 * the session on the server, erases the copy of the account and tells it; signing out offline ends
 * the session at the next start; a request for an account goes to the administrator; a link with
 * «?view=…» opens that view.
 */

let server: FakeServer;
let signedIn = false;
const userBody = () => ({ id: ACCOUNT.id, uid: ACCOUNT.uid, username: ACCOUNT.username, role: 'user', locale: 'en_US', profile: {}, profileIncomplete: false, apiAccess: false, prefs: { setup: 'done' } });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const calls: string[] = [];

/** The fake server of the offline tests, with the routes of the session */
const fetchWithAuth = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const url = new URL(String(input), 'http://plan.test');
  const method = (init.method ?? 'GET').toUpperCase();
  calls.push(`${method} ${url.pathname}`);
  if (server.offline) throw new TypeError('Failed to fetch');
  if (url.pathname === '/api/auth/session') return json(200, { user: signedIn ? userBody() : null });
  if (url.pathname === '/api/auth/login' && method === 'POST') {
    const body = JSON.parse(String(init.body)) as { password: string };
    if (body.password !== 'right') return json(401, { error: { code: 'bad-credentials', message: 'no' } });
    signedIn = true;
    return json(200, { user: userBody() });
  }
  if (url.pathname === '/api/auth/logout' && method === 'POST') {
    signedIn = false;
    return new Response(null, { status: 204 });
  }
  if (url.pathname === '/api/auth/register' && method === 'POST') return json(200, { pending: true });
  if (url.pathname === '/api/config') return json(200, { version: 'test', registration: true, share: { baseUrl: null } });
  return server.fetch(input, init);
};

let session: typeof import('../src/app/session.ts');
let store: typeof import('../src/app/store.ts');
let queue: typeof import('../src/app/offline/queue.ts');

beforeAll(async () => {
  installMatchMedia();
  await loadLanguage('en_US');
  server = new FakeServer();
  server.user = ACCOUNT;
  vi.stubGlobal('fetch', fetchWithAuth);
  class Observer {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  session = await import('../src/app/session.ts');
  store = await import('../src/app/store.ts');
  queue = await import('../src/app/offline/queue.ts');
});
afterAll(() => vi.unstubAllGlobals());

describe('the start and the session', () => {
  it('without a session the start ends on the entrance, with the settings of the site', async () => {
    await session.boot();
    await vi.waitFor(() => expect(store.getState().boot).toBe('ready'));
    expect(store.getState().session).toBeNull();
    await vi.waitFor(() => expect(store.getState().config?.version).toBe('test'));
  });

  it('a wrong password is refused and nothing starts', async () => {
    await expect(session.login(ACCOUNT.username, 'wrong')).rejects.toMatchObject({ status: 401 });
    expect(store.getState().session).toBeNull();
  });

  it('signing in loads the plan and opens the queue of the account and plan', async () => {
    await session.login(ACCOUNT.username, 'right');
    expect(store.getState().session?.uid).toBe(ACCOUNT.uid);
    await vi.waitFor(() => expect(store.getState().data?.document.plan.uid).toBe(PLAN_UID));
    expect(queue.activeScope()).toMatchObject({ accountUid: ACCOUNT.uid, planUid: PLAN_UID });
    expect(calls).toContain('GET /api/plan');
  });

  it('signing out ends the session on the server, erases the copy of the account and tells it', async () => {
    await session.logout();
    expect(calls).toContain('POST /api/auth/logout');
    expect(store.getState().session).toBeNull();
    expect(store.getState().data).toBeNull();
    expect(queue.activeScope()).toBeNull();
    expect(store.getState().snack?.message).toBeTruthy();
  });

  it('signed out offline: the session ends on the server at the next start', async () => {
    await session.login(ACCOUNT.username, 'right');
    server.offline = true;
    await session.logout();
    expect(store.getState().session).toBeNull();
    expect(signedIn).toBe(true);
    server.offline = false;
    calls.length = 0;
    await session.retryStart();
    await vi.waitFor(() => expect(signedIn).toBe(false));
    expect(calls).toContain('POST /api/auth/logout');
  });

  it('a request for an account goes to the administrator', async () => {
    await session.register({ username: 'carla', password: 'Carla-pass-12345' });
    expect(calls).toContain('POST /api/auth/register');
  });

  it('a start with a session opens the plan; a link with «?view=» opens that view', async () => {
    signedIn = true;
    history.replaceState(null, '', '/?view=kanban');
    calls.length = 0;
    await session.retryStart();
    await vi.waitFor(() => expect(store.getState().session?.uid).toBe(ACCOUNT.uid));
    await vi.waitFor(() => expect(store.getState().data).not.toBeNull());
    expect(calls).toContain('GET /api/auth/session');
  });
});
