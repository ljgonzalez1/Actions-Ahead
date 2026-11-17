import { MAIL_OUTBOX, MAIL_SETTINGS } from '@plan/config';
import type { AdminMessagePreview, AdminMessageSendResponse, AdminUser, MailOutboxResponse, MailSettingsView, MailTestResponse, SessionResponse } from '@plan/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { classifyMailFailure, describeMailError } from '../src/services/mailer.ts';
import { SecretBox } from '../src/services/mail/secrets.ts';
import { MailOutbox } from '../src/services/mail/outbox.ts';
import type { Mailer } from '../src/services/mailer.ts';
import { MailSettings } from '../src/services/mail/settings.ts';
import { sendAdminAlert } from '../src/wiring.ts';
import { ADMIN, ANA, codeOf, profile, quiet, SECRETS_KEY, startApp, type Client, type TestApp } from './helpers.ts';
import { decodedMail, sinkTransport, startSmtpSink, type SmtpSink } from './smtpSink.ts';

/**
 * REQ_MAIL_PANEL, REQ_MAIL_VERIFY, REQ_MAIL_ACCOUNTS, REQ_MAIL_MESSAGES, REQ_ADMIN_PROFILE
 * (alerts): e-mail is configured from the administration (has no SMTP settings in .env). Every
 * e-mail goes to a small SMTP server on this machine (no e-mail leaves the tests); a real SMTP2Go
 * account is NOT exercised here (not verified).
 */

let sink: SmtpSink;
let t: TestApp;
let admin: Client;
let clock = Date.now();
const now = () => clock;
const SMTP_PASSWORD = 'smtp-Secret-Pass-77';

const base = { enabled: true, host: 'mail.smtp2go.com', port: 2525, security: 'starttls' as const, authUser: 'plan-app', fromAddress: 'no-reply@plan.example.com', fromName: 'Test plan' };

async function settings(): Promise<MailSettingsView> {
  return admin.ok<MailSettingsView>(admin.get('/api/admin/mail'));
}

async function save(patch: Record<string, unknown> = {}): Promise<MailSettingsView> {
  const cur = await settings();
  return admin.ok<MailSettingsView>(admin.put('/api/admin/mail', { ...base, version: cur.version, ...patch }));
}

/** Save, test and verify: e-mail ready for users */
async function makeReady(patch: Record<string, unknown> = {}): Promise<MailSettingsView> {
  const v = await save({ password: SMTP_PASSWORD, ...patch });
  const before = sink.inbox.length;
  const test = await admin.ok<MailTestResponse>(admin.post('/api/admin/mail/test', { to: testAddress(), revision: v.revision }));
  expect(test.delivery.status).toBe('sent');
  const code = /\b(\d{6})\b/.exec(decodedMail(sink.inbox[before] ?? { auth: null, from: '', to: [], data: '' }))?.[1] ?? '';
  const ok = await admin.ok<MailSettingsView>(admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code }));
  expect(ok.status).toBe('ready');
  return ok;
}

/** A new address for every test of the settings (an address gets five e-mails a day at most) */
let testAddresses = 0;
const testAddress = () => `verificador${++testAddresses}@example.com`;

const mailsTo = (address: string) => sink.inbox.filter((m) => m.to.some((x) => x.includes(address)));
const lastCode = () => /\b(\d{6})\b/.exec(decodedMail(sink.inbox.at(-1) ?? { auth: null, from: '', to: [], data: '' }))?.[1] ?? '';

beforeAll(async () => {
  sink = await startSmtpSink();
  t = await startApp({ PUBLIC_APP_URL: 'https://plan.example.com', ALLOWED_HOSTS: 'localhost,plan.example.com' }, undefined, { transport: sinkTransport(sink), now });
  admin = await t.login(ADMIN);
  // The administrator's own address receives the requests and the alerts (REQ_ADMIN_PROFILE)
  await admin.ok(admin.put('/api/admin/profile', { email: 'jefa@example.com', firstNames: 'Marta' }));
});
afterAll(async () => {
  await t.close();
  await sink.close();
});
beforeEach(() => {
  sink.plan.length = 0;
});

