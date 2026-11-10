import type { PlanResponse, UploadPreviewResponse } from '@plan/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ANA, startApp, uid, type Client, type TestApp } from './helpers.ts';

const U = { plan: uid('xor-plan'), line: uid('xor-line'), a: uid('xor-a'), b: uid('xor-b'), c: uid('xor-c') };
const source = (active = false) => `format: 8
plan:
  uid: ${U.plan}
  title: Recurso exclusivo
  start: '2026-11-01'
lines:
  - uid: ${U.line}
    id: TASKS
    name: Tareas
    goal: C
    steps:
      - uid: ${U.a}
        id: A
        title: Primer ocupante
        xor: { group: corredor }
        blocks:
          targets:
            - step: ${U.c}
          reason: Uso del corredor
${active ? '        state: { phase: doing }\n' : ''}      - uid: ${U.b}
        id: B
        title: Segundo ocupante
        xor: { group: corredor }
${active ? '        state: { phase: doing }\n' : ''}      - uid: ${U.c}
        id: C
        title: Destino
`;
let app: TestApp;
let client: Client;
const snap = () => client.ok<PlanResponse>(client.get('/api/plan'));
const intent = (id: string, phase: 'doing' | 'cancelled' | null, version = 0) => client.post('/api/state/intent', { intent: { type: 'phase', nodeId: id, phase }, version });
const upload = async (text: string) => {
  const p = await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview', { text }));
  return client.post('/api/plan/upload/apply', { text, token: p.token });
};

beforeEach(async () => {
  app = await startApp();
  client = await app.login(ANA);
  expect((await upload(source())).statusCode).toBe(200);
});
afterEach(async () => app.close());

describe('transactional blocking and exclusive acquisitions', () => {
  it('serializes simultaneous claims: only one step may be doing', async () => {
    await Promise.all([intent(U.a, 'doing'), intent(U.b, 'doing')]);
    const state = (await snap()).nodes;
    expect([state[U.a]?.phase, state[U.b]?.phase].filter((p) => p === 'doing')).toHaveLength(1);
    const occupant = state[U.a]?.phase === 'doing' ? U.a : U.b;
    const other = occupant === U.a ? U.b : U.a;
    expect((await intent(occupant, null, 1)).statusCode).toBe(200);
    expect((await intent(other, 'doing', 0)).statusCode).toBe(200);
    expect((await snap()).nodes[other]?.phase).toBe('doing');
  });

  it('blocks direct progress on a controlled step and releases it after the controller completes', async () => {
    await client.ok(intent(U.a, 'doing'));
    const denied = await client.post('/api/state/intent', { intent: { type: 'check', nodeId: U.c }, version: 0 });
    expect(denied.statusCode).toBe(200);
    expect(Object.keys((denied.json() as { records: Record<string, unknown> }).records)).toHaveLength(0);
    const checked = await client.post('/api/state/intent', { intent: { type: 'check', nodeId: U.a }, version: 1 });
    expect(checked.statusCode).toBe(200);
    const accepted = await client.post('/api/state/intent', { intent: { type: 'check', nodeId: U.c }, version: 0 });
    expect(accepted.statusCode).toBe(200);
    expect((await snap()).nodes[U.c]?.checked).toBe(true);
  });

  it('rejects a YAML upload that declares conflicting exclusive occupations atomically', async () => {
    const before = await snap();
    const preview = await client.post('/api/plan/upload/preview', { text: source(true) });
    if (preview.statusCode === 200) {
      const token = (preview.json() as UploadPreviewResponse).token;
      const result = await client.post('/api/plan/upload/apply', { text: source(true), token });
      expect(result.statusCode).toBeGreaterThanOrEqual(400);
    } else expect(preview.statusCode).toBeGreaterThanOrEqual(400);
    expect((await snap()).rev).toBe(before.rev);
  });
});
