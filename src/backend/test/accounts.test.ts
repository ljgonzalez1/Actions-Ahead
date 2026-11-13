import type { AdminUser, PlanResponse, SessionResponse, TokenCreated } from '@plan/core';
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, ANA, codeOf, GATEWAY, mailReady, profile, startApp, type TestApp } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

let t: TestApp;
beforeAll(async () => {
  t = await startApp();
  await mailReady(t);
});
afterAll(async () => t.close());

const users = async (): Promise<AdminUser[]> => {
  const admin = await t.login(ADMIN);
  return (await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'))).users;
};

describe('the session probe of the start of the app (/api/auth/session)', () => {
  it('answers 200 with no account before signing in, so the browser logs no failed request', async () => {
    const c = t.client();
    const r = await c.get('/api/auth/session');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ user: null });
    // /api/auth/me keeps its 401 for other clients
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('answers the account of a valid session, as /api/auth/me does', async () => {
    const ana = await t.login(ANA);
    const probe = await ana.ok<SessionResponse>(ana.get('/api/auth/session'));
    const me = await ana.ok<SessionResponse>(ana.get('/api/auth/me'));
    expect(probe.user.username).toBe(ANA.username);
    expect(probe).toEqual(me);
  });

  it('forgets a session that is no longer valid (the cookie is cleared) and still answers 200', async () => {
    const ana = await t.login(ANA);
    ana.cookie = `${ana.cookie ?? ''}broken`;
    const r = await ana.get('/api/auth/session');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ user: null });
    expect(ana.cookie).toBeNull();
  });
});

describe('the gateway and the routes', () => {
  it('answers only requests that come through the gateway (the health check excepted)', async () => {
    const health = await t.app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ ok: true, db: 'up', storage: 'memory' });
    const direct = await t.app.inject({ method: 'GET', url: '/api/config', headers: { host: 'localhost' } });
    expect(direct.statusCode).toBe(403);
    expect(codeOf(direct)).toBe('gateway');
    const wrong = await t.app.inject({ method: 'GET', url: '/api/config', headers: { host: 'localhost', 'x-gateway-key': `${GATEWAY}x` } });
    expect(wrong.statusCode).toBe(403);
    const c = t.client();
    const cfg = await c.ok<{ ackMinorMs: number; ackMajorMs: number; registration: boolean; attachments: Array<{ kind: string; maxPerOwner: number }> }>(c.get('/api/config'));
    // REQ_TIMEOUT_INCREASE: the reference defaults (2 s, 30 s) × 1.3
    expect(cfg.ackMinorMs).toBe(2600);
    expect(cfg.ackMajorMs).toBe(39000);
    expect(cfg.registration).toBe(true);
    expect(cfg.attachments.map((a) => a.kind)).toEqual(['image', 'pdf', 'markdown', 'text']);
    expect(cfg.attachments.every((a) => a.maxPerOwner === 32)).toBe(true);
    // limits: 64 MiB of YAML (bytes) and 1 048 576 steps, from the server
    const full = await c.ok<{ yamlMaxBytes: number; stepsMax: number }>(c.get('/api/config'));
    // (REQ_LIMIT_YAML): 64 MiB in bytes (MAX_UPLOAD_BYTES), no longer 64 000 kB
    expect(full.yamlMaxBytes).toBe(67_108_864);
    expect(full.stepsMax).toBe(1_048_576);
  });

  it('allows any origin (CORS) and keeps sessions out of caches', async () => {
    const c = t.client();
    const r = await c.get('/api/config', { origin: 'capacitor://localhost' });
    expect(r.headers['access-control-allow-origin']).toBe('capacitor://localhost');
    // (REQ_URL_SERVICES): with CORS_ORIGINS=* only exact origins get credentials (none is configured here)
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    expect(r.headers['cache-control']).toBe('no-store');
    const pre = await c.send('OPTIONS', '/api/plan', undefined, { origin: 'https://app.example', 'access-control-request-method': 'POST' });
    expect(pre.statusCode).toBe(204);
    expect(String(pre.headers['access-control-allow-headers'])).toMatch(/X-Ack-Timeout/);
  });

  it('asks for a session and keeps each role in its own routes', async () => {
    const anon = t.client();
    expect((await anon.get('/api/plan')).statusCode).toBe(401);
    const admin = await t.login(ADMIN);
    const ana = await t.login(ANA);
    expect(codeOf(await admin.get('/api/plan'))).toBe('forbidden');
    expect(codeOf(await ana.get('/api/admin/users'))).toBe('forbidden');
    const me = await admin.ok<SessionResponse>(admin.get('/api/auth/me'));
    expect(me.user).toMatchObject({ username: ADMIN.username, role: 'admin', profileIncomplete: false });
    expect(me.user.profile).toEqual({ firstNames: null, lastNames: null, birthDate: null, phone: null, email: null });
    expect((await anon.get('/api/nothing-here')).statusCode).toBe(404);
  });

  it('rejects wrong passwords without telling which part was wrong', async () => {
    const c = t.client('10.9.9.9');
    const r = await c.post('/api/auth/login', { username: ANA.username, password: 'nope' });
    expect(r.statusCode).toBe(401);
    expect(codeOf(r)).toBe('login-failed');
    const r2 = await c.post('/api/auth/login', { username: 'nobody', password: 'nope' });
    expect(codeOf(r2)).toBe('login-failed');
  });
});

