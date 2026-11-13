import { MAIL } from '@plan/config';
import type { AdminMailReceipt, AdminMailStatus, PublicConfig } from '@plan/core';
import { createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.ts';
import { Mailer } from '../src/services/mailer.ts';
import { SmtpSettings } from '../src/services/smtpSettings.ts';
import { ADMIN, ANA, profile, quiet, startApp, type Client, type TestApp } from './helpers.ts';

/**
 * APP_SMTP_CONFIG, APP_CORREOS: the e-mails about accounts, sent to a small SMTP server on this
 * machine that keeps what it receives. These tests configure the service through administration.
 */

interface Received {
  auth: string | null;
  from: string;
  to: string[];
  data: string;
}

/** An SMTP server that accepts everything (EHLO, AUTH PLAIN/LOGIN, MAIL, RCPT, DATA) */
function smtpSink(): Promise<{ port: number; inbox: Received[]; server: Server; fail: { next: number } }> {
  const inbox: Received[] = [];
  const fail = { next: 0 };
  const server = createServer((sock: Socket) => {
    let mail: Received = { auth: null, from: '', to: [], data: '' };
    let inData = false;
    let buf = '';
    let loginStep = 0;
    const say = (s: string) => sock.write(`${s}\r\n`);
    say('220 sink.test ESMTP');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          mail.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          if (fail.next > 0) {
            fail.next--;
            say('451 4.3.0 Try again later');
          } else {
            inbox.push(mail);
            say('250 2.0.0 OK queued as sink1');
          }
          mail = { auth: mail.auth, from: '', to: [], data: '' };
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const up = line.toUpperCase();
        if (loginStep === 1) {
          mail.auth = Buffer.from(line, 'base64').toString('utf8');
          loginStep = 2;
          say('334 UGFzc3dvcmQ6');
        } else if (loginStep === 2) {
          mail.auth += `:${Buffer.from(line, 'base64').toString('utf8')}`;
          loginStep = 0;
          say('235 2.7.0 Authentication successful');
        } else if (up.startsWith('EHLO') || up.startsWith('HELO')) say('250-sink.test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME');
        else if (up.startsWith('AUTH PLAIN')) {
          const parts = Buffer.from(line.slice(11).trim(), 'base64').toString('utf8').split('\u0000');
          mail.auth = `${parts[1] ?? ''}:${parts[2] ?? ''}`;
          say('235 2.7.0 Authentication successful');
        } else if (up.startsWith('AUTH LOGIN')) {
          loginStep = 1;
          say('334 VXNlcm5hbWU6');
        } else if (up.startsWith('MAIL FROM')) {
          mail.from = line.slice(10).trim();
          say('250 OK');
        } else if (up.startsWith('RCPT TO')) {
          mail.to.push(line.slice(8).trim());
          say('250 OK');
        } else if (up === 'DATA') {
          inData = true;
          say('354 End data with <CR><LF>.<CR><LF>');
        } else if (up === 'QUIT') {
          say('221 Bye');
          sock.end();
        } else if (up === 'RSET' || up === 'NOOP') say('250 OK');
        else say('502 Command not implemented');
      }
    });
    sock.on('error', () => undefined);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as { port: number }).port, inbox, server, fail })));
}

/** The text of a message, its quoted-printable soft breaks joined */
const plain = (r: Received) => r.data.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
/** UTF-8 of the quoted-printable bodies, decoded */
const decoded = (r: Received) => Buffer.from(plain(r), 'latin1').toString('utf8');

let sink: Awaited<ReturnType<typeof smtpSink>>;
let t: TestApp;
let mailer: Mailer;
const settingsKey = 'a'.repeat(64);

async function saveSettings(admin: Client, patch: Record<string, unknown> = {}): Promise<AdminMailStatus> {
  const status = await admin.ok<AdminMailStatus>(admin.get('/api/admin/mail'));
  return admin.ok(admin.put('/api/admin/mail', {
    revision: status.revision, enabled: true, authenticate: true, host: '127.0.0.1', port: sink.port, security: 'none',
    username: 'smtp-user', password: 'smtp-secret', from: 'plan@example.com', fromName: 'Plan de prueba', ...patch,
  }));
}

async function sendCode(admin: Client, revision: string | null) {
  const { attempt } = await admin.ok<{ attempt: string }>(admin.post('/api/admin/mail/test', { revision, to: 'verification@example.com' }));
  const code = decoded(sink.inbox.at(-1)!).match(/Your verification code is (\d{6})\./)?.[1];
  expect(code).toBeTruthy();
  return { revision, attempt, code: code! };
}

