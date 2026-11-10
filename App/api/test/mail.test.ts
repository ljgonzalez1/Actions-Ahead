import { MAIL } from '@plan/config';
import { createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.ts';
import { AccountMail } from '../src/services/accountMail.ts';
import { Mailer } from '../src/services/mailer.ts';
import { ADMIN, profile, quiet, startApp, type TestApp } from './helpers.ts';

/**
 * APP_SMTP_CONFIG, APP_CORREOS: the e-mails about accounts, sent to a small SMTP server on this
 * machine that keeps what it receives (no e-mail leaves the tests). The real SMTP2Go account is
 * checked with the «mail:check» command once its credentials are in .env.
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

beforeAll(async () => {
  sink = await smtpSink();
  t = await startApp({ REGISTRATION: 'true', PUBLIC_URL: 'https://plan.example.com' });
  const cfg = { host: '127.0.0.1', port: sink.port, security: 'none' as const, username: 'smtp-user', password: 'smtp-secret', from: 'plan@example.com', fromName: 'Plan de prueba', adminEmail: 'jefa@example.com' };
  mailer = new Mailer(cfg, quiet, Mailer.transportOf(cfg));
  t.deps.accounts.mail = new AccountMail(mailer, { publicUrl: 'https://plan.example.com', adminEmail: cfg.adminEmail, siteName: cfg.fromName });
});
afterAll(async () => {
  await t.close();
  sink.server.close();
});

describe('configuration from .env', () => {
  const base = { NODE_ENV: 'test', ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'Boss-pass-1234', JWT_SECRET: 'test-session-secret-0123456789-abcdefghijklmnopq', DATA_DIR: '/tmp', IP_COUNTRY_FILE: '' };
  it('is off without an SMTP user, and complete or refused once there is one', () => {
    expect(loadConfig(base as NodeJS.ProcessEnv).mail).toBeNull();
    const on = loadConfig({ ...base, SMTP_USERNAME: 'plan-app', SMTP_PASSWORD: 'x', MAIL_FROM: 'plan@example.com' } as NodeJS.ProcessEnv).mail;
    expect(on).toMatchObject({ host: MAIL.defaultHost, port: MAIL.defaultPort, security: 'starttls', username: 'plan-app', from: 'plan@example.com', adminEmail: null });
    expect(loadConfig({ ...base, SMTP_USERNAME: 'plan-app', SMTP_PASSWORD: 'x', MAIL_FROM: 'plan@example.com', SMTP_PORT: '465' } as NodeJS.ProcessEnv).mail?.security).toBe('tls');
    // Missing password or sender, or a password that would travel in clear: the start stops with a clear message
    expect(() => loadConfig({ ...base, SMTP_USERNAME: 'plan-app', MAIL_FROM: 'plan@example.com' } as NodeJS.ProcessEnv)).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SMTP_USERNAME: 'plan-app', SMTP_PASSWORD: 'x', MAIL_FROM: 'no es un correo' } as NodeJS.ProcessEnv)).toThrow(/MAIL_FROM/);
    expect(() => loadConfig({ ...base, SMTP_USERNAME: 'plan-app', SMTP_PASSWORD: 'x', MAIL_FROM: 'plan@example.com', SMTP_SECURITY: 'none' } as NodeJS.ProcessEnv)).toThrow(/unencrypted/);
    // The description never shows the password
    expect(new Mailer(on, quiet).describe()).not.toContain('x@');
  });
});

describe('account e-mails', () => {
  it('tell whoever asked that the request arrived, and tell the administrator', async () => {
    const c = t.client('10.9.0.1');
    const r = await c.post('/api/auth/register', { ...profile(21, { firstNames: "Carla D'Ángelo" }), username: 'carla', password: 'Carla-p4ss-w0rd', locale: 'es_CL' });
    expect(r.statusCode).toBeLessThan(300);
    await mailer.settle();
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
    await admin.ok(admin.post(`/api/admin/users/${id}/approve`, {}));
    await mailer.settle();
    const m = sink.inbox.slice(before).find((x) => x.to.some((y) => y.includes('persona21@example.com')));
    const text = m ? decoded(m) : '';
    expect(text).toContain('aprobó tu cuenta');
    expect(text).toContain('https://plan.example.com');
  });

  it('tell someone the administrator made an account for, in the administrator’s language, without the password', async () => {
    const admin = await t.login(ADMIN);
    const before = sink.inbox.length;
    await admin.ok(admin.post('/api/admin/users', { username: 'dario', password: 'Dario-p4ss-w0rd', ...profile(22), mailLocale: 'pt_BR' }));
    await mailer.settle();
    const m = sink.inbox.slice(before).find((x) => x.to.some((y) => y.includes('persona22@example.com')));
    const text = m ? decoded(m) : '';
    expect(text).toContain('criou para você a conta');
    expect(text).not.toContain('Dario-p4ss-w0rd');
    // Without an e-mail address nothing is sent
    const n = sink.inbox.length;
    await admin.ok(admin.post('/api/admin/users', { username: 'ema', password: 'Ema-p4ss-w0rd' }));
    await mailer.settle();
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

  it('a real test e-mail (the «mail:check» command) waits for the mail server’s answer', async () => {
    expect((await mailer.verify()).ok).toBe(true);
    const r = await new AccountMail(mailer, { publicUrl: null, adminEmail: null, siteName: null }).test('prueba@example.com', 'es_CL');
    expect(r.ok).toBe(true);
    expect(decoded(sink.inbox.at(-1) as Received)).toContain('el envío de correos funciona');
  });
});