describe('accounts from .env', () => {
  it('creates the administrator (only username and password) and the first user (profile to complete)', async () => {
    const list = await users();
    expect(list.find((u) => u.username === ADMIN.username)).toBeUndefined();
    const ana = list.find((u) => u.username === ANA.username);
    expect(ana).toMatchObject({ role: 'user', status: 'active' });
    const c = await t.login(ANA);
    const me = await c.ok<SessionResponse>(c.get('/api/auth/me'));
    expect(me.user.profileIncomplete).toBe(true);
    const done = await c.ok<SessionResponse>(c.put('/api/me/profile', profile('ana')));
    expect(done.user.profileIncomplete).toBe(false);
    expect(done.user.profile.email).toBe('personaana@example.com');
  });

  it('keeps the administrator in step with .env at every start', async () => {
    await t.deps.accounts.syncFromEnv();
    await t.deps.accounts.syncFromEnv();
    const admins = await t.db.kysely.selectFrom('users').select('username').where('role', '=', 'admin').execute();
    expect(admins).toEqual([{ username: ADMIN.username }]);
  });
});

describe('account requests', () => {
  it('registers a pending account that can sign in once approved', async () => {
    const c = t.client('10.1.0.1');
    const r = await c.post('/api/auth/register', { ...profile(1), username: 'carla', password: 'Carla-p4ss-w0rd', notes: 'I am Ana’s sister', locale: 'es_CL' });
    expect(r.statusCode).toBe(202);
    const login = await c.post('/api/auth/login', { username: 'carla', password: 'Carla-p4ss-w0rd' });
    expect(login.statusCode).toBe(403);
    expect(codeOf(login)).toBe('account-pending');
    const pending = (await users()).find((u) => u.username === 'carla');
    expect(pending).toMatchObject({ status: 'pending', notes: 'I am Ana’s sister', locale: 'es_CL' });
    const admin = await t.login(ADMIN);
    const approved = await admin.ok<{ user: AdminUser }>(admin.post(`/api/admin/users/${pending?.id}/approve`));
    expect(approved.user.status).toBe('active');
    const carla = await t.login({ username: 'carla', password: 'Carla-p4ss-w0rd' });
    const plan = await carla.ok<{ rev: number }>(carla.get('/api/plan'));
    expect(plan.rev).toBe(1);
  });

  it('checks every field of the request', async () => {
    const c = t.client('10.1.0.2');
    const bad = await c.post('/api/auth/register', { ...profile(2, { email: 'no-at-sign', birthDate: '2999-01-01' }), username: 'dani', password: 'Dani-p4ss-w0rd' });
    expect(bad.statusCode).toBe(422);
    expect(codeOf(bad)).toBe('profile-invalid');
    expect((bad.json() as { error: { params: Record<string, string> } }).error.params).toMatchObject({ email: 'format', birthDate: 'range' });
    const taken = await t.client('10.1.0.3').post('/api/auth/register', { ...profile(3), username: 'ANA', password: 'Dani-p4ss-w0rd' });
    expect(codeOf(taken)).toBe('username-taken');
    const email = await t.client('10.1.0.4').post('/api/auth/register', { ...profile(1), username: 'dani', password: 'Dani-p4ss-w0rd' });
    expect(codeOf(email)).toBe('email-taken');
    const weak = await t.client('10.1.0.5').post('/api/auth/register', { ...profile(5), username: 'dani', password: 'short' });
    expect(codeOf(weak)).toBe('password-policy');
    const name = await t.client('10.1.0.6').post('/api/auth/register', { ...profile(6), username: 'dani maría', password: 'Dani-p4ss-w0rd' });
    expect(codeOf(name)).toBe('username-policy');
  });

  it('cleans what it stores (control characters, extra spaces)', async () => {
    const c = t.client('10.1.0.7');
    const r = await c.post('/api/auth/register', { ...profile(7, { firstNames: '  Eva\u0000  Luna ', lastNames: 'Díaz\u200b' }), username: 'eva', password: 'Eva-p4ss-w0rd' });
    expect(r.statusCode).toBe(202);
    const eva = (await users()).find((u) => u.username === 'eva');
    expect(eva?.profile.firstNames).toBe('Eva Luna');
    expect(eva?.profile.lastNames).toBe('Díaz');
  });

  it('is offered only with a working mail server: without it the sign-in page hides the form and the API refuses it', async () => {
    const noMail = await startApp();
    try {
      const c = noMail.client();
      expect((await c.ok<{ registration: boolean }>(c.get('/api/config'))).registration).toBe(false);
      const r = await c.post('/api/auth/register', { ...profile(9), username: 'gabi', password: 'Gabi-p4ss-w0rd' });
      expect(r.statusCode).toBe(403);
      expect(codeOf(r)).toBe('registration-closed');
      // Once the administrator enables and verifies e-mail the form appears and works
      await mailReady(noMail);
      expect((await c.ok<{ registration: boolean }>(c.get('/api/config'))).registration).toBe(true);
      expect((await c.post('/api/auth/register', { ...profile(9), username: 'gabi', password: 'Gabi-p4ss-w0rd' })).statusCode).toBe(202);
    } finally {
      await noMail.close();
    }
  });

  it('can be closed in .env', async () => {
    const closed = await startApp({ REGISTRATION_ENABLED: 'false' });
    try {
      await mailReady(closed);
      expect((await closed.client().ok<{ registration: boolean }>(closed.client().get('/api/config'))).registration).toBe(false);
      const r = await closed.client().post('/api/auth/register', { ...profile(8), username: 'fede', password: 'Fede-p4ss-w0rd' });
      expect(r.statusCode).toBe(403);
      expect(codeOf(r)).toBe('registration-closed');
    } finally {
      await closed.close();
    }
  });
});