describe('REQ_MAIL_PANEL · the mail settings of the administration', () => {
  it('start with the SMTP2Go defaults, off, and only the administrator reads or writes them', async () => {
    const fresh = await startApp();
    try {
      const a = await fresh.login(ADMIN);
      const v = await a.ok<MailSettingsView>(a.get('/api/admin/mail'));
      expect(v).toMatchObject({ enabled: false, host: 'mail.smtp2go.com', port: 2525, security: 'starttls', passwordSet: false, status: 'disabled', verified: false, secretsKey: true });
      const ana = await fresh.login(ANA);
      expect(codeOf(await ana.get('/api/admin/mail'))).toBe('forbidden');
      expect(codeOf(await ana.put('/api/admin/mail', { ...base, version: v.version }))).toBe('forbidden');
      expect((await fresh.client().get('/api/admin/mail')).statusCode).toBe(401);
    } finally {
      await fresh.close();
    }
  });

  it('validate every field when saving (edges of the port, TLS mode, sender) and keep the form on errors', async () => {
    const v = await settings();
    const bad = async (patch: Record<string, unknown>, field: string) => {
      const r = await admin.put('/api/admin/mail', { ...base, version: v.version, ...patch });
      expect(r.statusCode).toBe(422);
      expect(r.json()).toMatchObject({ error: { code: 'mail-invalid', params: { field } } });
    };
    await bad({ port: 0 }, 'port');
    await bad({ port: 65_536 }, 'port');
    await bad({ port: 25.5 }, 'port');
    await bad({ host: 'mail server.example' }, 'host');
    await bad({ host: '' }, 'host');
    // Without TLS only to a relay on this machine (the password would travel in clear)
    await bad({ security: 'none' }, 'security');
    await bad({ security: 'ssl' }, 'security');
    await bad({ fromAddress: 'is not an email' }, 'fromAddress');
    // Sending cannot be enabled without a sender, nor with a user and no password
    await bad({ fromAddress: '' }, 'fromAddress');
    await bad({ password: undefined }, 'password');
    // At the edges: ports 1 and 65535 are fine; «none» to localhost too
    expect((await admin.ok<MailSettingsView>(admin.put('/api/admin/mail', { ...base, version: v.version, enabled: false, port: 1 }))).port).toBe(1);
    const w = await settings();
    expect((await admin.ok<MailSettingsView>(admin.put('/api/admin/mail', { ...base, version: w.version, enabled: false, port: 65_535, host: 'localhost', security: 'none' }))).port).toBe(65_535);
  });

  it('store the password encrypted with a key outside the database, never send it back nor log it', async () => {
    const v = await save({ password: SMTP_PASSWORD });
    expect(v.passwordSet).toBe(true);
    expect(JSON.stringify(v)).not.toContain(SMTP_PASSWORD);
    const row = await t.db.kysely.selectFrom('mail_settings').selectAll().executeTakeFirstOrThrow();
    expect(row.auth_password_enc).toMatch(/^v1\./);
    expect(row.auth_password_enc).not.toContain(SMTP_PASSWORD);
    // Another key cannot read it: «locked», and nothing is sent to users with it
    const other = new MailSettings(t.db, new SecretBox('another-key-of-another-server-0123456789'), quiet, t.deps.audit);
    expect(other.statusOf(row)).toBe('locked');
    expect(() => other.smtpOf(row)).toThrow();
    const audit = await t.db.kysely.selectFrom('audit_log').select('detail').execute();
    expect(audit.map((a) => a.detail).join('\n')).not.toContain(SMTP_PASSWORD);
  });

  it('survive a restart (new services over the same database) and refuse a save made on an old version', async () => {
    const v = await save({ fromName: 'Plan after the restart' });
    const again = new MailSettings(t.db, new SecretBox(SECRETS_KEY), quiet, t.deps.audit);
    expect(await again.view()).toMatchObject({ fromName: 'Plan after the restart', passwordSet: true, revision: v.revision });
    // Two administrators: the second save, made on the version both read, is refused
    const first = await admin.put('/api/admin/mail', { ...base, version: v.version, fromName: 'One' });
    expect(first.statusCode).toBe(200);
    const second = await admin.put('/api/admin/mail', { ...base, version: v.version, fromName: 'Two' });
    expect(second.statusCode).toBe(409);
    expect(codeOf(second)).toBe('mail-conflict');
    expect((await settings()).fromName).toBe('One');
  });

  it('refuse to store a password without a key for secrets (SECRETS_KEY), but keep the rest', async () => {
    const keyless = await startApp({ SECRETS_KEY: '' });
    try {
      const a = await keyless.login(ADMIN);
      const v = await a.ok<MailSettingsView>(a.get('/api/admin/mail'));
      expect(v.secretsKey).toBe(false);
      const r = await a.put('/api/admin/mail', { ...base, version: v.version, password: 'x-password' });
      expect(r.statusCode).toBe(503);
      expect(codeOf(r)).toBe('mail-secrets');
      // A server without a user (a relay that needs no password) can still be set
      const ok = await a.ok<MailSettingsView>(a.put('/api/admin/mail', { ...base, version: v.version, authUser: '', enabled: false }));
      expect(ok.passwordSet).toBe(false);
    } finally {
      await keyless.close();
    }
  });
});

