import { REMOVE_LINES_CONFIRMATION, REPLACE_CONFIRMATIONS, SHARES } from '@plan/config';
import type { CorrectionPreview, PlanResponse, StepAttempts, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partYaml } from '../../shared/core/test/partFixture.ts';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

let app: TestApp;
let client: Client;
beforeAll(async () => {
  app = await startApp();
  client = await app.login(ANA);
});
afterAll(async () => app.close());

const keys = { plan: uid('regressionplan'), line: uid('regressionline'), extra: uid('regressionother'), a: uid('first'), b: uid('next'), c: uid('last'), timer: uid('timer'), retry: uid('retry') };
const plan = `format: 8
plan: { uid: ${keys.plan}, title: Ensayo, timezone: UTC }
lines:
  - uid: ${keys.line}
    id: MAIN
    name: Principal
    steps:
      - { uid: ${keys.a}, id: A, title: Iniciar }
      - { uid: ${keys.b}, id: B, title: Desbloquear, requires: A }
      - { uid: ${keys.c}, id: C, title: Continuar, blocked_if: A and not B }
      - { uid: ${keys.timer}, id: T, title: Temporizador, type: wait, auto_complete: '2100-06-01 05:00' }
      - { uid: ${keys.retry}, id: M, title: Intento, requires: none, restarts: M }
  - { uid: ${keys.extra}, id: EXTRA, name: Opcional, steps: [{ id: EXTRA1, title: Tarea adicional }] }
`;

async function replace(): Promise<void> {
  const preview = await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview', { text: plan, intent: 'replace' }));
  await client.ok(client.post('/api/plan/upload/apply', { text: plan, intent: 'replace', token: preview.token, confirmations: REPLACE_CONFIRMATIONS }));
}

