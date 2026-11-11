import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANA, GATEWAY, codeOf, startApp, type TestApp } from './helpers.ts';

/** Independent HTTP contract: requests do not import React or frontend stores. */
let testApp: TestApp;
beforeAll(async () => { testApp = await startApp({ CORS_ORIGINS: 'https://external-client.example' }); });
afterAll(async () => { await testApp.close(); });

describe('external HTTP client contract', () => {
  it('serves unauthenticated liveness and rejects private plan snapshots', async () => {
    const client = testApp.client();
    expect((await client.get('/api/ping')).statusCode).toBe(204);
    expect((await client.get('/api/plan')).statusCode).toBe(401);
  });
  it('returns a revision and an independently usable synchronization head', async () => {
    const client = await testApp.login(ANA);
    const plan = await client.ok<{ rev: number; seq: number; seqHash: string }>(client.get('/api/plan'));
    expect(Number.isSafeInteger(plan.rev)).toBe(true);
    const answer = await client.get(`/api/sync?seq=${plan.seq}&hash=${encodeURIComponent(plan.seqHash)}`);
    expect(answer.statusCode).toBe(200);
  });
  it('enforces CSRF origins on session writes regardless of the CORS allowlist', async () => {
    const client = await testApp.login(ANA);
    const denied = await client.post('/api/plan/edit', { rev: -1, ops: [] }, { origin: 'https://malicious.example' });
    expect(denied.statusCode).toBe(403);
    expect(codeOf(denied)).toBe('forbidden');
  });
  it('does not reveal internal routes or private plan data without the gateway key', async () => {
    const r = await testApp.app.inject({ method: 'GET', url: '/api/plan', headers: { host: 'localhost' } });
    expect(r.statusCode).not.toBe(200);
    // A stale client must not acquire a session simply from an Origin header.
    const auth = await testApp.app.inject({ method: 'GET', url: '/api/config', headers: { host: 'localhost', origin: 'https://external-client.example', 'x-gateway-key': GATEWAY } });
    expect(auth.statusCode).toBe(200);
  });
});
