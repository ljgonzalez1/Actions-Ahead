// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * REQ_API_CONTRACT on the side of the app: every call of the API modules (the plan, the session, the
 * account, notes, shared links, tabs, files, notifications, administration, mail, storage, network,
 * drafts) goes to its route with its method and its body, and a change carries its identifier
 * (X-Op-Id) and its confirmation time. Checked against a recording server (no network).
 */

interface Seen {
  method: string;
  path: string;
  search: string;
  headers: Record<string, string>;
  body: unknown;
}

let seen: Seen[] = [];
const last = (): Seen => {
  const s = seen.at(-1);
  if (!s) throw new Error('no request');
  return s;
};

/** Answers every request with a JSON that fits the most common shapes (a file for downloads) */
const recorder = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
  const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
  let body: unknown = init.body;
  if (typeof init.body === 'string') {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = init.body;
    }
  }
  seen.push({ method: (init.method ?? 'GET').toUpperCase(), path: url.pathname, search: url.search, headers, body });
  if ((init.method ?? 'GET') !== 'DELETE' && /yaml|docx|\/attachments\/[^/]+$/.test(url.pathname)) return new Response(new Blob(['file']), { status: 200, headers: { 'Content-Disposition': 'attachment; filename="named.bin"' } });
  if (init.method === 'DELETE' && /tokens|users|shares\/\d+$/.test(url.pathname)) return new Response(null, { status: 204 });
  return new Response(JSON.stringify({ ok: true, user: { id: 1 }, users: [], rows: [], entries: [], tokens: [], shares: [], notes: [], records: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
});

let api: typeof import('../src/app/api.ts').api;
let servicesApi: typeof import('../src/app/servicesApi.ts').servicesApi;
let flowsApi: typeof import('../src/app/flowsApi.ts').flowsApi;

beforeAll(async () => {
  vi.stubGlobal('fetch', recorder);
  api = (await import('../src/app/api.ts')).api;
  servicesApi = (await import('../src/app/servicesApi.ts')).servicesApi;
  flowsApi = (await import('../src/app/flowsApi.ts')).flowsApi;
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  seen = [];
});

type Call = [label: string, run: () => Promise<unknown>, method: string, path: string, body?: unknown];

const UID = 'u'.repeat(64);

describe('the plan, the session and the account', () => {
  const calls: Call[] = [
    ['login', () => api.login('ana', 'secret'), 'POST', '/api/auth/login', { username: 'ana', password: 'secret' }],
    ['logout', () => api.logout(), 'POST', '/api/auth/logout'],
    ['register', () => api.register({ username: 'bea' }), 'POST', '/api/auth/register', { username: 'bea' }],
    ['me', () => api.me(), 'GET', '/api/auth/me'],
    ['setLocale', () => api.setLocale('es_CL'), 'PUT', '/api/me/locale', { locale: 'es_CL' }],
    ['setPrefs', () => api.setPrefs({} as never), 'PUT', '/api/me/prefs'],
    ['setProfile', () => api.setProfile({ firstName: 'Ana' }), 'PUT', '/api/me/profile', { firstName: 'Ana' }],
    ['changePassword', () => api.changePassword('a', 'b'), 'POST', '/api/me/password', { current: 'a', next: 'b' }],
    ['tokens', () => api.tokens(), 'GET', '/api/me/tokens'],
    ['createToken', () => api.createToken('cli', 30), 'POST', '/api/me/tokens', { name: 'cli', days: 30 }],
    ['revokeToken', () => api.revokeToken(4), 'DELETE', '/api/me/tokens/4'],
    ['activity', () => api.activity(), 'GET', '/api/me/activity'],
    ['plan', () => api.plan(), 'GET', '/api/plan'],
    ['edit', () => api.edit({ rev: 3, ops: [] }), 'POST', '/api/plan/edit', { rev: 3, ops: [] }],
    ['intent', () => api.intent({ version: 1, intent: { type: 'check', nodeId: UID } } as never), 'POST', '/api/state/intent'],
    ['lineState', () => api.lineState(UID, true), 'PUT', `/api/lines/${UID}/state`, { collapsed: true }],
    ['lineTabs', () => api.lineTabs(UID, ['t']), 'PUT', `/api/lines/${UID}/tabs`, { tabs: ['t'] }],
    ['createTab', () => api.createTab('Home', 'home', null), 'POST', '/api/tabs', { name: 'Home', icon: 'home', color: null }],
    ['updateTab', () => api.updateTab(UID, { name: 'Work' }), 'PATCH', `/api/tabs/${UID}`, { name: 'Work' }],
    ['deleteTab', () => api.deleteTab(UID), 'DELETE', `/api/tabs/${UID}`],
    ['orderTabs', () => api.orderTabs([UID]), 'PUT', '/api/tabs/order', { order: [UID] }],
    ['tabLines', () => api.tabLines(UID, [UID]), 'PUT', `/api/tabs/${UID}/lines`, { lines: [UID] }],
    ['restore', () => api.restore(), 'POST', '/api/plan/restore'],
    ['shares', () => api.shares(), 'GET', '/api/shares'],
    ['createShare', () => api.createShare({ tabs: ['*'], label: 'x' } as never), 'POST', '/api/shares', { tabs: ['*'], label: 'x' }],
    ['revokeShare', () => api.revokeShare(3), 'POST', '/api/shares/3/revoke'],
    ['shareView', () => api.shareView('abc'), 'GET', '/api/share/abc'],
    ['shareHead', () => api.shareHead('abc'), 'GET', '/api/share/abc/head'],
    ['notes', () => api.notes(), 'GET', '/api/notes'],
    ['createNote', () => api.createNote('text'), 'POST', '/api/notes', { body: 'text' }],
    ['saveNote', () => api.saveNote(UID, 'text', 'v1'), 'POST', `/api/notes/${UID}`, { body: 'text', base: 'v1' }],
    ['deleteNote', () => api.deleteNote(UID), 'DELETE', `/api/notes/${UID}`],
    ['removeAttachment', () => api.removeAttachment(UID), 'DELETE', `/api/attachments/${UID}`],
    ['pushKey', () => api.pushKey(), 'GET', '/api/push/key'],
    ['pushSubscribe', () => api.pushSubscribe({ endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } }), 'POST', '/api/push/subscribe'],
    ['pushUnsubscribe', () => api.pushUnsubscribe('https://push.example/1'), 'POST', '/api/push/unsubscribe', { endpoint: 'https://push.example/1' }],
    ['pushTest', () => api.pushTest(), 'POST', '/api/push/test'],
  ];
  it.each(calls)('%s', async (_label, run, method, path, body) => {
    await run();
    expect(last()).toMatchObject({ method, path });
    if (body !== undefined) expect(last().body).toEqual(body);
  });

  it('a change carries its identifier and its confirmation time; a read does not', async () => {
    await api.edit({ rev: 1, ops: [] });
    expect(last().headers['x-op-id']).toMatch(/^[0-9a-f]{32}$/);
    expect(Number(last().headers['x-ack-timeout'])).toBeGreaterThan(0);
    await api.plan();
    expect(last().headers['x-op-id']).toBeUndefined();
  });

  it('the sync asks from its head (the hash is encoded)', async () => {
    await api.sync(12, 'a/b');
    expect(last()).toMatchObject({ method: 'GET', path: '/api/sync', search: '?seq=12&hash=a%2Fb' });
  });

  it('downloads keep the name the server gives, or the fallback', async () => {
    const yaml = await api.downloadYaml();
    expect(last()).toMatchObject({ method: 'GET', path: '/api/plan/yaml' });
    expect(yaml.fileName).toBe('named.bin');
    const doc = await api.assistantDoc('create', 'Plan the move');
    expect(last()).toMatchObject({ method: 'POST', path: '/api/docs/assistant' });
    expect(last().body).toMatchObject({ mode: 'create', request: 'Plan the move', structure: '' });
    expect((last().body as { stamp: string }).stamp).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}$/);
    expect(doc.blob.size).toBeGreaterThan(0);
    await api.downloadAttachment(UID, 'fallback.pdf');
    expect(last()).toMatchObject({ method: 'GET', path: `/api/attachments/${UID}` });
  });

  it('the addresses of files and thumbnails', () => {
    expect(api.attachmentUrl(UID)).toContain(`/api/attachments/${UID}`);
    expect(api.attachmentUrl(UID, true)).toContain('?inline=1');
    expect(api.thumbUrl(UID)).toContain(`/api/attachments/${UID}/thumb`);
  });
});

