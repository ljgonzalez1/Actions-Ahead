import type { Transporter } from 'nodemailer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdminSmtp, decryptSmtpCredentials, encryptSmtpCredentials } from '../src/services/adminSmtp.ts';
import { Mailer, type MailMessage } from '../src/services/mailer.ts';
import { AccountMail } from '../src/services/accountMail.ts';
import { ADMIN, ANA, profile, quiet, startApp, type TestApp } from './helpers.ts';

const KEY = 'f1'.repeat(32);
const settings = (version = 0, changes: Record<string, unknown> = {}) => ({
  version, enabled: true, host: 'mail.smtp2go.com', port: 2525, security: 'starttls', authentication: true,
  username: 'smtp-user', password: 'SMTP-SECRET-MUST-NEVER-LEAK', from: 'noreply@example.com', fromName: 'Action Plan', ...changes,
});
const CODE = /SMTP verification code: (\d{8})/;

describe('admin SMTP: configuration, verification and messaging', () => {
  let t: TestApp;
  const sent: Array<MailMessage> = [];
  let failDelivery = false;
  beforeEach(async () => {
    sent.length = 0;
    failDelivery = false;
    t = await startApp({ SMTP_SETTINGS_KEY: KEY });
    // A deterministic fake SMTP server: no internet requests or real messages from the tests.
    t.deps.smtp = new AdminSmtp(t.db, t.cfg, quiet, (config) => new Mailer(config, quiet, {
      verify: async () => true,
      sendMail: async (message: MailMessage) => {
        if (failDelivery) throw new Error('SMTP-SECRET-MUST-NEVER-LEAK');
        sent.push(message);
        return { messageId: 'sink-1', accepted: [message.to] };
      },
    } as unknown as Transporter));
    t.deps.accounts.mail = new AccountMail(t.deps.smtp, { publicUrl: null, adminEmail: null, siteName: null });
  });
  afterEach(async () => t.close());

  it('limits all settings and message routes to administrators', async () => {
    const unauth = t.client();
    expect((await unauth.get('/api/admin/smtp')).statusCode).toBe(401);
    const user = await t.login(ANA);
    expect((await user.get('/api/admin/smtp')).statusCode).toBe(403);
    expect((await user.put('/api/admin/smtp', settings())).statusCode).toBe(403);
    expect((await user.post('/api/admin/smtp/test', { recipient: 'a@example.com' })).statusCode).toBe(403);
    expect((await user.post('/api/admin/smtp/messages', {})).statusCode).toBe(403);
  });

  it('encrypts secrets, omits them from responses and invalidates verification after edits', async () => {
    const admin = await t.login(ADMIN);
    const saved = await admin.ok<{ smtp: { version: number; verified: boolean; hasCredentials: boolean } }>(admin.put('/api/admin/smtp', settings()));
    expect(saved.smtp.version).toBe(1);
    expect(saved.smtp.verified).toBe(false);
    expect(saved.smtp.hasCredentials).toBe(true);
    const raw = await t.db.kysely.selectFrom('app_settings').select('value').where('key', '=', 'admin_smtp_v1').executeTakeFirstOrThrow();
    expect(raw.value).not.toContain('SMTP-SECRET-MUST-NEVER-LEAK');
    expect(raw.value).not.toContain('smtp-user');
    const get = await admin.get('/api/admin/smtp');
    expect(get.body).not.toContain('password');
    expect(get.body).not.toContain('smtp-user');
    expect((await admin.put('/api/admin/smtp', settings(0))).statusCode).toBe(409);
    const changed = await admin.ok<{ smtp: { version: number } }>(admin.put('/api/admin/smtp', settings(1, { username: '', password: '', fromName: 'Changed' })));
    expect(changed.smtp.version).toBe(2);
    expect((await admin.get('/api/admin/smtp')).body).not.toContain('smtp-user');
  });

  it('sends real test even while disabled, enforces attempts and fences old codes by version', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.put('/api/admin/smtp', settings(0, { enabled: false })));
    expect((await admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' })).statusCode).toBe(200);
    const code = sent.at(-1)!.text.match(CODE)?.[1];
    expect(code).toMatch(/^\d{8}$/);
    const bad = await admin.post('/api/admin/smtp/verify', { code: code === '00000000' ? '11111111' : '00000000', version: 1 });
    expect(bad.statusCode).toBe(422);
    const remaining = (await admin.ok<{ smtp: { attemptsRemaining: number } }>(admin.get('/api/admin/smtp'))).smtp.attemptsRemaining;
    expect(remaining).toBe(4);
    const verified = await admin.ok<{ smtp: { verified: boolean; enabled: boolean } }>(admin.post('/api/admin/smtp/verify', { code, version: 1 }));
    expect(verified.smtp.verified).toBe(true);
    expect(verified.smtp.enabled).toBe(false);
    await admin.ok(admin.put('/api/admin/smtp', settings(1, { enabled: true, username: '', password: '' })));
    expect((await admin.post('/api/admin/smtp/verify', { code, version: 1 })).statusCode).toBe(409);
    expect((await admin.ok<{ smtp: { verified: boolean } }>(admin.get('/api/admin/smtp'))).smtp.verified).toBe(false);
  });

  it('blocks a code after five wrong attempts, including a correct code submitted afterward', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.put('/api/admin/smtp', settings()));
    await admin.ok(admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' }));
    const code = sent.at(-1)!.text.match(CODE)?.[1];
    const wrong = code === '99999999' ? '00000000' : '99999999';
    for (let i = 0; i < 5; i++) expect((await admin.post('/api/admin/smtp/verify', { code: wrong, version: 1 })).statusCode).toBe(422);
    expect((await admin.ok<{ smtp: { attemptsRemaining: number } }>(admin.get('/api/admin/smtp'))).smtp.attemptsRemaining).toBe(0);
    expect((await admin.post('/api/admin/smtp/verify', { code, version: 1 })).statusCode).toBe(422);
    expect((await admin.ok<{ smtp: { verified: boolean } }>(admin.get('/api/admin/smtp'))).smtp.verified).toBe(false);
  });

  it('blocks user email before verification and sends only once with the same idempotency key', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.put('/api/admin/smtp', settings()));
    const create = await admin.ok<{ user: { id: number } }>(admin.post('/api/admin/users', { username: 'mailrecipient', password: 'Pass-p4ss-w0rd', ...profile('mailrecipient') }));
    await t.deps.smtp.settle(); // Drain account-created notifications while SMTP is unverified.
    const payload = { requestId: 'stable_message_00001', userId: create.user.id, recipientEmail: profile('mailrecipient').email, subject: 'Service message', text: 'Hello <user>!\nSecond line.' };
    expect((await admin.post('/api/admin/smtp/messages', payload)).statusCode).toBe(422);
    await admin.ok(admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' }));
    const code = sent.at(-1)!.text.match(CODE)?.[1];
    await admin.ok(admin.post('/api/admin/smtp/verify', { code, version: 1 }));
    const before = sent.length;
    const response = await admin.ok<{ status: string }>(admin.post('/api/admin/smtp/messages', payload));
    expect(response.status).toBe('sent');
    expect(sent).toHaveLength(before + 1);
    expect(sent.at(-1)!.to).toBe(profile('mailrecipient').email);
    const repeated = await admin.ok<{ status: string }>(admin.post('/api/admin/smtp/messages', payload));
    expect(repeated.status).toBe('sent');
    expect(sent).toHaveLength(before + 1);
    expect((await admin.post('/api/admin/smtp/messages', { ...payload, text: 'different content' })).statusCode).toBe(409);
  });


  it('allows message body line breaks but rejects control characters and header injection', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.put('/api/admin/smtp', settings()));
    await admin.ok(admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' }));
    const code = sent.at(-1)!.text.match(CODE)?.[1];
    await admin.ok(admin.post('/api/admin/smtp/verify', { code, version: 1 }));
    const created = await admin.ok<{ user: { id: number } }>(admin.post('/api/admin/users', {
      username: 'multiline', password: 'Pass-p4ss-w0rd', ...profile('multiline'),
    }));
    await t.deps.smtp.settle();
    const payload = { requestId: 'multiline_message_01', userId: created.user.id,
      recipientEmail: profile('multiline').email, subject: 'Normal subject', text: 'First line\r\nSecond <line>\nThird line' };
    const result = await admin.ok<{ status: string }>(admin.post('/api/admin/smtp/messages', payload));
    expect(result.status).toBe('sent');
    expect(sent.at(-1)?.text).toBe(payload.text);
    expect(sent.at(-1)?.html).toContain('First line<br>Second &lt;line&gt;<br>Third line');
    for (const [i, change] of [
      { text: 'Bad\u0000body' },
      { text: 'Bad\u001bbody' },
      { text: 'Bad\rbody' },
      { subject: 'Injected\r\nBcc: attacker@example.com' },
    ].entries()) {
      const invalid = await admin.post('/api/admin/smtp/messages', { ...payload, requestId: `invalid_message_${i}_abcd`, ...change });
      expect(invalid.statusCode).toBe(400);
    }
  });

  it('does not double-send on concurrent retries and rejects a changed recipient preview', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.put('/api/admin/smtp', settings()));
    await admin.ok(admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' }));
    const code = sent.at(-1)!.text.match(CODE)?.[1];
    await admin.ok(admin.post('/api/admin/smtp/verify', { code, version: 1 }));
    const created = await admin.ok<{ user: { id: number } }>(admin.post('/api/admin/users', { username: 'parallelmail', password: 'Pass-p4ss-w0rd', ...profile('parallelmail') }));
    await t.deps.smtp.settle();
    const payload = { requestId: 'parallel_message_0001', userId: created.user.id, recipientEmail: profile('parallelmail').email, subject: 'Hello', text: 'One message only.' };
    expect((await admin.post('/api/admin/smtp/messages', { ...payload, requestId: 'wrong_preview_00001', recipientEmail: 'changed@example.com' })).statusCode).toBe(409);
    const count = sent.length;
    const responses = await Promise.all([admin.post('/api/admin/smtp/messages', payload), admin.post('/api/admin/smtp/messages', payload)]);
    expect(responses.every((r) => r.statusCode === 200)).toBe(true);
    expect(sent).toHaveLength(count + 1);
  });

  it('never echoes SMTP errors or automatically resends an uncertain delivery', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.put('/api/admin/smtp', settings()));
    await admin.ok(admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' }));
    const code = sent.at(-1)!.text.match(CODE)?.[1];
    await admin.ok(admin.post('/api/admin/smtp/verify', { code, version: 1 }));
    const created = await admin.ok<{ user: { id: number } }>(admin.post('/api/admin/users', { username: 'deliveryfail', password: 'Pass-p4ss-w0rd', ...profile('deliveryfail') }));
    await t.deps.smtp.settle();
    failDelivery = true;
    const payload = { requestId: 'uncertain_delivery_0001', userId: created.user.id, recipientEmail: profile('deliveryfail').email, subject: 'Hi', text: 'An administrative message' };
    const response = await admin.post('/api/admin/smtp/messages', payload);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('delivery-unknown');
    expect(response.body).not.toContain('SMTP-SECRET-MUST-NEVER-LEAK');
    failDelivery = false;
    const repeated = await admin.post('/api/admin/smtp/messages', payload);
    expect(repeated.body).toContain('delivery-unknown');
  });
});

