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
});