describe('administration', () => {
  const calls: Call[] = [
    ['users', () => api.users(), 'GET', '/api/admin/users'],
    ['createUser', () => api.createUser({ username: 'bea' }), 'POST', '/api/admin/users', { username: 'bea' }],
    ['updateUser', () => api.updateUser(5, { email: 'b@example.com' }), 'PATCH', '/api/admin/users/5', { email: 'b@example.com' }],
    ['setUserPassword', () => api.setUserPassword(5, 'pw'), 'PUT', '/api/admin/users/5/password', { password: 'pw' }],
    ['approveUser', () => api.approveUser(5), 'POST', '/api/admin/users/5/approve'],
    ['freezeUser', () => api.freezeUser(5, true), 'POST', '/api/admin/users/5/freeze'],
    ['unfreezeUser', () => api.freezeUser(5, false), 'POST', '/api/admin/users/5/unfreeze'],
    ['deleteUser', () => api.deleteUser(5), 'DELETE', '/api/admin/users/5'],
    ['audit', () => api.audit(), 'GET', '/api/admin/audit'],
    ['adminUserYaml', () => api.adminUserYaml(5, true), 'GET', '/api/admin/users/5/plan/yaml'],
    ['ips', () => api.ips(), 'GET', '/api/admin/ips'],
    ['trimPreview', () => api.trimPreview(), 'POST', '/api/admin/trim/preview'],
    ['trimApply', () => api.trimApply('tok'), 'POST', '/api/admin/trim/apply', { token: 'tok' }],
    ['adminProfile', () => servicesApi.adminProfile({ email: 'boss@example.com' } as never), 'PUT', '/api/admin/profile'],
    ['mailSettings', () => servicesApi.mailSettings(), 'GET', '/api/admin/mail'],
    ['saveMail', () => servicesApi.saveMail({ enabled: false } as never), 'PUT', '/api/admin/mail'],
    ['testMail', () => servicesApi.testMail({ to: 'a@example.com' } as never), 'POST', '/api/admin/mail/test'],
    ['verifyMail', () => servicesApi.verifyMail({ code: '123456' } as never), 'POST', '/api/admin/mail/verify'],
    ['outbox', () => servicesApi.outbox(), 'GET', '/api/admin/mail/outbox'],
    ['errorMailLimit', () => servicesApi.errorMailLimit(), 'GET', '/api/admin/error-reports'],
    ['saveErrorMailLimit', () => servicesApi.saveErrorMailLimit({ perHour: 5 } as never), 'PUT', '/api/admin/error-reports'],
    ['retryOutbox', () => servicesApi.retryOutbox(9), 'POST', '/api/admin/mail/outbox/9/retry'],
    ['previewMessage', () => servicesApi.previewMessage({ subject: 's' } as never), 'POST', '/api/admin/mail/messages/preview'],
    ['sendMessage', () => servicesApi.sendMessage({ subject: 's' } as never), 'POST', '/api/admin/mail/messages'],
    ['network', () => servicesApi.network(), 'GET', '/api/admin/network'],
    ['saveNetwork', () => servicesApi.saveNetwork({ trustProxy: 1 } as never), 'PUT', '/api/admin/network'],
    ['storage', () => servicesApi.storage(), 'GET', '/api/admin/storage'],
    ['purgePreview', () => servicesApi.purgePreview(), 'POST', '/api/admin/storage/preview'],
    ['purge', () => servicesApi.purge('tok'), 'POST', '/api/admin/storage/purge', { token: 'tok' }],
    ['reconcile', () => servicesApi.reconcile(), 'POST', '/api/admin/storage/reconcile'],
    ['deletions', () => servicesApi.deletions(), 'GET', '/api/admin/storage/deletions'],
    ['retryDeletions', () => servicesApi.retryDeletions(), 'POST', '/api/admin/storage/deletions/retry'],
  ];
  it.each(calls)('%s', async (_label, run, method, path, body) => {
    await run();
    expect(last()).toMatchObject({ method, path });
    if (body !== undefined) expect(last().body).toEqual(body);
  });

  it('the plan of an account, with its private parts only when asked', async () => {
    await api.adminUserYaml(5);
    expect(last().search).toBe('');
    await api.adminUserYaml(5, true);
    expect(last().search).toBe('?private=1');
  });
});