beforeAll(async () => {
  sink = await smtpSink();
  t = await startApp({ REGISTRATION_ENABLED: 'true', PUBLIC_URL: 'https://plan.example.com', SMTP_SETTINGS_KEY: settingsKey });
  const cfg = { host: '127.0.0.1', port: sink.port, security: 'none' as const, username: 'smtp-user', password: 'smtp-secret', from: 'plan@example.com', fromName: 'Plan de prueba' };
  mailer = new Mailer(cfg, quiet, Mailer.transportOf(cfg));
  const admin = await t.login(ADMIN);
  await admin.ok(admin.put('/api/me/profile', { email: 'jefa@example.com' }));
  const saved = await saveSettings(admin);
  expect(saved.verifiedAt).toBeNull();
  const guest = t.client();
  const before = await guest.ok<PublicConfig>(guest.get('/api/config'));
  expect(before.passwordReset).toBe(false);
  await admin.ok(admin.post('/api/admin/mail/verify', await sendCode(admin, saved.revision)));
  expect(await t.deps.smtp.enabled()).toBe(true);
});
afterAll(async () => {
  await t.deps.mailOutbox.settle();
  await t.close();
  sink.server.close();
});

describe('SMTP settings protection', () => {
  const base = { NODE_ENV: 'test', ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'Boss-pass-1234', JWT_SECRET: 'test-session-secret-0123456789-abcdefghijklmnopq', DATA_DIR: '/tmp', IP_COUNTRY_FILE: '' };
  it('validates the external key without exposing it', () => {
    expect(loadConfig(base as NodeJS.ProcessEnv).smtpSettingsKey).toBeNull();
    expect(loadConfig({ ...base, SMTP_SETTINGS_KEY: settingsKey }).smtpSettingsKey).toBe(settingsKey);
    expect(() => loadConfig({ ...base, SMTP_SETTINGS_KEY: 'secret' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SMTP_SETTINGS_KEY: 'secret' })).not.toThrow(/secret/);
  });

  it('only returns non-secret fields and persists the verified revision for another replica', async () => {
    const admin = await t.login(ADMIN);
    const status = await admin.ok<AdminMailStatus>(admin.get('/api/admin/mail'));
    expect(status.verifiedAt).toBeTruthy();
    expect(JSON.stringify(status)).not.toMatch(/smtp-secret|smtp-user/);
    const row = await t.db.kysely.selectFrom('app_settings').select('value').where('key', '=', 'smtp_settings_v1').executeTakeFirstOrThrow();
    expect(row.value).not.toMatch(/smtp-secret|smtp-user/);
    expect(await new SmtpSettings(t.db, t.cfg, quiet).enabled()).toBe(true);
    expect(await new SmtpSettings(t.db, { ...t.cfg, smtpSettingsKey: 'b'.repeat(64) }, quiet).enabled()).toBe(false);
    expect((await (await t.login(ANA)).get('/api/admin/mail')).statusCode).toBe(403);
  });

  it('rejects invalid SMTP parameters and checks each verification attempt against the current revision', async () => {
    const admin = await t.login(ADMIN);
    const previous = await admin.ok<AdminMailStatus>(admin.get('/api/admin/mail'));
    expect((await admin.put('/api/admin/mail', { ...previous.settings, revision: previous.revision, host: 'outside.example', security: 'none' })).statusCode).toBe(400);
    expect((await admin.put('/api/admin/mail', { ...previous.settings, revision: previous.revision, from: 'invalid' })).statusCode).toBe(400);
    const pending = await saveSettings(admin, { fromName: 'Changed sender' });
    expect(pending.verifiedAt).toBeNull();
    expect((await t.client().post('/api/auth/password-reset', { email: 'unknown@example.com' })).statusCode).toBe(404);
    const attempt = await sendCode(admin, pending.revision);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
    try {
      expect((await admin.post('/api/admin/mail/verify', attempt)).statusCode).toBe(400);
    } finally {
      clock.mockRestore();
    }
    const disabled = await saveSettings(admin, { enabled: false });
    expect((await admin.post('/api/admin/mail/verify', attempt)).statusCode).toBe(400);
    const current = await sendCode(admin, disabled.revision);
    const wrong = current.code === '000000' ? '000001' : '000000';
    for (let tries = 0; tries < 5; tries++) expect((await admin.post('/api/admin/mail/verify', { ...current, code: wrong })).statusCode).toBe(400);
    expect((await admin.post('/api/admin/mail/verify', current)).statusCode).toBe(400);
    expect(await t.deps.smtp.enabled()).toBe(false);
    const standby = await saveSettings(admin, { enabled: false, fromName: 'Fresh sender' });
    const correct = await sendCode(admin, standby.revision);
    await admin.ok(admin.post('/api/admin/mail/verify', correct));
    expect((await admin.post('/api/admin/mail/verify', correct)).statusCode).toBe(400);
    expect(await t.deps.smtp.enabled()).toBe(false);
    expect((await saveSettings(admin, { fromName: 'Fresh sender' })).verifiedAt).toBeTruthy();
    expect(await t.deps.smtp.enabled()).toBe(true);
  });
});

