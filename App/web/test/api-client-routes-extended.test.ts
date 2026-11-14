import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GATEWAY_ERRORS } from '../src/app/http.ts';

/** Execute the real API facade and fetch transport; fake only the network and operation scheduler.
 * This catches wrong verbs, paths, URL escaping, missing headers and accidental payload changes. */
const op = vi.hoisted(() => ({
  nextId: vi.fn(() => 'qa-operation-id'),
  run: vi.fn(async (_id: string, _size: string, attempt: () => { outcome: Promise<{ kind: string; value?: unknown }> }) => {
    const result = await attempt().outcome;
    if (result.kind !== 'ok') throw Error(`Expected an acknowledged change, got ${result.kind}`);
    return result.value;
  }),
}));
vi.mock('../src/app/ops.ts', () => ({
  newOpId: op.nextId,
  runOp: op.run,
  outcomeOf: async (res: Response) => ({ kind: 'ok', value: res.status === 204 ? undefined : await res.json() }),
}));
vi.mock('../src/app/offline.ts', () => ({ deviceId: () => 'qa-device-17' }));

import { api, isGatewayError } from '../src/app/api.ts';

const requests: Array<{ url: string; init: RequestInit }> = [];
let reply: unknown = { user: { uid: 'user-1' }, op: { id: 'op-1' }, draft: { request: 'Draft' } };
let status = 200;
let responseHeaders: Record<string, string> = {};
const network = vi.fn(async (url: string, init: RequestInit = {}) => {
  requests.push({ url: String(url), init });
  return new Response(status === 204 ? null : JSON.stringify(reply), {
    status, headers: { 'Content-Type': 'application/json', ...responseHeaders },
  });
});

beforeEach(() => {
  status = 200;
  reply = { user: { uid: 'user-1' }, op: { id: 'op-1' }, draft: { request: 'Draft' } };
  requests.length = 0;
  responseHeaders = {};
  network.mockClear(); op.nextId.mockClear(); op.run.mockClear();
  vi.stubGlobal('window', { setTimeout: globalThis.setTimeout });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', network);
});
afterEach(() => vi.unstubAllGlobals());

const methods: Array<[string, () => Promise<unknown>, string, string, unknown?]> = [
  ['public configuration', () => api.config(), 'GET', '/api/config'],
  ['session login', () => api.login('ana', 'pass'), 'POST', '/api/auth/login', { username: 'ana', password: 'pass' }],
  ['account registration', () => api.register({ username: 'new' }), 'POST', '/api/auth/register', { username: 'new' }],
  ['session lookup', () => api.me(), 'GET', '/api/auth/me'],
  ['password reset request', () => api.requestReset('a@example.net'), 'POST', '/api/auth/password-reset', { email: 'a@example.net' }],
  ['password reset confirmation', () => api.confirmReset('token', 'pass'), 'POST', '/api/auth/password-reset/confirm', { token: 'token', password: 'pass' }],
  ['change locale', () => api.setLocale('en_GB'), 'PUT', '/api/me/locale', { locale: 'en_GB' }],
  ['set profile', () => api.setProfile({ firstNames: 'Ana' }), 'PUT', '/api/me/profile', { firstNames: 'Ana' }],
  ['change password', () => api.changePassword('old', 'new'), 'POST', '/api/me/password', { current: 'old', next: 'new' }],
  ['list access tokens', () => api.tokens(), 'GET', '/api/me/tokens'],
  ['create access token', () => api.createToken('Desktop', 14), 'POST', '/api/me/tokens', { name: 'Desktop', days: 14 }],
  ['revoke access token', () => api.revokeToken(7), 'DELETE', '/api/me/tokens/7'],
  ['user activity', () => api.activity(), 'GET', '/api/me/activity'],
  ['load plan scoped to device', () => api.plan(), 'GET', '/api/plan?device=qa-device-17'],
  ['synchronize escaped hash', () => api.sync(5, 'h&= 1'), 'GET', '/api/sync?seq=5&hash=h%26%3D%201&device=qa-device-17'],
  ['poll operation', () => api.operation('id &/x'), 'GET', '/api/ops/id%20%26%2Fx'],
  ['abandon operation', () => api.abandonOperation('id /&'), 'POST', '/api/ops/id%20%2F%26/abandon', {}],
  ['list shared links', () => api.shares(), 'GET', '/api/shares'],
  ['view escaped shared token', () => api.shareView('x/?#'), 'GET', '/api/share/x%2F%3F%23'],
  ['read share head', () => api.shareHead('x y'), 'GET', '/api/share/x%20y/head'],
  ['list private notes', () => api.notes(), 'GET', '/api/notes'],
  ['load assistant draft', () => api.assistantDraft('update', 'a &b'), 'GET', '/api/docs/draft?mode=update&planUid=a%20%26b'],
  ['load push public key', () => api.pushKey(), 'GET', '/api/push/key'],
  ['unsubscribe push', () => api.pushUnsubscribe('https://push.test/?x=1'), 'POST', '/api/push/unsubscribe', { endpoint: 'https://push.test/?x=1' }],
  ['send push test', () => api.pushTest(), 'POST', '/api/push/test', {}],
  ['get SMTP status', () => api.smtpStatus(), 'GET', '/api/admin/smtp'],
  ['request SMTP code', () => api.smtpRequestTest('a@example.net'), 'POST', '/api/admin/smtp/test', { recipient: 'a@example.net' }],
  ['verify SMTP code', () => api.smtpVerify('12345678', 5), 'POST', '/api/admin/smtp/verify', { code: '12345678', version: 5 }],
  ['read backups', () => api.backupStatus(), 'GET', '/api/admin/backup'],
  ['read administration users', () => api.users(), 'GET', '/api/admin/users'],
  ['read audit trail', () => api.audit(), 'GET', '/api/admin/audit'],
  ['read IP activity', () => api.ips(), 'GET', '/api/admin/ips'],
  ['request trim preview', () => api.trimPreview(), 'POST', '/api/admin/trim/preview', {}],
];