describe('REQ_MAIL_VERIFY · separate Save and Test, a code bound to the revision', () => {
  it('saving does not verify: nothing is sent and no account can be requested until the code of a test is entered', async () => {
    const v = await save({ password: SMTP_PASSWORD, fromName: 'Unverified plan' });
    expect(v).toMatchObject({ status: 'unverified', verified: false });
    const before = sink.inbox.length;
    const c = t.client('10.9.1.1');
    t.deps.accounts.forgetRegistrationCache();
    // The sign-in page does not offer the form, and the API refuses a request sent anyway
    expect((await c.ok<{ registration: boolean }>(c.get('/api/config'))).registration).toBe(false);
    expect(codeOf(await c.post('/api/auth/register', { ...profile(31), username: 'blocked', password: 'Bloc-p4ss-w0rd', locale: 'es_CL' }))).toBe('registration-closed');
    await t.deps.outbox.settle();
    expect(sink.inbox.length).toBe(before);
    expect(await t.db.kysely.selectFrom('users').select('id').where('username', '=', 'blocked').executeTakeFirst()).toBeUndefined();
  });

  it('a test sends a code (only its hash is kept) to the address typed; a wrong code counts, the right one verifies', async () => {
    const v = await save();
    const before = sink.inbox.length;
    const test = await admin.ok<MailTestResponse>(admin.post('/api/admin/mail/test', { to: 'pruebas@example.com', revision: v.revision }));
    expect(test.delivery.status).toBe('sent');
    expect(test.attempt.attemptsLeft).toBe(MAIL_SETTINGS.code.attemptsMax);
    const msg = sink.inbox[before];
    expect(msg?.to).toEqual(['<pruebas@example.com>']);
    // Sent from the no-reply sender, signed in with the user and password of the panel
    expect(msg?.from).toContain('no-reply@plan.example.com');
    expect(msg?.auth).toBe(`plan-app:${SMTP_PASSWORD}`);
    const code = lastCode();
    expect(code).toMatch(/^\d{6}$/);
    // The code is never stored: not in the tests table, not in the outbox
    const stored = JSON.stringify([await t.db.kysely.selectFrom('mail_tests').selectAll().execute(), await t.db.kysely.selectFrom('mail_outbox').selectAll().execute()]);
    expect(stored).not.toContain(code);
    const wrong = code === '000000' ? '111111' : '000000';
    const w = await admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code: wrong });
    expect(w.json()).toMatchObject({ error: { code: 'mail-code-wrong', params: { n: MAIL_SETTINGS.code.attemptsMax - 1 } } });
    expect((await settings()).status).toBe('unverified');
    const ok = await admin.ok<MailSettingsView>(admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code }));
    expect(ok).toMatchObject({ status: 'ready', verified: true, verifiedTo: 'pruebas@example.com' });
    // Used once
    expect(codeOf(await admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code }))).toBe('mail-code-used');
  });

  it('a change of the sender between the test and the code invalidates the code and the verification', async () => {
    const v = await makeReady();
    const test = await admin.ok<MailTestResponse>(admin.post('/api/admin/mail/test', { to: testAddress(), revision: v.revision }));
    const code = lastCode();
    const changed = await save({ fromAddress: 'noreply@otro.example.com' });
    expect(changed).toMatchObject({ status: 'unverified', verified: false, revision: v.revision + 1 });
    expect(codeOf(await admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code }))).toBe('mail-code-stale');
    // A test of a revision the panel no longer shows is refused
    expect(codeOf(await admin.post('/api/admin/mail/test', { to: testAddress(), revision: v.revision }))).toBe('mail-conflict');
    // Turning sending off and on again does not need a new verification (it is not SMTP data)
    const ready = await makeReady();
    const off = await save({ enabled: false });
    expect(off.status).toBe('disabled');
    expect((await save({ enabled: true })).status).toBe('ready');
    expect((await settings()).revision).toBe(ready.revision);
  });

  it('an expired code and too many wrong codes do not verify', async () => {
    const v = await save({ fromName: 'Codes plan' });
    const test = await admin.ok<MailTestResponse>(admin.post('/api/admin/mail/test', { to: testAddress(), revision: v.revision }));
    const code = lastCode();
    const wrong = code === '123456' ? '654321' : '123456';
    for (let i = 1; i < MAIL_SETTINGS.code.attemptsMax; i++) expect(codeOf(await admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code: wrong }))).toBe('mail-code-wrong');
    expect(codeOf(await admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code: wrong }))).toBe('mail-code-wrong');
    // The limit is reached: not even the right code works now
    expect(codeOf(await admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code }))).toBe('mail-code-attempts');
    const t2 = await admin.ok<MailTestResponse>(admin.post('/api/admin/mail/test', { to: testAddress(), revision: v.revision }));
    const code2 = lastCode();
    clock += MAIL_SETTINGS.code.ttlMs + 1;
    try {
      expect(codeOf(await admin.post('/api/admin/mail/verify', { attemptId: t2.attempt.attemptId, code: code2 }))).toBe('mail-code-expired');
    } finally {
      clock = Date.now();
    }
    expect((await settings()).verified).toBe(false);
  });

  it('a test runs while sending is off or unverified, and its failure is told with an actionable error (no password)', async () => {
    const v = await save({ enabled: false, password: SMTP_PASSWORD, fromName: 'Plan switched off' });
    sink.plan.push('definitive');
    const r = await admin.ok<MailTestResponse>(admin.post('/api/admin/mail/test', { to: testAddress(), revision: v.revision }));
    expect(r.delivery).toMatchObject({ status: 'failed', errorKind: 'definitive' });
    expect(r.delivery.error).toMatch(/554/);
    expect(r.delivery.error).not.toContain(SMTP_PASSWORD);
  });
});