describe('review regressions', () => {
  it('rejects the entire selection when completing A blocks C', async () => {
    await replace();
    const before = await client.ok<PlanResponse>(client.get('/api/plan'));
    const response = await client.post('/api/state/complete-selection', { steps: [{ uid: keys.a, version: 0 }, { uid: keys.c, version: 0 }] }, { 'x-op-id': 'blocked-selection' });
    expect(response.statusCode).toBe(409);
    expect(codeOf(response)).toBe('state-conflict');
    const after = await client.ok<PlanResponse>(client.get('/api/plan'));
    expect(after.seq).toBe(before.seq);
    expect(after.nodes).toEqual(before.nodes);
  });

  it('previews the same explicit removal in a single file and across two parts', async () => {
    await replace();
    const head = `format: 8\nplan: { uid: ${keys.plan} }\nmode: lines\n`;
    const first = `${head}remove_lines: [EXTRA]\nlines: []\n`;
    const second = `${head}lines:\n  - { id: NEW, name: Nueva, steps: [{ id: NEW1, title: Revisar }] }\n`;
    const single = first.replace('lines: []\n', '') + second.slice(second.indexOf('lines:'));
    const files = [first, second].map((text, i) => ({ name: `ajuste.part${i + 1}.yaml`, text: partYaml(text, keys.plan, 'ajuste', i + 1, 2, i) }));
    const body = { files, intent: 'modify' };
    const fromSingle = await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview', { text: single, intent: 'modify' }));
    const fromParts = await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview', body));
    expect(fromParts.stats).toEqual(fromSingle.stats);
    expect(fromParts.summary.items.map(({ code }) => code)).toEqual(fromSingle.summary.items.map(({ code }) => code));
    expect(fromParts.removedLines).toBe(1);
    expect(codeOf(await client.post('/api/plan/upload/apply', { ...body, token: fromParts.token }))).toBe('invalid-body');
    await client.ok(client.post('/api/plan/upload/apply', { ...body, token: fromParts.token, confirmations: [REMOVE_LINES_CONFIRMATION] }));
    expect((await client.ok<PlanResponse>(client.get('/api/plan'))).document.lines.map((line) => line.id)).toEqual(['MAIN', 'NEW']);
  });

  it('keeps a full history of revoked links without exhausting active slots', async () => {
    const actor = await app.db.kysely.selectFrom('users').select(['id', 'username']).where('username', '=', ANA.username).executeTakeFirstOrThrow();
    for (let i = 0; i < SHARES.maxPerUser; i++) {
      const link = await app.deps.shares.create(actor, { tabs: ['*'] }, '127.0.0.1');
      await app.deps.shares.revoke(actor, link.id, '127.0.0.1');
    }
    const link = await app.deps.shares.create(actor, { tabs: ['*'] }, '127.0.0.1');
    const history = await app.deps.shares.list(actor.id);
    expect(history.filter((entry) => !!entry.revokedAt)).toHaveLength(SHARES.maxPerUser);
    expect(history.some((entry) => entry.id === link.id && entry.revokedAt === null)).toBe(true);
  });

  it('binds corrections to the reviewed head and preserves a reopened timer past its due time', async () => {
    await replace();
    const initial = await client.ok<PlanResponse>(client.get('/api/plan'));
    const request = { uid: keys.timer, version: initial.nodes[keys.timer]?.version ?? 0, target: 'done' };
    const inspect = (body: typeof request) => client.ok<CorrectionPreview>(client.post('/api/state/correction/preview', body));
    const first = await inspect(request);
    expect(first.timer).toBe('2100-06-01T05:00:00.000Z');
    expect(first.token).toBeTruthy();
    await client.ok(client.post('/api/state/intent', { version: initial.nodes[keys.a]?.version ?? 0, intent: { type: 'check', nodeId: keys.a } }));
    const stale = await client.post('/api/state/correction/apply', { ...request, token: first.token, reason: 'Verified externally' });
    expect(codeOf(stale)).toBe('state-conflict');
    const corrected = await inspect(request);
    await client.ok(client.post('/api/state/correction/apply', { ...request, token: corrected.token, reason: 'Verified externally' }));
    const pending = { ...request, version: request.version + 1, target: 'pending' };
    const review = await inspect(pending);
    await client.ok(client.post('/api/state/correction/apply', { ...pending, token: review.token, reason: 'Reopened after a correction' }));
    const actor = await app.db.kysely.selectFrom('users').select('id').where('username', '=', ANA.username).executeTakeFirstOrThrow();
    await app.deps.plans.persistTimers(actor.id, new Date('2100-06-01T05:01:00Z'));
    const next = await client.ok<PlanResponse>(client.get('/api/plan'));
    expect(next.nodes[keys.timer]).toMatchObject({ checked: false, timerPaused: true, version: request.version + 2 });
    const log = await app.db.kysely.selectFrom('audit_log').select('detail').where('action', '=', 'step-correction').where('user_id', '=', actor.id).execute();
    expect(log.map(({ detail }) => JSON.parse(detail))).toEqual(expect.arrayContaining([expect.objectContaining({ uid: keys.timer, to: 'done', reason: 'Verified externally' })]));
  });

  it('records one attempt per operation and ends a same-node retry on completion', async () => {
    await replace();
    const initial = await client.ok<PlanResponse>(client.get('/api/plan'));
    const version = initial.nodes[keys.retry]?.version ?? 0;
    const request = { version, intent: { type: 'retry', nodeId: keys.retry } };
    const operation = { 'x-op-id': 'retry-once' };
    const first = await client.ok(client.post('/api/state/intent', request, operation));
    expect(await client.ok(client.post('/api/state/intent', request, operation))).toEqual(first);
    await client.ok(client.post('/api/state/intent', { version: version + 1, intent: { type: 'check', nodeId: keys.retry } }));
    const entries = await client.ok<StepAttempts>(client.get(`/api/state/${keys.retry}/attempts`));
    expect(entries.entries.map(({ attempt, outcome }) => [attempt, outcome])).toEqual([[2, 'done'], [1, 'retry']]);
    expect((await client.ok<PlanResponse>(client.get('/api/plan'))).nodes[keys.retry]).toMatchObject({ checked: true, iteration: 1 });
  });
});