describe('the administrator', () => {
  it('creates accounts with only a username and a password (the profile may stay empty), never renames them, and sets passwords', async () => {
    const admin = await t.login(ADMIN);
    const created = await admin.ok<{ user: AdminUser }>(admin.post('/api/admin/users', { username: 'gabo', password: 'x' }));
    expect(created.user).toMatchObject({ username: 'gabo', status: 'active', profile: { firstNames: null, lastNames: null, birthDate: null, phone: null, email: null } });
    const gabo = await t.login({ username: 'gabo', password: 'x' });
    expect((await gabo.ok<SessionResponse>(gabo.get('/api/auth/me'))).user.profileIncomplete).toBe(true);
    // The username identifies the account: it never changes (the rest does)
    const rename = await admin.patch(`/api/admin/users/${created.user.id}`, { username: 'gabriel', notes: 'Cousin' });
    expect(rename.statusCode).toBe(422);
    expect(codeOf(rename)).toBe('username-fixed');
    const edited = await admin.ok<{ user: AdminUser }>(admin.patch(`/api/admin/users/${created.user.id}`, { username: 'gabo', notes: 'Cousin' }));
    expect(edited.user).toMatchObject({ username: 'gabo', notes: 'Cousin' });
    await admin.ok(admin.put(`/api/admin/users/${created.user.id}/password`, { password: 'another one' }));
    // The password change closes the sessions it had
    expect((await gabo.get('/api/auth/me')).statusCode).toBe(401);
    await t.login({ username: 'GABO', password: 'another one' });
  });

  it('may break the rules people follow: any typeable username and any password', async () => {
    const admin = await t.login(ADMIN);
    for (const username of ['Ana María', 'ana@home', 'Ñ', '..', 'x/y\\z', 'José Pérez de la Fuente-Ñúñez 2026 (Mum)']) {
      const r = await admin.ok<{ user: AdminUser }>(admin.post('/api/admin/users', { username, password: '1' }));
      expect(r.user.username).toBe(username);
      // The sign-in form cleans the name the same way, and it is found without regard to case
      await t.login({ username: username.toUpperCase(), password: '1' });
    }
    // Only names nobody could type at the sign-in are refused
    for (const username of ['', ' ', 'a\u200bb', 'two  spaces', 'new\nline', 'tab\tx', 'x'.repeat(65)]) {
      const r = await admin.post('/api/admin/users', { username, password: 'x' });
      expect(codeOf(r), JSON.stringify(username)).toBe('username-policy');
    }
    expect(codeOf(await admin.post('/api/admin/users', { username: 'sin-clave', password: '' }))).toBe('password-policy');
    expect(codeOf(await admin.post('/api/admin/users', { username: 'ana maría', password: 'x' }))).toBe('username-taken');
  });

  it(`writes nothing to the data folder, whatever the username (${FORMAT_VERSION}: no YAML copy per replica)`, async () => {
    // no data/tasks.<user>.yaml mirror and no data/trash/: the plan lives in PostgreSQL
    const admin = await t.login(ADMIN);
    await admin.ok(admin.post('/api/admin/users', { username: '../../etc/Ñandú', password: 'x' }));
    const c = await t.login({ username: '../../etc/Ñandú', password: 'x' });
    const p = await c.ok<PlanResponse>(c.get('/api/plan'));
    await c.ok(c.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'line.create', line: { name: 'House' } }] }));
    await new Promise((r) => setTimeout(r, 600));
    expect(readdirSync(t.cfg.dataDir).filter((f) => f.endsWith('.yaml') || f === 'trash')).toEqual([]);
    expect((await c.ok<PlanResponse>(c.get('/api/plan'))).document.lines.map((l) => l.name)).toContain('House');
  });

  it('freezes and unfreezes accounts: sessions end and sign-in is refused meanwhile', async () => {
    const admin = await t.login(ADMIN);
    const created = await admin.ok<{ user: AdminUser }>(admin.post('/api/admin/users', { username: 'hugo', password: 'hugo-pass', ...profile('hugo') }));
    const hugo = await t.login({ username: 'hugo', password: 'hugo-pass' });
    expect((await admin.ok<{ user: AdminUser }>(admin.post(`/api/admin/users/${created.user.id}/freeze`))).user.status).toBe('frozen');
    expect((await hugo.get('/api/plan')).statusCode).toBe(401);
    const again = await t.client().post('/api/auth/login', { username: 'hugo', password: 'hugo-pass' });
    expect(codeOf(again)).toBe('account-frozen');
    await admin.ok(admin.post(`/api/admin/users/${created.user.id}/unfreeze`));
    await t.login({ username: 'hugo', password: 'hugo-pass' });
  });

  it('deletes an account with everything it owns', async () => {
    const admin = await t.login(ADMIN);
    const created = await admin.ok<{ user: AdminUser }>(admin.post('/api/admin/users', { username: 'iris', password: 'iris-pass', ...profile('iris') }));
    const iris = await t.login({ username: 'iris', password: 'iris-pass' });
    await iris.ok(iris.post('/api/tabs', { name: 'Health', icon: 'heart-pulse' }));
    const id = created.user.id;
    const count = async (table: 'plans' | 'tabs' | 'changes' | 'audit_log') => Number((await t.db.kysely.selectFrom(table).select((eb) => eb.fn.countAll<number>().as('n')).where('user_id', '=', id).executeTakeFirst())?.n ?? 0);
    expect(await count('plans')).toBe(1);
    expect(await count('tabs')).toBe(1);
    expect((await admin.del(`/api/admin/users/${id}`)).statusCode).toBe(204);
    for (const table of ['plans', 'tabs', 'changes', 'audit_log'] as const) expect(await count(table)).toBe(0);
    expect((await iris.get('/api/plan')).statusCode).toBe(401);
    // What it did stays in the log, without the link to the account
    const log = await admin.ok<{ entries: Array<{ username: string | null; action: string }> }>(admin.get('/api/admin/audit'));
    expect(log.entries.some((e) => e.username === 'iris' && e.action === 'tab-created')).toBe(true);
    expect(log.entries.some((e) => e.action === 'admin-delete')).toBe(true);
  });

  it('cleans the notes it writes and lets the profile be completed in parts', async () => {
    const admin = await t.login(ADMIN);
    const ch = (...codes: number[]) => String.fromCodePoint(...codes);
    const created = await admin.ok<{ user: AdminUser }>(admin.post('/api/admin/users', { username: 'julia', password: 'julia-pass', notes: `Ana’s${ch(0x202e)} cousin${ch(7)}\r\nLives in Temuco` }));
    expect(created.user.notes).toBe('Ana’s cousin\nLives in Temuco');
    // Only the e-mail: the other fields stay empty until Julia completes them
    const edited = await admin.ok<{ user: AdminUser }>(admin.patch(`/api/admin/users/${created.user.id}`, { email: 'julia@example.com' }));
    expect(edited.user.profile).toMatchObject({ email: 'julia@example.com', firstNames: null, phone: null });
    // A filled field must still be valid
    expect(codeOf(await admin.patch(`/api/admin/users/${created.user.id}`, { phone: 'not a phone' }))).toBe('profile-invalid');
  });

  it('keeps its own password in .env (it cannot be changed from the site)', async () => {
    const admin = await t.login(ADMIN);
    const r = await admin.post('/api/me/password', { current: ADMIN.password, next: 'Other-cl4ve-n2eva' });
    expect(r.statusCode).toBe(403);
    await t.login(ADMIN);
  });

  it('never acts on the administrator account', async () => {
    const admin = await t.login(ADMIN);
    const me = await admin.ok<SessionResponse>(admin.get('/api/auth/me'));
    expect(codeOf(await admin.del(`/api/admin/users/${me.user.id}`))).toBe('user-not-found');
    expect(codeOf(await admin.post(`/api/admin/users/${me.user.id}/freeze`))).toBe('user-not-found');
  });
});