describe('REQ_MAIL_ACCOUNTS · e-mails of requests and approvals, from the outbox', () => {
  let carlaId = 0;

  it('a request sends «we received it» to the person and the request to the administrator’s own address, once', async () => {
    await makeReady();
    const before = sink.inbox.length;
    const c = t.client('10.9.0.1');
    const r = await c.post('/api/auth/register', { ...profile(21, { firstNames: "Carla D'Ángelo" }), username: 'carla', password: 'Carla-p4ss-w0rd', locale: 'en_US' });
    expect(r.statusCode).toBe(202);
    await t.deps.outbox.settle();
    const toCarla = mailsTo('persona21@example.com');
    const toBoss = sink.inbox.slice(before).filter((m) => m.to.some((x) => x.includes('jefa@example.com')));
    expect(toCarla).toHaveLength(1);
    expect(toBoss).toHaveLength(1);
    const text = decodedMail(toCarla[0] as NonNullable<(typeof toCarla)[0]>);
    expect(text).toContain('We received your request');
    expect(text).toContain('«carla»');
    // What the person wrote is escaped in the HTML (and as written in the text part)
    expect(text).toContain('Hello Carla D&#39;Ángelo,');
    expect(text).toContain("Hello Carla D'Ángelo,");
    expect(toCarla[0]?.from).toContain('no-reply@plan.example.com');
    // No password, ever
    expect(sink.inbox.map(decodedMail).join('\n')).not.toContain('Carla-p4ss-w0rd');
    const users = await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'));
    carlaId = users.users.find((u) => u.username === 'carla')?.id ?? 0;
    expect(carlaId).toBeGreaterThan(0);
  });

  it('the approval sends one e-mail with the link to sign in; approving again sends nothing', async () => {
    const before = sink.inbox.length;
    await admin.ok(admin.post(`/api/admin/users/${carlaId}/approve`, {}));
    await admin.ok(admin.post(`/api/admin/users/${carlaId}/approve`, {}));
    await t.deps.outbox.settle();
    const m = sink.inbox.slice(before).filter((x) => x.to.some((y) => y.includes('persona21@example.com')));
    expect(m).toHaveLength(1);
    const text = decodedMail(m[0] as NonNullable<(typeof m)[0]>);
    expect(text).toContain('approved your account');
    expect(text).toContain('https://plan.example.com');
    const rows = await t.db.kysely.selectFrom('mail_outbox').select('id').where('dedupe_key', 'like', 'approved:%').execute();
    expect(rows).toHaveLength(1);
  });

  it('a passing failure of the mail server is retried with backoff; the account keeps its state', async () => {
    sink.plan.push('transient');
    const before = sink.inbox.length;
    const c = t.client('10.9.0.2');
    await c.ok(c.post('/api/auth/register', { ...profile(22), username: 'reintento', password: 'Reint-p4ss-w0rd', locale: 'pt_BR' }));
    await t.deps.outbox.settle();
    const row = await t.db.kysely.selectFrom('mail_outbox').selectAll().where('dedupe_key', 'like', 'request-received:%').where('to_key', '=', 'persona22@example.com').executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'pending', attempts: 1, error_kind: 'transient' });
    expect(Date.parse(row.next_attempt_at)).toBeGreaterThan(clock);
    expect(Date.parse(row.next_attempt_at) - clock).toBeLessThanOrEqual(MAIL_OUTBOX.retryBaseMs);
    // The request exists whatever happens to its e-mail
    expect(await t.db.kysely.selectFrom('users').select('status').where('username', '=', 'reintento').executeTakeFirst()).toEqual({ status: 'pending' });
    clock += MAIL_OUTBOX.retryBaseMs + 1;
    try {
      await t.deps.outbox.drain();
    } finally {
      clock = Date.now();
    }
    const after = await t.db.kysely.selectFrom('mail_outbox').select(['status', 'attempts']).where('id', '=', row.id).executeTakeFirstOrThrow();
    expect(after).toEqual({ status: 'sent', attempts: 2 });
    expect(mailsTo('persona22@example.com').length).toBe(1);
    expect(sink.inbox.length).toBeGreaterThan(before);
  });

  it('a connection lost after the data is «ambiguous» (never retried by itself); a refusal is «failed»; both can be sent again', async () => {
    sink.plan.push('drop');
    const c = t.client('10.9.0.3');
    await c.ok(c.post('/api/auth/register', { ...profile(23), username: 'ambigua', password: 'Ambig-p4ss-w0rd', locale: 'en_US' }));
    await t.deps.outbox.settle();
    const amb = await t.db.kysely.selectFrom('mail_outbox').selectAll().where('to_key', '=', 'persona23@example.com').executeTakeFirstOrThrow();
    expect(amb).toMatchObject({ status: 'ambiguous', error_kind: 'ambiguous', attempts: 1 });
    clock += MAIL_OUTBOX.retryMaxMs * 2;
    try {
      await t.deps.outbox.drain();
    } finally {
      clock = Date.now();
    }
    expect((await t.db.kysely.selectFrom('mail_outbox').select('status').where('id', '=', amb.id).executeTakeFirstOrThrow()).status).toBe('ambiguous');
    expect(mailsTo('persona23@example.com')).toHaveLength(0);
    // The administration sends it again (one more attempt of the same logical e-mail)
    const list = await admin.ok<MailOutboxResponse>(admin.get('/api/admin/mail/outbox'));
    expect(list.entries.find((e) => e.id === Number(amb.id))).toMatchObject({ status: 'ambiguous', errorKind: 'ambiguous' });
    await admin.ok(admin.post(`/api/admin/mail/outbox/${amb.id}/retry`, {}));
    await t.deps.outbox.settle();
    expect(mailsTo('persona23@example.com')).toHaveLength(1);
    // A definitive refusal stops at once
    sink.plan.push('definitive');
    await c.ok(c.post('/api/auth/register', { ...profile(24), username: 'rechazada', password: 'Rech-p4ss-w0rd', locale: 'fr_CA' }));
    await t.deps.outbox.settle();
    expect(await t.db.kysely.selectFrom('mail_outbox').select(['status', 'error_kind', 'attempts']).where('to_key', '=', 'persona24@example.com').executeTakeFirstOrThrow()).toEqual({ status: 'failed', error_kind: 'definitive', attempts: 1 });
  });

  it('an address gets at most five e-mails a day , counted in the database', async () => {
    const addr = 'limite@example.com';
    for (let i = 0; i < MAIL_OUTBOX.perAddressPerDay + 1; i++) {
      await t.deps.outbox.enqueue(t.db.kysely, { dedupeKey: `limit-test:${i}`, kind: 'alert', to: i % 2 ? addr.toUpperCase() : addr, locale: null, gate: 'users', message: { subject: 'Limit', text: 'x', html: '<p>x</p>' } });
    }
    t.deps.outbox.kick();
    await t.deps.outbox.settle();
    const rows = await t.db.kysely.selectFrom('mail_outbox').select('status').where('to_key', '=', addr).execute();
    expect(rows.filter((r) => r.status === 'sent')).toHaveLength(MAIL_OUTBOX.perAddressPerDay);
    expect(rows.filter((r) => r.status === 'limited')).toHaveLength(1);
  });

  it('a subject never adds headers', async () => {
    const q = await t.deps.outbox.enqueue(t.db.kysely, { dedupeKey: 'header-test', kind: 'alert', to: 'cabecera@example.com', locale: null, gate: 'users', message: { subject: 'Test\r\nBcc: evil@example.com', text: 'hola', html: '<p>hola</p>' } });
    expect((await t.deps.outbox.deliverNow(q.id)).status).toBe('sent');
    const m = sink.inbox.at(-1);
    expect(m?.to).toEqual(['<cabecera@example.com>']);
    expect(m?.data).not.toMatch(/^Bcc:/im);
  });

  it('sending turned off: the form to ask for an account disappears and the API refuses it', async () => {
    await save({ enabled: false });
    t.deps.accounts.forgetRegistrationCache();
    const before = sink.inbox.length;
    const c = t.client('10.9.0.4');
    expect((await c.ok<{ registration: boolean }>(c.get('/api/config'))).registration).toBe(false);
    expect(codeOf(await c.post('/api/auth/register', { ...profile(25), username: 'switchedoff', password: 'Swit-p4ss-w0rd' }))).toBe('registration-closed');
    await t.deps.outbox.settle();
    expect(sink.inbox.length).toBe(before);
    await save({ enabled: true });
  });
});

