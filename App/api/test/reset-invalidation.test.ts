import { PASSWORD_RESET } from '@plan/config';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountMail } from '../src/services/accountMail.ts';
import { Mailer } from '../src/services/mailer.ts';
import { ADMIN, codeOf, profile, quiet, startApp, type Client, type TestApp } from './helpers.ts';

/** A local capture transport: no SMTP messages leave the test process. */
describe('password reset links stop working after credential changes', () => {
  let t: TestApp;
  let user: Client;
  let admin: Client;
  let accountId: number;
  let mailer: Mailer;
  const sent: string[] = [];

  const requestLink = async (email: string): Promise<string> => {
    const before = sent.length;
    const response = await t.client().post('/api/auth/password-reset', { email });
    expect(response.statusCode).toBe(202);
    await mailer.settle();
    expect(sent.length).toBe(before + 1);
    const token = /reset=([A-Za-z0-9_-]+)/.exec(sent.at(-1) ?? '')?.[1];
    if (!token) throw new Error('No reset link in captured mail');
    return token;
  };
  const redeem = (token: string) => t.client().post('/api/auth/password-reset/confirm', { token, password: 'New-pass8word-6!ok' });

  beforeEach(async () => {
    sent.length = 0;
    t = await startApp({ PASSWORD_RESET_ENABLED: 'true', PUBLIC_URL: 'https://plan.example.test' });
    const config = { host: 'localhost', port: 2525, username: 'test', password: 'test-secret', security: 'none' as const, from: 'test@example.test', fromName: null, adminEmail: null };
    const transport = {
      sendMail: async (message: { text?: string }) => {
        sent.push(message.text ?? '');
        return { messageId: 'test-queued', accepted: ['test@example.test'] };
      },
    };
    mailer = new Mailer(config, quiet, transport as unknown as ReturnType<typeof Mailer.transportOf>);
    t.deps.accounts.mail = new AccountMail(mailer, { publicUrl: 'https://plan.example.test', adminEmail: null, siteName: null });
    // The injected Mailer is our isolated verified test transport. The production
    // readiness callback still points to the original AdminSmtp instance; replace
    // it only in this test fixture, without bypassing production verification.
    t.deps.accounts.mailReady = async () => mailer.enabled;
    admin = await t.login(ADMIN);
    const created = await admin.ok<{ user: { id: number } }>(admin.post('/api/admin/users', { username: 'resetperson', password: 'Original-password-32', ...profile('reset') }));
    accountId = created.user.id;
    await mailer.settle();
    sent.length = 0; // Account creation sends its own notification before any reset is requested.
    user = await t.login({ username: 'resetperson', password: 'Original-password-32' });
  });
  afterEach(async () => {
    await mailer.settle();
    await t.close();
  });


  it('does not issue or redeem reset links when SMTP verification is unavailable', async () => {
    t.deps.accounts.mailReady = async () => false;
    const count = sent.length;
    const blocked = await t.client().post('/api/auth/password-reset', { email: 'personareset@example.com' });
    expect(blocked.statusCode).toBe(404);
    expect(codeOf(blocked)).toBe('feature-disabled');
    await mailer.settle();
    expect(sent).toHaveLength(count);
    const confirmation = await redeem('invalid-but-well-formed-reset-token');
    expect(confirmation.statusCode).toBe(404);
    expect(codeOf(confirmation)).toBe('feature-disabled');
  });

  it('invalidates a link after the owner changes their password', async () => {
    const token = await requestLink('personareset@example.com');
    await user.ok(user.post('/api/me/password', { current: 'Original-password-32', next: 'Owner-pass4word-3!ok' }));
    const result = await redeem(token);
    expect(result.statusCode).toBe(400);
    expect(codeOf(result)).toBe('upload-token');
    await t.login({ username: 'resetperson', password: 'Owner-pass4word-3!ok' });
  });

  it('invalidates a link after changing the owner recovery address', async () => {
    const token = await requestLink('personareset@example.com');
    await user.ok(user.put('/api/me/profile', profile('changed')));
    expect(codeOf(await redeem(token))).toBe('upload-token');
    const newer = await requestLink('personachanged@example.com');
    expect((await redeem(newer)).statusCode).toBe(204);
  });

  it('invalidates links when the administrator changes the password or e-mail', async () => {
    const token = await requestLink('personareset@example.com');
    await admin.ok(admin.put(`/api/admin/users/${accountId}/password`, { password: 'Admin-password-65' }));
    expect(codeOf(await redeem(token))).toBe('upload-token');
    const next = await requestLink('personareset@example.com');
    await admin.ok(admin.patch(`/api/admin/users/${accountId}`, { email: 'next-recovery@example.com' }));
    expect(codeOf(await redeem(next))).toBe('upload-token');
    const latest = await requestLink('next-recovery@example.com');
    expect((await redeem(latest)).statusCode).toBe(204);
  });

  it('does not reactivate a reset link after a freeze followed by an unfreeze', async () => {
    const token = await requestLink('personareset@example.com');
    await admin.ok(admin.post(`/api/admin/users/${accountId}/freeze`));
    await admin.ok(admin.post(`/api/admin/users/${accountId}/unfreeze`));
    expect(codeOf(await redeem(token))).toBe('upload-token');
  });

  it('consumes all outstanding links on a successful reset', async () => {
    const first = await requestLink('personareset@example.com');
    const second = await requestLink('personareset@example.com');
    expect((await redeem(first)).statusCode).toBe(204);
    expect(codeOf(await redeem(second))).toBe('upload-token');
  });

  it('redeems a valid link only once, even when two clients race for the same token', async () => {
    const token = await requestLink('personareset@example.com');
    const [left, right] = await Promise.all([redeem(token), redeem(token)]);
    expect([left.statusCode, right.statusCode].sort()).toEqual([204, 400]);
    const user = await t.login({ username: 'resetperson', password: 'New-pass8word-6!ok' });
    expect((await user.get('/api/auth/me')).statusCode).toBe(200);
    const row = await t.db.kysely.selectFrom('password_resets').select('id').where('user_id', '=', accountId).execute();
    expect(row).toHaveLength(0);
  });

  it('a reset racing an administrative password change cannot restore the old credentials', async () => {
    const token = await requestLink('personareset@example.com');
    const password = 'Admin-racing-password-65';
    const [reset, changed] = await Promise.all([
      redeem(token),
      admin.put(`/api/admin/users/${accountId}/password`, { password }),
    ]);
    expect(changed.statusCode).toBe(204);
    expect([204, 400]).toContain(reset.statusCode);
    if (reset.statusCode === 400) expect(codeOf(reset)).toBe('upload-token');
    expect(codeOf(await redeem(token))).toBe('upload-token');
    await t.login({ username: 'resetperson', password });
  });

  it('rejects expired tokens without resetting the credentials or revealing the token', async () => {
    const token = await requestLink('personareset@example.com');
    await t.db.kysely.updateTable('password_resets').set({ expires_at: '2001-01-01T00:00:00.000Z' }).where('user_id', '=', accountId).execute();
    const expired = await redeem(token);
    expect(expired.statusCode).toBe(400);
    expect(codeOf(expired)).toBe('upload-token');
    expect(expired.body).not.toContain(token);
    await t.login({ username: 'resetperson', password: 'Original-password-32' });
  });

  it('rejects altered, malformed and unknown tokens with the same public code', async () => {
    const token = await requestLink('personareset@example.com');
    for (const forged of [token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'), 'not-a-valid-token', '*'.repeat(40)]) {
      const response = await redeem(forged);
      expect(response.statusCode).toBe(400);
      expect(codeOf(response)).toBe('upload-token');
      expect(response.body).not.toContain(token);
    }
    expect((await redeem(token)).statusCode).toBe(204);
  });

  it('answers unknown accounts indistinguishably from known accounts and sends no mail', async () => {
    const before = sent.length;
    const unknown = await t.client().post('/api/auth/password-reset', { email: 'unknown-account@example.com' });
    expect(unknown.statusCode).toBe(202);
    expect(unknown.body).toBe(JSON.stringify({ status: 'sent' }));
    await mailer.settle();
    expect(sent.length).toBe(before);
    const known = await t.client().post('/api/auth/password-reset', { email: 'personareset@example.com' });
    expect(known.statusCode).toBe(202);
    expect(known.body).toBe(unknown.body);
    await mailer.settle();
    expect(sent.length).toBe(before + 1);
  });

  it('bounds repeated reset requests without exposing quota state to callers', async () => {
    const responses = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      t.client().post('/api/auth/password-reset', { email: i % 2 ? 'PersonaReset@Example.com' : 'personareset@example.com' })));
    await mailer.settle();
    for (const response of responses) {
      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({ status: 'sent' });
    }
    expect(sent).toHaveLength(PASSWORD_RESET.maxPerHour);
    const tokens = sent.map((message) => /#reset=([A-Za-z0-9_-]+)/.exec(message)?.[1]);
    expect(tokens).not.toContain(undefined);
    expect(new Set(tokens).size).toBe(PASSWORD_RESET.maxPerHour);
    expect(await t.db.kysely.selectFrom('password_resets').select('id').where('user_id', '=', accountId).execute()).toHaveLength(PASSWORD_RESET.maxPerHour);
  });

  it('does not create a usable reset request when the owner is frozen', async () => {
    await admin.ok(admin.post(`/api/admin/users/${accountId}/freeze`));
    const before = sent.length;
    expect((await t.client().post('/api/auth/password-reset', { email: 'personareset@example.com' })).statusCode).toBe(202);
    await mailer.settle();
    expect(sent.length).toBe(before);
    expect((await t.db.kysely.selectFrom('password_resets').select('id').where('user_id', '=', accountId).execute())).toHaveLength(0);
  });

});