describe('apps (access tokens)', () => {
  it('needs permission from the administrator', async () => {
    const r = await t.client().post('/api/auth/token', { ...ANA, name: 'My phone' });
    expect(r.statusCode).toBe(403);
    expect(codeOf(r)).toBe('api-access');
  });

  it('signs in with a token, which can be listed and revoked', async () => {
    const admin = await t.login(ADMIN);
    const ana = (await users()).find((u) => u.username === ANA.username);
    await admin.ok(admin.patch(`/api/admin/users/${ana?.id}`, { apiAccess: true }));
    const created = await t.client().ok<TokenCreated>(t.client().post('/api/auth/token', { ...ANA, name: 'My phone', days: 30 }));
    expect(created.token).toMatch(/^apt_/);
    expect(created.info.expiresAt).not.toBeNull();
    const app = t.client();
    app.bearer = created.token;
    expect((await app.get('/api/plan')).statusCode).toBe(200);
    const list = await app.ok<{ tokens: Array<{ id: number; name: string; prefix: string }> }>(app.get('/api/me/tokens'));
    expect(list.tokens).toHaveLength(1);
    expect(list.tokens[0]?.name).toBe('My phone');
    expect(created.token.startsWith(list.tokens[0]?.prefix ?? '?')).toBe(true);
    expect((await app.del(`/api/me/tokens/${list.tokens[0]?.id}`)).statusCode).toBe(204);
    expect((await app.get('/api/plan')).statusCode).toBe(401);
    const fake = t.client();
    fake.bearer = 'apt_not-a-real-token';
    expect((await fake.get('/api/plan')).statusCode).toBe(401);
  });
});

