import { PASSWORD_RESET } from '@plan/config';
import { resetTokenFromHash, type MailSettingsView, type MailTestResponse, type PublicConfig } from '@plan/core';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, ANA, codeOf, startApp, type Client, type TestApp } from './helpers.ts';
import { decodedMail, sinkTransport, startSmtpSink, type SmtpSink } from './smtpSink.ts';

/**
 * AP2_RECUPERAR_CONTRASENA: «Recover password» only while e-mail is enabled and verified (in the
 * interface and in the endpoints), a one-use link that expires, uniform answers, limits, and the
 * sessions closed by the change. No real inbox is used (a local SMTP server).
 */

let sink: SmtpSink;
let t: TestApp;
let admin: Client;
let clock = Date.now();
const now = () => clock;
const NEW_PASSWORD = 'Nueva-cl4ve-segura9';
let tests = 0;

async function mailSettings(): Promise<MailSettingsView> {
  return admin.ok<MailSettingsView>(admin.get('/api/admin/mail'));
}

async function enableMail(enabled = true): Promise<void> {
  const v = await mailSettings();
  const saved = await admin.ok<MailSettingsView>(
    admin.put('/api/admin/mail', { version: v.version, enabled, host: 'mail.smtp2go.com', port: 2525, security: 'starttls', authUser: 'plan-app', password: 'smtp-pass-1', fromAddress: 'no-reply@plan.example.com', fromName: 'Plan' }),
  );
  if (!enabled || saved.verified) return;
  const before = sink.inbox.length;
  const test = await admin.ok<MailTestResponse>(admin.post('/api/admin/mail/test', { to: `verifica${++tests}@example.com`, revision: saved.revision }));
  const code = /\b(\d{6})\b/.exec(decodedMail(sink.inbox[before] ?? { auth: null, from: '', to: [], data: '' }))?.[1] ?? '';
  await admin.ok(admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code }));
}

/** The token of the last recovery link sent to an address */
function linkTokenOf(address: string): string | null {
  const m = [...sink.inbox].reverse().find((x) => x.to.some((y) => y.includes(address)));
  if (!m) return null;
  const url = /https:\/\/plan\.example\.com\/#reset=([A-Za-z0-9_-]+)/.exec(decodedMail(m));
  return url?.[1] ?? null;
}

const ask = (email: string, ip = '10.7.0.1') => t.client(ip).post('/api/auth/password-reset', { email });

beforeAll(async () => {
  sink = await startSmtpSink();
  t = await startApp({ PUBLIC_APP_URL: 'https://plan.example.com', ALLOWED_HOSTS: 'localhost,plan.example.com' }, undefined, { transport: sinkTransport(sink), now });
  admin = await t.login(ADMIN);
  const ana = await t.deps.accounts.byUsername(ANA.username);
  await t.db.kysely
    .updateTable('users')
    .set({ email: 'ana@example.com', email_key: 'ana@example.com', locale: 'es_CL' })
    .where('id', '=', ana?.id ?? 0)
    .execute();
  t.deps.accounts.forget(ana?.id ?? 0);
});
afterAll(async () => {
  await t.close();
  await sink.close();
});