describe('SMTP credential encryption', () => {
  it('uses authenticated encryption and rejects wrong keys or tampering', () => {
    const key = Buffer.from(KEY, 'hex');
    const value = encryptSmtpCredentials(key, { username: 'name', password: 'private!' });
    expect(value).not.toContain('private!');
    expect(decryptSmtpCredentials(key, value)).toEqual({ username: 'name', password: 'private!' });
    expect(() => decryptSmtpCredentials(Buffer.alloc(32, 1), value)).toThrow();
    expect(() => decryptSmtpCredentials(key, value.slice(0, -3) + 'xyz')).toThrow();
  });

  it('an expired SMTP verification code is rejected, and a used code never verifies twice', async () => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.put('/api/admin/smtp', settings()));
    await admin.ok(admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' }));
    const old = sent.at(-1)!.text.match(CODE)?.[1];
    const original = await t.db.kysely.selectFrom('app_settings').select('value').where('key', '=', 'admin_smtp_v1').executeTakeFirstOrThrow();
    const record = JSON.parse(original.value) as { challenge: { expiresAt: string } | null };
    expect(record.challenge).not.toBeNull();
    record.challenge!.expiresAt = '2000-01-01T00:00:00.000Z';
    await t.db.kysely.updateTable('app_settings').set({ value: JSON.stringify(record) }).where('key', '=', 'admin_smtp_v1').execute();
    const expired = await admin.post('/api/admin/smtp/verify', { code: old, version: 1 });
    expect(expired.statusCode).toBe(422);
    expect((await admin.ok<{ smtp: { verified: boolean } }>(admin.get('/api/admin/smtp'))).smtp.verified).toBe(false);
    await admin.ok(admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' }));
    const current = sent.at(-1)!.text.match(CODE)?.[1];
    expect((await admin.post('/api/admin/smtp/verify', { code: current, version: 1 })).statusCode).toBe(200);
    expect((await admin.post('/api/admin/smtp/verify', { code: current, version: 1 })).statusCode).toBe(409);
  });

  it.each([
    { from: 'changed@example.com' },
    { host: 'other.smtp.example.com' },
    { username: 'new-credential', password: 'new-secret' },
  ])('changing the SMTP sender, host or credentials revokes verified delivery: %j', async (change) => {
    const admin = await t.login(ADMIN);
    await admin.ok(admin.put('/api/admin/smtp', settings()));
    await admin.ok(admin.post('/api/admin/smtp/test', { recipient: 'admin@example.com' }));
    const code = sent.at(-1)!.text.match(CODE)?.[1];
    await admin.ok(admin.post('/api/admin/smtp/verify', { code, version: 1 }));
    expect((await admin.ok<{ smtp: { verified: boolean } }>(admin.get('/api/admin/smtp'))).smtp.verified).toBe(true);
    const changed = await admin.ok<{ smtp: { version: number; verified: boolean } }>(admin.put('/api/admin/smtp', settings(1, { username: '', password: '', ...change })));
    expect(changed.smtp).toMatchObject({ version: 2, verified: false });
    expect(await t.deps.smtp.ready()).toBe(false);
    expect(sent.map((message) => message.text).join(' ')).not.toContain('SMTP-SECRET-MUST-NEVER-LEAK');
  });

  it('simultaneous administrators cannot both overwrite the same SMTP version', async () => {
    const first = await t.login(ADMIN, '192.0.2.71');
    const second = await t.login(ADMIN, '192.0.2.72');
    const result = await Promise.all([
      first.put('/api/admin/smtp', settings(0, { fromName: 'First operator' })),
      second.put('/api/admin/smtp', settings(0, { fromName: 'Second operator' })),
    ]);
    expect(result.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const actual = await first.ok<{ smtp: { version: number; fromName: string } }>(first.get('/api/admin/smtp'));
    expect(actual.smtp.version).toBe(1);
    expect(['First operator', 'Second operator']).toContain(actual.smtp.fromName);
  });

});