describe('API façade end-to-end request mapping (real request construction)', () => {
  it.each(methods)('%s', async (_label, invoke, method, url, payload) => {
    await invoke();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(url);
    expect(requests[0]!.init.method).toBe(method);
    expect(requests[0]!.init.credentials).toBe('include');
    expect(requests[0]!.init.cache).toBe('no-store');
    const headers = requests[0]!.init.headers as Record<string, string>;
    expect(headers['X-Requested-With']).toBe('plan');
    expect(requests[0]!.init.body).toBe(payload === undefined ? undefined : JSON.stringify(payload));
    expect(headers['Content-Type']).toBe(payload === undefined ? undefined : 'application/json');
  });

  it('change transport includes an operation identifier and acknowledgement timeout', async () => {
    await api.lineState('line/#?', true);
    expect(requests[0]?.url).toBe('/api/lines/line%2F%23%3F/state');
    expect(requests[0]?.init.method).toBe('PUT');
    expect(requests[0]?.init.body).toBe(JSON.stringify({ collapsed: true }));
    const h = requests[0]?.init.headers as Record<string, string>;
    expect(h['X-Op-Id']).toBe('qa-operation-id');
    expect(Number(h['X-Ack-Timeout'])).toBeGreaterThan(0);
    expect(op.run).toHaveBeenCalledOnce();
  });

  it('does not send any acknowledged mutation while offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await expect(api.setLocale('en_GB')).rejects.toMatchObject({ code: 'unavailable' });
    await expect(api.createTab('Team', null, null)).rejects.toMatchObject({ code: 'unavailable' });
    expect(requests).toEqual([]);
    expect(op.run).not.toHaveBeenCalled();
  });

  it('handles successful HTTP 204 responses without parsing an empty body', async () => {
    status = 204;
    await expect(api.logout()).resolves.toBeInstanceOf(Response);
    await expect(api.revokeToken(3)).resolves.toBeUndefined();
  });

  it('rejects an HTML response instead of pretending it was valid JSON', async () => {
    network.mockImplementationOnce(async () => new Response('<html>Wrong route</html>', { status: 200 }));
    await expect(api.config()).rejects.toMatchObject({ code: 'server-error' });
  });

  it('preserves file URL encoding without confusing query and path separators', () => {
    expect(api.attachmentUrl('id/#?', true)).toBe('/api/attachments/id%2F%23%3F?inline=1');
    expect(api.attachmentUrl('id/#?', false)).toBe('/api/attachments/id%2F%23%3F');
    expect(api.thumbUrl('a/b')).toBe('/api/attachments/a%2Fb/thumb');
  });

  it('recognizes only the gateway status codes, not arbitrary 4xx failures', () => {
    for (const s of GATEWAY_ERRORS) expect(isGatewayError(s)).toBe(true);
    for (const s of [200, 201, 400, 401, 403, 404, 422]) expect(isGatewayError(s)).toBe(false);
  });

  it('downloads the YAML as a Blob with the prescribed default filename', async () => {
    const r = await api.downloadYaml();
    expect(r.fileName).toBe('tasks.yaml');
    expect(r.blob).toBeInstanceOf(Blob);
    expect(requests[0]!.url).toBe('/api/plan/yaml');
  });

  it('does not make a request if the transport fails before it can obtain a response', async () => {
    network.mockRejectedValueOnce(Error('disconnected'));
    await expect(api.config()).rejects.toMatchObject({ status: 0, code: 'unavailable' });
    expect(requests).toEqual([]); // fetch was attempted but the mocked network never answered
  });
});