describe('the account itself', () => {
  it('changes its password, language and preferences', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.post('/api/admin/users', { username: 'juan', password: 'juan-pass', ...profile('juan') }));
    const juan = await t.login({ username: 'juan', password: 'juan-pass' });
    expect(codeOf(await juan.post('/api/me/password', { current: 'wrong', next: 'Juan-n3w-p4ss' }))).toBe('password-wrong');
    await juan.ok(juan.post('/api/me/password', { current: 'juan-pass', next: 'Juan-n3w-p4ss' }));
    expect((await juan.ok<SessionResponse>(juan.get('/api/auth/me'))).user.locale).toBeNull();
    const me = await juan.ok<SessionResponse>(juan.put('/api/me/locale', { locale: 'pt_BR' }));
    expect(me.user.locale).toBe('pt_BR');
    // The first language of a new account starts its first steps (sizes, then the tutorial); later changes do not
    expect(me.user.prefs.setup).toBe('sizes');
    await juan.ok(juan.put('/api/me/prefs', { setup: 'done' }));
    expect((await juan.ok<SessionResponse>(juan.put('/api/me/locale', { locale: 'es_CL' }))).user.prefs.setup).toBe('done');
    expect(codeOf(await juan.put('/api/me/locale', { locale: 'xx_YY' }))).toBe('locale-invalid');
    const prefs = await juan.ok<SessionResponse>(juan.put('/api/me/prefs', { theme: 'dark', settingsFolders: { display: false } }));
    expect(prefs.user.prefs).toMatchObject({ theme: 'dark' });
    const activity = await juan.ok<{ entries: Array<{ action: string }> }>(juan.get('/api/me/activity'));
    expect(activity.entries.map((e) => e.action)).toContain('password');
  });

  it('merges a change of preferences into what the database has now (another instance may have changed it)', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.post('/api/admin/users', { username: 'sofia', password: 'x' }));
    const sofia = await t.login({ username: 'sofia', password: 'x' });
    const before = await sofia.ok<SessionResponse>(sofia.get('/api/auth/me'));
    expect(before.user.prefs.theme).not.toBe('dark');
    // Another instance changes the theme: this one still has the account in its cache
    const row = await t.db.kysely.selectFrom('users').select(['id', 'prefs']).where('username_key', '=', 'sofia').executeTakeFirstOrThrow();
    const stored = typeof row.prefs === 'string' ? (JSON.parse(row.prefs) as Record<string, unknown>) : ((row.prefs ?? {}) as Record<string, unknown>);
    await t.db.kysely.updateTable('users').set({ prefs: JSON.stringify({ ...stored, theme: 'dark' }) }).where('id', '=', row.id).execute();
    // A reload shows it at once, and a change of the text size keeps it
    expect((await sofia.ok<SessionResponse>(sofia.get('/api/auth/me'))).user.prefs.theme).toBe('dark');
    const r = await sofia.ok<SessionResponse>(sofia.put('/api/me/prefs', { textPhone: 'xs' }));
    expect(r.user.prefs).toMatchObject({ theme: 'dark', textPhone: 'xs' });
    // A size that does not exist is ignored
    expect((await sofia.ok<SessionResponse>(sofia.put('/api/me/prefs', { textDesktop: 'huge' }))).user.prefs.textDesktop).not.toBe('huge');
    // Calendar filters: known groups only, each once, in their order; [] shows everything again
    const hide = await sofia.ok<SessionResponse>(sofia.put('/api/me/prefs', { calendarHide: ['done', 'nope', 'failed', 'done', 7] }));
    expect(hide.user.prefs.calendarHide).toEqual(['done', 'failed']);
    expect(hide.user.prefs).toMatchObject({ theme: 'dark', textPhone: 'xs' });
    expect((await sofia.ok<SessionResponse>(sofia.put('/api/me/prefs', { calendarHide: [] }))).user.prefs.calendarHide).toEqual([]);
    expect((await sofia.ok<SessionResponse>(sofia.put('/api/me/prefs', { calendarHide: 'done' }))).user.prefs.calendarHide).toEqual([]);
    // Interface sizes (separate from the text sizes), 12/24 h and the first steps of the account
    const ui = await sofia.ok<SessionResponse>(sofia.put('/api/me/prefs', { uiPhone: 'l', uiDesktop: 'xs', hourCycle: 'h23', setup: 'tutorial' }));
    expect(ui.user.prefs).toMatchObject({ uiPhone: 'l', uiDesktop: 'xs', hourCycle: 'h23', setup: 'tutorial', textPhone: 'xs' });
    const bad = await sofia.ok<SessionResponse>(sofia.put('/api/me/prefs', { uiPhone: 'xxl', hourCycle: '25h', setup: 'later' }));
    expect(bad.user.prefs).toMatchObject({ uiPhone: 'l', hourCycle: 'h23', setup: 'tutorial' });
  });

  it('keeps the password reset prepared but off', async () => {
    const r = await t.client().post('/api/auth/password-reset', { email: 'personaana@example.com' });
    expect(r.statusCode).toBe(404);
    expect(codeOf(r)).toBe('feature-disabled');
  });
});