describe('account e-mails', () => {
  it('tell whoever asked that the request arrived, and tell the administrator', async () => {
    const c = t.client('10.9.0.1');
    const r = await c.post('/api/auth/register', { ...profile(21, { firstNames: "Carla D'Ángelo" }), username: 'carla', password: 'Carla-p4ss-w0rd', locale: 'es_CL' });
    expect(r.statusCode).toBeLessThan(300);
    await t.deps.mailOutbox.settle();
    const toCarla = sink.inbox.find((m) => m.to.some((x) => x.includes('persona21@example.com')));
    const toBoss = sink.inbox.find((m) => m.to.some((x) => x.includes('jefa@example.com')));
    expect(toCarla?.auth).toBe('smtp-user:smtp-secret');
    expect(toCarla?.from).toContain('plan@example.com');
    const text = toCarla ? decoded(toCarla) : '';
    expect(text).toContain('Recibimos tu solicitud');
    expect(text).toContain('«carla»');
    // What the person wrote is escaped in the HTML (and as written in the text part)
    expect(text).toContain('Hola, Carla D&#39;Ángelo:');
    expect(text).toContain("Hola, Carla D'Ángelo:");
    expect(toBoss && decoded(toBoss)).toContain('carla');
    // No password, ever
    expect(sink.inbox.map(decoded).join('\n')).not.toContain('Carla-p4ss-w0rd');
  });

  it('tell the person when the administrator approves the request, with a link to sign in', async () => {
    const admin = await t.login(ADMIN);
    const users = await admin.ok<{ users: Array<{ id: number; username: string }> }>(admin.get('/api/admin/users'));
    const id = users.users.find((u) => u.username === 'carla')?.id ?? 0;
    const before = sink.inbox.length;
    await Promise.all([admin.ok(admin.post(`/api/admin/users/${id}/approve`, {})), admin.ok(admin.post(`/api/admin/users/${id}/approve`, {}))]);
    await t.deps.mailOutbox.settle();
    const m = sink.inbox.slice(before).find((x) => x.to.some((y) => y.includes('persona21@example.com')));
    expect(sink.inbox.slice(before).filter((x) => x.to.some((y) => y.includes('persona21@example.com')))).toHaveLength(1);
    const text = m ? decoded(m) : '';
    expect(text).toContain('aprobó tu cuenta');
    expect(text).toContain('https://plan.example.com');
  });

  it('tell someone the administrator made an account for, in the administrator’s language, without the password', async () => {
    const admin = await t.login(ADMIN);
    const before = sink.inbox.length;
    await admin.ok(admin.post('/api/admin/users', { username: 'dario', password: 'Dario-p4ss-w0rd', ...profile(22), mailLocale: 'pt_BR' }));
    await t.deps.mailOutbox.settle();
    const m = sink.inbox.slice(before).find((x) => x.to.some((y) => y.includes('persona22@example.com')));
    const text = m ? decoded(m) : '';
    expect(text).toContain('criou para você a conta');
    expect(text).not.toContain('Dario-p4ss-w0rd');
    // Without an e-mail address nothing is sent
    const n = sink.inbox.length;
    await admin.ok(admin.post('/api/admin/users', { username: 'ema', password: 'Ema-p4ss-w0rd' }));
    await t.deps.mailOutbox.settle();
    expect(sink.inbox.length).toBe(n);
  });

  it('try again after a passing failure, and stop at the daily limit of an address', async () => {
    sink.fail.next = 1;
    const before = sink.inbox.length;
    const r = await mailer.deliver({ to: 'retry@example.com', subject: 'Prueba\r\nBcc: evil@example.com', text: 'hola', html: '<p>hola</p>' }, 'test');
    expect(r.ok).toBe(true);
    expect(sink.inbox.length).toBe(before + 1);
    // A subject never adds headers
    expect(sink.inbox.at(-1)?.to).toEqual(['<retry@example.com>']);
    expect(sink.inbox.at(-1)?.data).not.toMatch(/^Bcc:/im);
    for (let i = 1; i < MAIL.perRecipientPerDay; i++) await mailer.deliver({ to: 'limit@example.com', subject: 's', text: 't', html: 'h' }, 'test');
    await mailer.deliver({ to: 'limit@example.com', subject: 's', text: 't', html: 'h' }, 'test');
    const over = await mailer.deliver({ to: 'LIMIT@example.com', subject: 's', text: 't', html: 'h' }, 'test');
    expect(over).toMatchObject({ ok: false });
  }, 30_000);

  it('checks an SMTP connection without sending', async () => {
    const before = sink.inbox.length;
    expect((await mailer.verify()).ok).toBe(true);
    expect(sink.inbox).toHaveLength(before);
  });

  it('deduplicates a personalised message and only sends to the confirmed account address', async () => {
    const admin = await t.login(ADMIN);
    const { revision } = await admin.ok<AdminMailStatus>(admin.get('/api/admin/mail'));
    const { users } = await admin.ok<{ users: Array<{ id: number; username: string }> }>(admin.get('/api/admin/users'));
    const userId = users.find((u) => u.username === 'dario')?.id;
    const body = { id: 'request-message-1234', revision, userId, to: 'persona22@example.com', subject: 'Follow-up', message: 'Your <plan> is ready.' };
    expect((await admin.post('/api/admin/mail/messages', { ...body, to: 'wrong@example.com' })).statusCode).toBe(409);
    const count = sink.inbox.length;
    await admin.ok(admin.post('/api/admin/mail/messages', body));
    await admin.ok(admin.post('/api/admin/mail/messages', body));
    await t.deps.mailOutbox.settle();
    expect(sink.inbox.slice(count)).toHaveLength(1);
    expect(decoded(sink.inbox[count]!)).toContain('Your &lt;plan&gt; is ready.');
    expect(await admin.ok<AdminMailReceipt>(admin.get(`/api/admin/mail/messages/${body.id}`))).toEqual({ state: 'accepted' });
    expect((await admin.post('/api/admin/mail/messages', { ...body, message: 'Changed' })).statusCode).toBe(409);
  });

  it('uses an expiring reset link once and responds uniformly to unknown email addresses', async () => {
    const guest = t.client();
    const config = await guest.ok<PublicConfig>(guest.get('/api/config'));
    expect(config.passwordReset).toBe(true);
    const known = await guest.post('/api/auth/password-reset', { email: 'persona22@example.com' });
    const unknown = await guest.post('/api/auth/password-reset', { email: 'unknown@example.com' });
    expect(known.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(202);
    expect(known.body).toBe(unknown.body);
    await vi.waitFor(() => expect(sink.inbox.some((item) => decoded(item).includes('#reset='))).toBe(true));
    const token = decoded(sink.inbox.find((item) => decoded(item).includes('#reset='))!).match(/#reset=([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeTruthy();
    const body = { token, password: 'New-passw0rd-234' };
    expect((await guest.post('/api/auth/password-reset/confirm', { ...body, token: token! + 'x' })).statusCode).toBe(400);
    const replies = await Promise.all([guest.post('/api/auth/password-reset/confirm', body), guest.post('/api/auth/password-reset/confirm', body)]);
    expect(replies.map((r) => r.statusCode).sort()).toEqual([204, 400]);
    expect((await guest.post('/api/auth/login', { username: 'dario', password: 'Dario-p4ss-w0rd' })).statusCode).toBe(401);
    await t.login({ username: 'dario', password: body.password });
    await guest.ok(guest.post('/api/auth/password-reset', { email: 'persona22@example.com' }));
    await vi.waitFor(() => expect(sink.inbox.filter((item) => decoded(item).includes('#reset=')).length).toBe(2));
    const expired = decoded(sink.inbox.filter((item) => decoded(item).includes('#reset=')).at(-1)!).match(/#reset=([A-Za-z0-9_-]+)/)?.[1];
    await t.db.kysely.updateTable('password_resets').set({ expires_at: '2000-01-01T00:00:00.000Z' }).where('used_at', 'is', null).execute();
    expect((await guest.post('/api/auth/password-reset/confirm', { ...body, token: expired })).statusCode).toBe(400);
  });

  it('cannot use a reset issued before an administrator freezes and reopens the account', async () => {
    const admin = await t.login(ADMIN);
    const guest = t.client();
    const account = await admin.ok<{ user: { id: number } }>(admin.post('/api/admin/users', {
      username: 'reset-freeze', password: 'Before-freeze-941', ...profile(72),
    }));
    const start = sink.inbox.length;
    await guest.ok(guest.post('/api/auth/password-reset', { email: 'persona72@example.com' }));
    const found = () => sink.inbox.slice(start).find((item) => item.to.some((to) => to.includes('persona72@example.com')) && decoded(item).includes('#reset='));
    await vi.waitFor(() => expect(found()).toBeDefined());
    const token = /#reset=([A-Za-z0-9_-]+)/.exec(decoded(found()!))?.[1];
    expect(token).toBeTruthy();
    const root = `/api/admin/users/${account.user.id}`;
    await admin.ok(admin.post(`${root}/freeze`));
    await admin.ok(admin.post(`${root}/unfreeze`));
    const reply = await guest.post('/api/auth/password-reset/confirm', { token, password: 'After-freeze-5632' });
    expect(reply.statusCode).toBe(400);
    await t.login({ username: 'reset-freeze', password: 'Before-freeze-941' });
  });
});