describe('AP2_RECUPERAR_CONTRASENA', () => {
  it('is offered only while e-mail is enabled and verified (the public configuration and the endpoints)', async () => {
    const cfg = await t.client().ok<PublicConfig>(t.client().get('/api/config'));
    expect(cfg.passwordReset).toBe(false);
    const off = await ask('ana@example.com');
    expect(off.statusCode).toBe(404);
    expect(codeOf(off)).toBe('feature-disabled');
    // Saved but not verified: still off
    const v = await mailSettings();
    await admin.ok(
      admin.put('/api/admin/mail', { version: v.version, enabled: true, host: 'mail.smtp2go.com', port: 2525, security: 'starttls', authUser: 'plan-app', password: 'smtp-pass-1', fromAddress: 'no-reply@plan.example.com', fromName: 'Plan' }),
    );
    expect(codeOf(await ask('ana@example.com'))).toBe('feature-disabled');
    await enableMail();
    expect(await t.deps.recovery.available()).toBe(true);
    // Without a public address of the app no link could be built: not offered
    const noUrl = await startApp();
    try {
      expect((await noUrl.client().ok<PublicConfig>(noUrl.client().get('/api/config'))).passwordReset).toBe(false);
    } finally {
      await noUrl.close();
    }
  });

  it('answers the same for an account and for an unknown address; only the account gets a link (its hash is stored)', async () => {
    const known = await ask('ANA@example.com', '10.7.0.2');
    const unknown = await ask('nadie@example.com', '10.7.0.3');
    expect(known.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(202);
    expect(known.body).toBe(unknown.body);
    await t.deps.outbox.settle();
    expect(sink.inbox.some((m) => m.to.some((x) => x.includes('nadie@example.com')))).toBe(false);
    const token = linkTokenOf('ana@example.com');
    expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(resetTokenFromHash(`#reset=${token}`)).toBe(token);
    const row = await t.db.kysely.selectFrom('password_resets').selectAll().orderBy('id', 'desc').executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(
      createHash('sha256')
        .update(token ?? '')
        .digest('hex'),
    );
    // The token is stored nowhere else either (the outbox keeps a placeholder)
    expect(JSON.stringify(await t.db.kysely.selectFrom('mail_outbox').selectAll().execute())).not.toContain(token);
    const text = decodedMail([...sink.inbox].reverse().find((m) => m.to.some((x) => x.includes('ana@example.com'))) as NonNullable<SmtpSink['inbox'][0]>);
    expect(text).toContain('Elige una contraseña nueva');
    expect(text).not.toContain(ANA.password);
    // The administrator (whose password lives in .env) never gets one
    await t.db.kysely.updateTable('users').set({ email: 'boss@example.com', email_key: 'boss@example.com' }).where('role', '=', 'admin').execute();
    expect((await ask('boss@example.com', '10.7.0.4')).statusCode).toBe(202);
    await t.deps.outbox.settle();
    expect(linkTokenOf('boss@example.com')).toBeNull();
  });

  it('changes the password once, closes every session and voids the link; altered, used and expired links do not work', async () => {
    const session = await t.login(ANA);
    expect((await session.get('/api/auth/me')).statusCode).toBe(200);
    await ask('ana@example.com', '10.7.0.5');
    await t.deps.outbox.settle();
    const token = linkTokenOf('ana@example.com') ?? '';
    const c = t.client('10.7.0.6');
    expect(await c.ok(c.post('/api/auth/password-reset/check', { token }))).toEqual({ valid: true });
    expect(await c.ok(c.post('/api/auth/password-reset/check', { token: `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}` }))).toEqual({ valid: false });
    // Weak passwords are refused (the link stays usable)
    expect(codeOf(await c.post('/api/auth/password-reset/confirm', { token, password: 'corta' }))).toBe('password-policy');
    // Two confirmations at once: one wins
    const [a, b] = await Promise.all([c.post('/api/auth/password-reset/confirm', { token, password: NEW_PASSWORD }), c.post('/api/auth/password-reset/confirm', { token, password: 'Otra-cl4ve-segura7' })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([204, 400]);
    expect(codeOf(a.statusCode === 400 ? a : b)).toBe('reset-invalid');
    const winner = a.statusCode === 204 ? NEW_PASSWORD : 'Otra-cl4ve-segura7';
    // The old session ended; the old password no longer works; the new one does
    expect((await session.get('/api/auth/me')).statusCode).toBe(401);
    expect((await t.client('10.7.0.7').post('/api/auth/login', ANA)).statusCode).toBe(401);
    await t.login({ username: ANA.username, password: winner }, '10.7.0.8');
    expect(codeOf(await c.post('/api/auth/password-reset/confirm', { token, password: NEW_PASSWORD }))).toBe('reset-invalid');
    expect(codeOf(await c.post('/api/auth/password-reset/confirm', { token: 'x', password: NEW_PASSWORD }))).toBe('reset-invalid');
    // Expired
    await ask('ana@example.com', '10.7.0.9');
    await t.deps.outbox.settle();
    const late = linkTokenOf('ana@example.com') ?? '';
    clock += PASSWORD_RESET.ttlMinutes * 60_000 + 1;
    try {
      expect(await c.ok(c.post('/api/auth/password-reset/check', { token: late }))).toEqual({ valid: false });
      expect(codeOf(await c.post('/api/auth/password-reset/confirm', { token: late, password: NEW_PASSWORD }))).toBe('reset-invalid');
    } finally {
      clock = Date.now();
    }
  });

  it('a new link voids the previous one; an account asks a limited number of times an hour (same answer)', async () => {
    // The requests of the tests before are older than an hour
    await t.db.kysely
      .updateTable('password_resets')
      .set({ created_at: new Date(0).toISOString() })
      .execute();
    await ask('ana@example.com', '10.7.1.1');
    await t.deps.outbox.settle();
    const first = linkTokenOf('ana@example.com') ?? '';
    clock += 60_000;
    await ask('ana@example.com', '10.7.1.2');
    await t.deps.outbox.settle();
    const second = linkTokenOf('ana@example.com') ?? '';
    expect(second).not.toBe(first);
    const c = t.client('10.7.1.3');
    expect(await c.ok(c.post('/api/auth/password-reset/check', { token: first }))).toEqual({ valid: false });
    expect(await c.ok(c.post('/api/auth/password-reset/check', { token: second }))).toEqual({ valid: true });
    const before = sink.inbox.length;
    for (let i = 0; i < PASSWORD_RESET.maxPerHour + 1; i++) expect((await ask('ana@example.com', `10.7.2.${i}`)).statusCode).toBe(202);
    await t.deps.outbox.settle();
    const sent = sink.inbox.slice(before).filter((m) => m.to.some((x) => x.includes('ana@example.com'))).length;
    expect(sent).toBeLessThanOrEqual(PASSWORD_RESET.maxPerHour);
    clock = Date.now();
  });

  it('turning e-mail off stops the recovery at once, links already sent included', async () => {
    await t.db.kysely
      .updateTable('password_resets')
      .set({ created_at: new Date(0).toISOString() })
      .execute();
    await ask('ana@example.com', '10.7.3.1');
    await t.deps.outbox.settle();
    const token = linkTokenOf('ana@example.com') ?? '';
    await enableMail(false);
    const c = t.client('10.7.3.2');
    expect(codeOf(await c.post('/api/auth/password-reset/confirm', { token, password: NEW_PASSWORD }))).toBe('feature-disabled');
    expect(codeOf(await c.post('/api/auth/password-reset/check', { token }))).toBe('feature-disabled');
    expect((await c.ok<PublicConfig>(c.get('/api/config'))).passwordReset).toBe(false);
  });
});
