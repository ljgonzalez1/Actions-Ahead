// @vitest-environment jsdom
import { SETUP_STEPS } from '@plan/config';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMatchMedia, loadLanguage } from './flows/dom.ts';

/**
 * The account of the signed-in person (REQ_SETTINGS_*, REQ_LANGUAGES_*, REQ_PROFILE, REQ_API_TOKENS,
 * REQ_AVATAR_SETTINGS, REQ_ADMIN_PROFILE): preferences that change at once and go back when the
 * server does not confirm them, the language remembered in the account, the profile, the tokens of
 * apps and the picture; the addresses of shared links (REQ_SHARE); and the state of notifications
 * as the browser allows them (REQ_PUSH_*).
 */

const FIRST_STEP = SETUP_STEPS[0];
type Answer = { status: number; body: unknown };
let answers = new Map<string, Answer>();
const requests: Array<{ method: string; path: string; body: unknown }> = [];
const fakeApi = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
  const method = (init.method ?? 'GET').toUpperCase();
  requests.push({ method, path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
  const a = answers.get(`${method} ${url.pathname}`) ?? { status: 404, body: { error: { code: 'not-found', message: 'no' } } };
  return new Response(a.status === 204 ? null : JSON.stringify(a.body), { status: a.status, headers: { 'Content-Type': 'application/json' } });
});

const sessionUser = (over: Record<string, unknown> = {}) => ({
  id: 7,
  uid: 'A'.repeat(64),
  username: 'ana',
  role: 'user',
  locale: 'en_US',
  profile: { firstName: 'Ana', lastName: '', email: 'ana@example.com', phone: '', organization: '' },
  profileIncomplete: false,
  apiAccess: true,
  prefs: { theme: 'dark', setup: 'done' },
  avatar: { rev: 2, url: '/x' },
  ...over,
});

let store: typeof import('../src/app/store.ts');
let account: typeof import('../src/app/account.ts');
let i18n: Awaited<ReturnType<typeof loadLanguage>>;

beforeAll(async () => {
  installMatchMedia();
  i18n = await loadLanguage('en_US');
  vi.stubGlobal('fetch', fakeApi);
  store = await import('../src/app/store.ts');
  account = await import('../src/app/account.ts');
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  answers = new Map();
  requests.length = 0;
  store.update({ session: sessionUser() as never, snack: null, dialog: null });
});

const answer = (key: string, body: unknown, status = 200) => answers.set(key, { status, body });

describe('preferences of the account', () => {
  it('change at once and stay when the server confirms them', async () => {
    answer('PUT /api/me/prefs', { user: sessionUser({ prefs: { theme: 'light' } }) });
    account.setPrefs({ theme: 'light' });
    expect(store.getState().prefs.theme).toBe('light');
    await vi.waitFor(() => expect(requests.some((r) => r.path === '/api/me/prefs')).toBe(true));
    await vi.waitFor(() => expect((store.getState().session?.prefs as { theme?: string } | undefined)?.theme).toBe('light'));
    expect(store.getState().prefs.theme).toBe('light');
  });

  it('go back to how they were when the server does not confirm them', async () => {
    answer('PUT /api/me/prefs', { error: { code: 'forbidden', message: 'no' } }, 403);
    const before = store.getState().prefs.theme;
    const next = before === 'dark' ? 'light' : 'dark';
    account.setPrefs({ theme: next });
    expect(store.getState().prefs.theme).toBe(next);
    await vi.waitFor(() => expect(store.getState().prefs.theme).toBe(before));
  });

  it('without a session they change only on this device', () => {
    store.update({ session: null });
    account.setPrefs({ hourCycle: 'h23' } as never);
    expect(requests).toHaveLength(0);
  });

  it('a folder of the settings opens and closes', async () => {
    answer('PUT /api/me/prefs', { user: sessionUser() });
    const was = !!store.getState().prefs.folders['appearance' as never];
    account.toggleFolder('appearance' as never);
    expect(!!store.getState().prefs.folders['appearance' as never]).toBe(!was);
  });

  it('the preferences kept in the account replace the copy of this device', () => {
    account.adoptAccountPrefs(sessionUser({ prefs: { theme: 'light', setup: null } }) as never);
    expect(store.getState().prefs.theme).toBe('light');
    expect(store.getState().prefs.setup).toBeNull();
  });
});