describe('REQ_MAIL_MESSAGES · messages of the administrator to a user', () => {
  let anaId = 0;
  beforeAll(async () => {
    anaId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    await t.db.kysely.updateTable('users').set({ email: 'ana@example.com', email_key: 'ana@example.com', first_names: 'Ana', locale: 'en_US' }).where('id', '=', anaId).execute();
    t.deps.accounts.forget(anaId);
  });

  it('shows the recipient before sending and the result after; a double send with the same id sends once', async () => {
    const v = await makeReady({ fromName: 'Messages plan' });
    const p = await admin.ok<AdminMessagePreview>(admin.post('/api/admin/mail/messages/preview', { userId: anaId, subject: 'Hello Ana', body: 'First paragraph.\n\nSecond paragraph with <b>tags</b>.' }));
    expect(p).toMatchObject({ recipient: { id: anaId, username: ANA.username, email: 'ana@example.com' }, ready: true, mailRevision: v.revision, subject: 'Hello Ana' });
    expect(p.text).toContain('Second paragraph');
    const body = { userId: anaId, subject: 'Hello Ana', body: 'First paragraph.\n\nSecond paragraph with <b>tags</b>.', opId: 'msg-0001-abcdef', expectedEmail: 'ana@example.com', expectedRevision: v.revision };
    const before = mailsTo('ana@example.com').length;
    const [a, b] = await Promise.all([admin.ok<AdminMessageSendResponse>(admin.post('/api/admin/mail/messages', body)), admin.ok<AdminMessageSendResponse>(admin.post('/api/admin/mail/messages', body))]);
    await t.deps.outbox.settle();
    expect(a.entryId).toBe(b.entryId);
    expect(mailsTo('ana@example.com').length).toBe(before + 1);
    const text = decodedMail(mailsTo('ana@example.com').at(-1) as NonNullable<ReturnType<typeof mailsTo>[0]>);
    expect(text).toContain('&lt;b&gt;tags&lt;/b&gt;');
    expect(text).toContain('administrator of Messages plan');
    // The same id with another message is refused (never a second e-mail under one id)
    expect((await admin.post('/api/admin/mail/messages', { ...body, subject: 'Another matter' })).statusCode).toBe(409);
  });

  it('stops when the recipient or the settings changed after the preview, when sending is off, and tells a provider failure', async () => {
    const v = await settings();
    const body = { userId: anaId, subject: 'Notice', body: 'Text', expectedEmail: 'otra@example.com', expectedRevision: v.revision };
    expect(codeOf(await admin.post('/api/admin/mail/messages', { ...body, opId: 'msg-0002-abcdef' }))).toBe('mail-recipient-changed');
    expect(codeOf(await admin.post('/api/admin/mail/messages', { ...body, expectedEmail: 'ana@example.com', expectedRevision: v.revision - 1, opId: 'msg-0003-abcdef' }))).toBe('mail-config-changed');
    sink.plan.push('definitive');
    const failed = await admin.ok<AdminMessageSendResponse>(admin.post('/api/admin/mail/messages', { ...body, expectedEmail: 'ana@example.com', opId: 'msg-0004-abcdef' }));
    expect(failed.delivery).toMatchObject({ status: 'failed', errorKind: 'definitive' });
    expect(failed.delivery.error).not.toContain(SMTP_PASSWORD);
    const off = await save({ enabled: false });
    expect(codeOf(await admin.post('/api/admin/mail/messages', { ...body, expectedEmail: 'ana@example.com', expectedRevision: off.revision, opId: 'msg-0005-abcdef' }))).toBe('mail-disabled');
    await save({ enabled: true });
    // Only the administrator; never to the administrator itself; fields checked
    const ana = await t.login(ANA);
    expect(codeOf(await ana.post('/api/admin/mail/messages/preview', { userId: anaId, subject: 's', body: 'b' }))).toBe('forbidden');
    const adminId = (await t.deps.accounts.byUsername(ADMIN.username))?.id ?? 0;
    expect(codeOf(await admin.post('/api/admin/mail/messages/preview', { userId: adminId, subject: 's', body: 'b' }))).toBe('user-not-found');
    expect(codeOf(await admin.post('/api/admin/mail/messages/preview', { userId: anaId, subject: '', body: 'b' }))).toBe('mail-message-invalid');
  });
});