describe('password reset, avatars, drafts, notes and shared links of the flows', () => {
  const calls: Call[] = [
    ['requestReset', () => servicesApi.requestReset('ana@example.com'), 'POST', '/api/auth/password-reset', { email: 'ana@example.com' }],
    ['checkReset', () => servicesApi.checkReset('tok'), 'POST', '/api/auth/password-reset/check', { token: 'tok' }],
    ['confirmReset', () => servicesApi.confirmReset('tok', 'pw'), 'POST', '/api/auth/password-reset/confirm', { token: 'tok', password: 'pw' }],
    ['removeAvatar', () => servicesApi.removeAvatar(7), 'DELETE', '/api/me/avatar'],
    ['draft', () => flowsApi.draft('create'), 'GET', '/api/drafts/create'],
    ['saveDraft', () => flowsApi.saveDraft('update', { text: 'x', baseRevision: 1 } as never), 'PUT', '/api/drafts/update', { text: 'x', baseRevision: 1 }],
    ['shares', () => flowsApi.shares(), 'GET', '/api/shares'],
    ['revokeShare', () => flowsApi.revokeShare(2), 'POST', '/api/shares/2/revoke'],
    ['notes', () => flowsApi.notes(false), 'GET', '/api/notes'],
    ['archivedNotes', () => flowsApi.notes(true), 'GET', '/api/notes'],
    ['archiveNote', () => flowsApi.archiveNote(UID), 'POST', `/api/notes/${UID}/archive`],
    ['restoreNote', () => flowsApi.restoreNote(UID), 'POST', `/api/notes/${UID}/restore`],
  ];
  it.each(calls)('%s', async (_label, run, method, path, body) => {
    await run();
    expect(last()).toMatchObject({ method, path });
    if (body !== undefined) expect(last().body).toEqual(body);
  });

  it('archived notes are asked with their filter; the avatar removal names the revision', async () => {
    await flowsApi.notes(true);
    expect(last().search).toBe('?archived=1');
    await servicesApi.removeAvatar(7);
    expect(last().search).toBe('?rev=7');
  });
});