describe('language, profile, tokens and picture', () => {
  it('the language is remembered in the account; the first steps follow what the server says', async () => {
    answer('PUT /api/me/locale', { user: sessionUser({ locale: 'en_US', prefs: { setup: FIRST_STEP } }) });
    await account.chooseLocale('en_US');
    expect(requests.find((r) => r.path === '/api/me/locale')?.body).toEqual({ locale: 'en_US' });
    expect(store.getState().prefs.setup).toBe(FIRST_STEP);
  });

  it('a refused language change is told, and the session stays', async () => {
    answer('PUT /api/me/locale', { error: { code: 'invalid-body', message: 'bad' } }, 400);
    await account.chooseLocale('en_US');
    expect(store.getState().session?.username).toBe('ana');
  });

  it('the profile is saved and told; a refusal says false', async () => {
    answer('PUT /api/me/profile', { user: sessionUser({ profile: { firstName: 'Ana María' } }) });
    expect(await account.saveProfile({ firstName: 'Ana María' })).toBe(true);
    expect(store.getState().snack?.message).toBe(i18n.t().profile.saved);
    answer('PUT /api/me/profile', { error: { code: 'invalid-body', message: 'bad' } }, 400);
    expect(await account.saveProfile({ firstName: '' })).toBe(false);
  });

  it('tokens of apps are listed, created and revoked', async () => {
    answer('GET /api/me/tokens', { tokens: [{ id: 1, name: 'cli' }] });
    expect(await account.listTokens()).toEqual([{ id: 1, name: 'cli' }]);
    answer('POST /api/me/tokens', { token: 'ap_x', info: { id: 2, name: 'new' } });
    expect(await account.createToken('new', 30)).toMatchObject({ token: 'ap_x' });
    answer('POST /api/me/tokens', { error: { code: 'api-access', message: 'no' } }, 403);
    expect(await account.createToken('denied', 30)).toBeNull();
    answer('DELETE /api/me/tokens/2', null, 204);
    expect(await account.revokeToken(2)).toBe(true);
    expect(store.getState().snack?.message).toBe(i18n.t().apps.revoked);
    answer('DELETE /api/me/tokens/3', { error: { code: 'not-found', message: 'no' } }, 404);
    expect(await account.revokeToken(3)).toBe(false);
  });

  it('the picture is removed on top of the revision on the screen; a refusal comes back as a text', async () => {
    answer('DELETE /api/me/avatar', { user: sessionUser({ avatar: null }) });
    expect(await account.removeAvatar()).toBeNull();
    expect(store.getState().session?.avatar).toBeNull();
    answer('DELETE /api/me/avatar', { error: { code: 'avatar-conflict', message: 'changed' } }, 409);
    expect(typeof (await account.removeAvatar())).toBe('string');
  });

  it('the administrator saves its own profile', async () => {
    answer('PUT /api/admin/profile', { user: sessionUser({ role: 'admin' }) });
    expect(await account.saveAdminProfile({ firstName: 'Boss' } as never)).toBeNull();
    answer('PUT /api/admin/profile', { error: { code: 'invalid-body', message: 'bad' } }, 400);
    expect(typeof (await account.saveAdminProfile({} as never))).toBe('string');
  });
});

describe('addresses of shared links (REQ_SHARE)', () => {
  it('knows its route under any base path and builds the link with the configured address', async () => {
    const share = await import('../src/app/share.ts');
    const token = 'abcdefghijklmnop';
    expect(share.isShareRoute(`/shr/${token}`, '/')).toBe(true);
    expect(share.isShareRoute('/plan', '/')).toBe(false);
    expect(share.shareTokenOf(`/shr/${token}`, '/')).toBe(token);
    expect(share.shareTokenOf('/shr/NOT-A-TOKEN', '/')).toBeNull();
    // The server builds the base of the links from PUBLIC_APP_URL («…/shr»)
    expect(share.shareLink(token, { baseUrl: 'https://plan.example.com/shr/' }, 'https://other.example.com', '/')).toBe(`https://plan.example.com/shr/${token}`);
    expect(share.shareLink(token, { baseUrl: null }, 'https://plan.example.com', '/')).toBe(`https://plan.example.com/shr/${token}`);
  });
});

describe('notifications as the browser allows them (REQ_PUSH_*)', () => {
  it('the status follows the support, the installation on iOS, the permission and the subscription', async () => {
    const push = await import('../src/app/push.ts');
    const base = { supported: true, ios: false, standalone: false, permission: 'default' as NotificationPermission | 'unknown', subscribed: false };
    const statuses = [
      push.readPushStatus({ ...base, supported: false }),
      push.readPushStatus({ ...base, ios: true }),
      push.readPushStatus({ ...base, permission: 'denied' }),
      push.readPushStatus({ ...base, permission: 'granted', subscribed: true }),
      push.readPushStatus(base),
    ];
    expect(new Set(statuses).size).toBe(statuses.length);
    expect(typeof push.currentPushStatus()).toBe('string');
  });

  it('the help names the place of the settings of each browser', async () => {
    const push = await import('../src/app/push.ts');
    const places = [
      push.pushHelpPlace('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1', 5),
      push.pushHelpPlace('Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36'),
      push.pushHelpPlace('Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0'),
      push.pushHelpPlace('Mozilla/5.0 (Macintosh; Intel Mac OS X 15_6) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15'),
    ];
    for (const p of places) expect(typeof p).toBe('string');
  });
});