describe('REQ_ADMIN_PROFILE · alerts to the administrator’s own address', () => {
  it('go to the address saved in the profile, once per key, and only when e-mail is ready', async () => {
    await makeReady({ fromName: 'Alerts plan' });
    await admin.ok<SessionResponse>(admin.put('/api/admin/profile', { email: 'nueva-jefa@example.com' }));
    const first = await sendAdminAlert(t.deps, 'backup-stuck:2026-11-09T00', { subject: 'Backup stopped', text: 'The backup takes 6 hours stopped.' });
    const again = await sendAdminAlert(t.deps, 'backup-stuck:2026-11-09T00', { subject: 'Backup stopped', text: 'Again' });
    await t.deps.outbox.settle();
    expect(first).toEqual({ queued: true, reason: 'queued' });
    expect(again).toEqual({ queued: false, reason: 'duplicate' });
    expect(mailsTo('nueva-jefa@example.com')).toHaveLength(1);
    expect(decodedMail(mailsTo('nueva-jefa@example.com')[0] as NonNullable<ReturnType<typeof mailsTo>[0]>)).toContain('Backup stopped');
    await save({ enabled: false });
    expect(await sendAdminAlert(t.deps, 'backup-stuck:other', { subject: 's', text: 't' })).toEqual({ queued: false, reason: 'not-ready' });
    await save({ enabled: true });
  });
});

