/** 10.3: attack-shaped HTTP contract checks against the real Fastify, Accounts,
 * persistence and object-store wiring (in-process PostgreSQL via PGlite). */
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANA, ADMIN, GATEWAY, codeOf, profile, startApp, uid, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let ana: Client;
let another: Client;
const secret = 'test-session-secret-0123456789-abcdefghijklmnopq';
beforeAll(async () => {
  t = await startApp({ ALLOWED_HOSTS: 'localhost', CORS_ORIGINS: 'https://plan.example.invalid' });
  const admin = await t.login(ADMIN);
  await admin.ok(admin.post('/api/admin/users', { username: 'securitysecond', password: 'security-pass-1234', ...profile('securitysecond') }));
  ana = await t.login(ANA);
  another = await t.login({ username: 'securitysecond', password: 'security-pass-1234' });
});
afterAll(async () => t.close());

describe('10.3: session, isolation, injection and replay security', () => {
  it('rejects a forged Host header even with an otherwise valid gateway secret', async () => {
    const r = await t.app.inject({ method: 'GET', url: '/api/config', headers: { 'x-gateway-key': GATEWAY, host: 'attacker.example.invalid' } });
    expect(r.statusCode).toBe(421);
    expect(codeOf(r)).toBe('host-not-allowed');
  });
  it('rejects CSRF cookie writes with a foreign Origin without revoking the valid session', async () => {
    const denied = await ana.post('/api/notes', { body: 'CSRF' }, { origin: 'https://evil.example.invalid' });
    expect(denied.statusCode).toBe(403);
    expect(codeOf(denied)).toBe('forbidden');
    expect((await ana.get('/api/plan')).statusCode).toBe(200);
  });
  it('does not expose a credentialed CORS response to a disallowed origin', async () => {
    const blocked = await ana.get('/api/config', { origin: 'https://evil.example.invalid' });
    expect(blocked.headers['access-control-allow-credentials']).toBeUndefined();
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
    const allowed = await ana.get('/api/config', { origin: 'https://plan.example.invalid' });
    expect(allowed.headers['access-control-allow-origin']).toBe('https://plan.example.invalid');
  });
  it('a validly signed JWT with an expired exp does not authenticate', async () => {
    const user = await t.deps.accounts.byUsername(ANA.username);
    expect(user).toBeDefined();
    const token = await new SignJWT({ tv: user!.token_version, role: 'user' }).setProtectedHeader({ alg: 'HS256' }).setSubject(String(user!.id)).setIssuer('action-plan').setIssuedAt(Math.floor(Date.now() / 1000) - 200).setExpirationTime(Math.floor(Date.now() / 1000) - 1).sign(new TextEncoder().encode(secret));
    const client = t.client(); client.bearer = token;
    expect((await client.get('/api/plan')).statusCode).toBe(401);
  });
  it('a signed JWT with an older token_version is refused', async () => {
    const user = await t.deps.accounts.byUsername(ANA.username);
    const token = await new SignJWT({ tv: user!.token_version - 1, role: 'user' }).setProtectedHeader({ alg: 'HS256' }).setSubject(String(user!.id)).setIssuer('action-plan').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    const client = t.client(); client.bearer = token;
    expect((await client.get('/api/notes')).statusCode).toBe(401);
  });
  it('cannot read or alter notes belonging to a different account', async () => {
    const note = (await ana.ok<{ note: { uid: string } }>(ana.post('/api/notes', { body: 'Solo Ana' }))).note;
    const list = await another.ok<{ notes: Array<{ uid: string }> }>(another.get('/api/notes'));
    expect(list.notes.some((n) => n.uid === note.uid)).toBe(false);
    expect(codeOf(await another.post(`/api/notes/${note.uid}`, { body: 'Intrusión' }))).toBe('note-not-found');
    expect(codeOf(await another.del(`/api/notes/${note.uid}`))).toBe('note-not-found');
  });
  it('an unchanged operation identifier cannot authorize a different body', async () => {
    const headers = { 'x-op-id': 'security-note-replay-1001' };
    const a = await ana.post('/api/notes', { body: 'Original' }, headers);
    expect(a.statusCode).toBe(200);
    const same = await ana.post('/api/notes', { body: 'Original' }, headers);
    expect(same.statusCode).toBe(200);
    expect(same.headers['x-op-replay']).toBe('1');
    const changed = await ana.post('/api/notes', { body: 'Body replaced' }, headers);
    expect(changed.statusCode).toBe(409);
    expect((await ana.ok<{ notes: Array<{ body: string }> }>(ana.get('/api/notes'))).notes.filter((n) => n.body === 'Original')).toHaveLength(1);
  });
  it('a revoked shared link returns 410 and never serves the plan', async () => {
    const share = (await ana.ok<{ share: { id: number; token: string } }>(ana.post('/api/shares', { tabs: ['*'] }))).share;
    expect((await t.client().get(`/api/share/${share.token}`)).statusCode).toBe(200);
    await ana.ok(ana.post(`/api/shares/${share.id}/revoke`, {}));
    const r = await t.client().get(`/api/share/${share.token}`);
    expect(r.statusCode).toBe(410);
    expect(codeOf(r)).toBe('share-gone');
  });
  it('an expired shared link never returns the protected document', async () => {
    const share = (await ana.ok<{ share: { id: number; token: string } }>(ana.post('/api/shares', { tabs: ['*'], expiresAt: new Date(Date.now() + 120_000).toISOString() }))).share;
    await t.db.kysely.updateTable('shares').set({ expires_at: new Date(Date.now() - 1_000).toISOString() }).where('id', '=', share.id).execute();
    const r = await t.client().get(`/api/share/${share.token}`);
    expect(r.statusCode).toBe(410);
    expect(codeOf(r)).toBe('share-gone');
  });
  it('a foreign account cannot fetch another user’s private attachment', async () => {
    const line = uid('securityline'); const step = uid('securitystep');
    const p = await ana.ok<{ rev: number }>(ana.get('/api/plan'));
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops: [
      { op: 'line.create', uid: line, line: { name: 'Personal' } },
      { op: 'step.create', uid: step, line, step: { title: 'Document' } },
    ] }));
    const uploaded = await ana.ok<{ attachment: { uid: string } }>(ana.send('POST', `/api/steps/${step}/attachments`, Buffer.from('safe-text'), { 'content-type': 'text/plain', 'x-file-name': 'private.txt' }));
    expect((await ana.get(`/api/attachments/${uploaded.attachment.uid}`)).statusCode).toBe(200);
    expect((await another.get(`/api/attachments/${uploaded.attachment.uid}`)).statusCode).not.toBe(200);
  });
  it('the public configuration never contains instance secrets or credential values', async () => {
    const res = await t.client().get('/api/config');
    expect(res.statusCode).toBe(200);
    for (const secretValue of [GATEWAY, secret, ADMIN.password, ANA.password]) expect(res.body).not.toContain(secretValue);
  });
  it('malformed YAML does not replace the existing plan or increment its revision', async () => {
    const before = await ana.ok<{ rev: number }>(ana.get('/api/plan'));
    const payload = 'format: 8\nplan: { title: "New" }\nlines: [*unresolvedAlias]\n';
    const r = await ana.post('/api/plan/upload/preview', { text: payload, intent: 'replace' });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    const after = await ana.ok<{ rev: number }>(ana.get('/api/plan'));
    expect(after.rev).toBe(before.rev);
  });
});
