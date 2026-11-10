import type { IntentResponse, PlanResponse, UploadPreviewResponse } from '@plan/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

const U = { plan: uid('routes-plan'), line: uid('routes-line'), decision: uid('routes-decision'), n: uid('route-north'), s: uid('route-south'), e: uid('route-east') };
const plan = (selection: 'single' | 'multiple' = 'multiple', explicitState = '') => `format: 8
plan:
  uid: ${U.plan}
  title: Rutas
  start: '2026-11-01'
lines:
  - uid: ${U.line}
    id: LINE
    name: Rutas
    goal: FIN
    steps:
      - uid: ${U.decision}
        id: DEC
        title: Elegir
        type: decision
        selection: ${selection}
        options:
          - { uid: ${U.n}, name: Norte }
          - { uid: ${U.s}, name: Sur }
          - { uid: ${U.e}, name: Este }
${explicitState ? `        state: ${explicitState}\n` : ''}      - { id: NORTE, title: Camino norte, requires: 'DEC=Norte' }
      - { id: SUR, title: Camino sur, requires: 'DEC=Sur' }
      - { id: FIN, title: Meta, requires: 'DEC=Norte or DEC=Sur' }
`;

let app: TestApp;
let client: Client;
const snapshot = () => client.ok<PlanResponse>(client.get('/api/plan'));
const act = (type: 'choose' | 'discard' | 'restore', option: string, version: number) => client.post('/api/state/intent', { intent: { type, nodeId: U.decision, option }, version });
const upload = async (text: string) => {
  const p = await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview', { text }));
  return client.post('/api/plan/upload/apply', { text, token: p.token });
};

beforeEach(async () => {
  app = await startApp();
  client = await app.login(ANA);
  const result = await upload(plan());
  expect(result.statusCode).toBe(200);
});
afterEach(async () => app.close());

describe('persistent multi-route decisions', () => {
  it('stores independent selections and reversible exclusions by option UID', async () => {
    let result = await client.ok<IntentResponse>(act('choose', 'Norte', 0));
    expect(result.records[U.decision]?.choices).toEqual([U.n]);
    result = await client.ok<IntentResponse>(act('choose', 'Sur', 1));
    expect(result.records[U.decision]?.choices).toEqual([U.n, U.s]);
    result = await client.ok<IntentResponse>(act('discard', 'Este', 2));
    expect(result.records[U.decision]?.discarded).toEqual([U.e]);
    const before = await snapshot();
    expect(before.nodes[U.decision]?.choices).toEqual([U.n, U.s]);
    expect(before.nodes[U.decision]?.discarded).toEqual([U.e]);
    const old = await act('restore', 'Este', 2);
    expect(old.statusCode).toBe(409);
    expect(codeOf(old)).toBe('state-conflict');
    result = await client.ok<IntentResponse>(act('restore', 'Este', 3));
    expect(result.records[U.decision]?.discarded).toEqual([]);
    const after = await snapshot();
    expect(after.nodes[U.decision]?.choices).toEqual([U.n, U.s]);
    expect(after.nodes[U.decision]?.discarded).toEqual([]);
  });

  it('rejects discarding a currently selected option without changing state', async () => {
    await client.ok(act('choose', 'Norte', 0));
    const before = await snapshot();
    const rejected = await act('discard', 'Norte', 1);
    expect(rejected.statusCode).toBe(409);
    expect(codeOf(rejected)).toBe('option-selected');
    const after = await snapshot();
    expect(after.nodes[U.decision]).toEqual(before.nodes[U.decision]);
  });

  it('keeps an invalid discard atomic and permits deselect, discard, and restore afterward', async () => {
    await client.ok(act('choose', 'Norte', 0));
    await client.ok(act('choose', 'Sur', 1));
    const before = await snapshot();
    const stale = await act('discard', 'Norte', 1);
    expect(stale.statusCode).toBe(409);
    expect(codeOf(stale)).toBe('state-conflict');
    const rejected = await act('discard', 'Norte', 2);
    expect(rejected.statusCode).toBe(409);
    expect(codeOf(rejected)).toBe('option-selected');
    expect((await snapshot()).nodes[U.decision]).toEqual(before.nodes[U.decision]);

    const unchosen = await client.ok<IntentResponse>(act('choose', 'Norte', 2));
    expect(unchosen.records[U.decision]?.choices).toEqual([U.s]);
    const discarded = await client.ok<IntentResponse>(act('discard', 'Norte', 3));
    expect(discarded.records[U.decision]?.choices).toEqual([U.s]);
    expect(discarded.records[U.decision]?.discarded).toEqual([U.n]);
    const restored = await client.ok<IntentResponse>(act('restore', 'Norte', 4));
    expect(restored.records[U.decision]?.choices).toEqual([U.s]);
    expect(restored.records[U.decision]?.discarded).toEqual([]);
  });

  it('rejects discarding the selected route in single-choice mode', async () => {
    const source = plan('single');
    const preview = await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview', { text: source, intent: 'modify' }));
    await client.ok(client.post('/api/plan/upload/apply', { text: source, intent: 'modify', token: preview.token }));
    await client.ok(act('choose', 'Norte', 0));
    const before = await snapshot();
    const rejected = await act('discard', 'Norte', 1);
    expect(rejected.statusCode).toBe(409);
    expect(codeOf(rejected)).toBe('option-selected');
    expect((await snapshot()).nodes[U.decision]).toEqual(before.nodes[U.decision]);
  });

  it('rejects reducing cardinality through YAML upload without resolving existing selections', async () => {
    await client.ok(act('choose', 'Norte', 0));
    await client.ok(act('choose', 'Sur', 1));
    const before = await snapshot();
    const lower = plan('single');
    const p = await client.post('/api/plan/upload/preview', { text: lower, intent: 'modify' });
    if (p.statusCode < 400) {
      const preview = p.json() as UploadPreviewResponse;
      const result = await client.post('/api/plan/upload/apply', { text: lower, intent: 'modify', token: preview.token });
      expect(result.statusCode).toBe(409);
      expect(codeOf(result)).toBe('state-conflict');
    } else {
      // A preview may reject unsafe cardinality changes before reaching the atomic apply.
      expect(p.statusCode).toBeGreaterThanOrEqual(400);
    }
    const after = await snapshot();
    expect(after.nodes[U.decision]?.choices).toEqual(before.nodes[U.decision]?.choices);
    expect(after.document?.lines[0]?.steps[0]?.selection).toBe('multiple');
  });

  it('requires an explicitly resolved selection when changing multiple to single', async () => {
    await client.ok(act('choose', 'Norte', 0));
    await client.ok(act('choose', 'Sur', 1));
    const reduced = plan('single', '{ choice: Norte }');
    const preview = await client.post('/api/plan/upload/preview', { text: reduced, intent: 'modify' });
    expect(preview.statusCode).toBe(200);
    const token = (preview.json() as UploadPreviewResponse).token;
    const response = await client.post('/api/plan/upload/apply', { text: reduced, intent: 'modify', token });
    expect(response.statusCode).toBe(200);
    const after = await snapshot();
    expect(after.nodes[U.decision]?.choices).toEqual([U.n]);
    expect(after.nodes[U.decision]?.choice).toBe('Norte');
    expect(after.document?.lines[0]?.steps[0]?.selection).toBe('single');
  });
});