describe('the outbox: one e-mail per claim, and a bounded wait for the result', () => {
  const message = { subject: 'Notice', text: 'hola', html: '<p>hola</p>' };
  const okMailer = { send: async () => ({ ok: true as const, id: 'local' }) } as unknown as Mailer;

  it('a run claims one row at a time: the rows after its limit stay pending, without a lease running', async () => {
    const outbox = new MailOutbox(t.db, t.deps.mailSettings, okMailer, quiet);
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) ids.push((await outbox.enqueue(t.db.kysely, { dedupeKey: `one-per-claim:${i}`, kind: 'alert', to: `uno${i}@example.com`, locale: null, gate: 'admin', message })).id);
    expect(await outbox.drain(1)).toBe(1);
    const mine = await t.db.kysely.selectFrom('mail_outbox').select(['status', 'lease_until']).where('id', 'in', ids).execute();
    // (an older e-mail may have been the one due first)
    expect(mine.filter((r) => r.status === 'pending').length).toBeGreaterThanOrEqual(2);
    expect(mine.some((r) => r.status === 'sending')).toBe(false);
    expect(mine.filter((r) => r.status === 'pending').every((r) => r.lease_until === null)).toBe(true);
    // The next runs send the rest
    await outbox.drain();
    await outbox.drain();
    expect((await t.db.kysely.selectFrom('mail_outbox').select('status').where('id', 'in', ids).execute()).map((r) => r.status)).toEqual(['sent', 'sent', 'sent']);
  });

  it('«send now» answers within its wait even while an e-mail held for a retry waits (MAIL_WAIT)', async () => {
    let holding = true;
    let release: () => void = () => undefined;
    const sleep = (): Promise<void> => (holding ? new Promise<void>((ok) => (release = ok)) : Promise.resolve());
    const mailer = { send: async (_cfg: unknown, msg: { to: string }) => (msg.to === 'retenido@example.com' ? { ok: false as const, kind: 'transient' as const, error: 'busy' } : { ok: true as const, id: 'local' }) } as unknown as Mailer;
    const outbox = new MailOutbox(t.db, t.deps.mailSettings, mailer, quiet, Date.now, Math.random, sleep);
    // An e-mail with a secret, held by this instance: after a passing failure it waits for its retry
    await outbox.enqueue(t.db.kysely, { dedupeKey: 'held-for-retry', kind: 'alert', to: 'retenido@example.com', locale: null, gate: 'admin', secret: '424242', message: { subject: 'Code {{secret}}', text: '{{secret}}', html: '<p>{{secret}}</p>' } });
    const q = await outbox.enqueue(t.db.kysely, { dedupeKey: 'send-now-bounded', kind: 'alert', to: 'pronto@example.com', locale: null, gate: 'admin', message });
    const started = Date.now();
    const d = await outbox.deliverNow(q.id, 400);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(d.status).toBe('sent');
    // The held one goes on by itself (here: its retries run out)
    holding = false;
    release();
    await outbox.settle();
    expect((await t.db.kysely.selectFrom('mail_outbox').select('status').where('dedupe_key', '=', 'held-for-retry').executeTakeFirstOrThrow()).status).toBe('failed');
  });
});

describe('classification of SMTP failures', () => {
  it.each([
    [{ responseCode: 554 }, false, 'definitive'],
    [{ responseCode: 500 }, true, 'definitive'],
    [{ responseCode: 499 }, false, 'transient'],
    [{ responseCode: 451 }, true, 'transient'],
    [{ code: 'ECONNECTION' }, false, 'transient'],
    [{ code: 'ETIMEDOUT' }, false, 'transient'],
    [{ code: 'ECONNECTION' }, true, 'ambiguous'],
    [{ code: 'ETIMEDOUT', command: 'CONN' }, true, 'ambiguous'],
    [{ code: 'EAUTH' }, false, 'definitive'],
    [{ code: 'EENVELOPE' }, false, 'definitive'],
    [{}, false, 'transient'],
  ] as const)('%o (data accepted: %s) → %s', (err, accepted, kind) => {
    expect(classifyMailFailure(err, accepted)).toBe(kind);
  });

  it('error texts never carry the password', () => {
    expect(describeMailError({ code: 'EAUTH', responseCode: 535, message: `Invalid login: ${SMTP_PASSWORD}` }, [SMTP_PASSWORD])).toBe('EAUTH 535 Invalid login: ***');
  });
});
