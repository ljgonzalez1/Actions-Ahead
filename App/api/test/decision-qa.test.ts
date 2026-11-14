import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluatePlan, type PlanResponse, type UploadPreviewResponse } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

const U = { p: uid('qa-dec-plan'), l: uid('qa-dec-line'), d: uid('qa-decision'), n: uid('qa-route-n'), s: uid('qa-route-s'), e: uid('qa-route-e'), north: uid('qa-north-step'), south: uid('qa-south-step'), both: uid('qa-both-step'), either: uid('qa-either-step') };
const doc = (selection: 'single' | 'multiple' = 'multiple') => `format: 8
plan: { uid: ${U.p}, title: QA decisions, start: '2026-11-11' }
lines:
  - uid: ${U.l}
    id: ROUTES
    name: Routes
    steps:
      - uid: ${U.d}
        id: DEC
        title: Choose a route
        type: decision
        selection: ${selection}
        options:
          - { uid: ${U.n}, name: North }
          - { uid: ${U.s}, name: South }
          - { uid: ${U.e}, name: East }
      - { uid: ${U.north}, id: N, title: North route, requires: 'DEC=«North»' }
      - { uid: ${U.south}, id: S, title: South route, requires: 'DEC=«South»' }
      - { uid: ${U.both}, id: BOTH, title: Both routes, requires: 'DEC=«North» and DEC=«South»' }
      - { uid: ${U.either}, id: EITHER, title: Either, requires: 'DEC=«North» or DEC=«South»' }
`;
let t: TestApp;
let first: Client;
let second: Client;
const snapshot = () => first.ok<PlanResponse>(first.get('/api/plan'));
const statuses = (snapshot: PlanResponse) => {
  const parsed = loadPlanText(doc(), { now: new Date('2026-11-11T15:00:00Z') });
  expect(parsed.ok).toBe(true);
  const decision = snapshot.nodes[U.d];
  if (!decision) throw new Error('Decision state missing from API response');
  return evaluatePlan(parsed.plan!, { DEC: decision }, new Date('2026-11-11T15:00:00Z')).nodes;
};
const change = (c: Client, type: 'choose' | 'discard' | 'restore', option: string, version: number) =>
  c.post('/api/state/intent', { intent: { type, nodeId: U.d, option }, version });

beforeEach(async () => {
  t = await startApp();
  [first, second] = await Promise.all([t.login(ANA), t.login(ANA)]);
  const yaml = doc();
  const preview = await first.ok<UploadPreviewResponse>(first.post('/api/plan/upload/preview', { text: yaml }));
  await first.ok(first.post('/api/plan/upload/apply', { text: yaml, token: preview.token }));
});
afterEach(async () => t.close());

describe('AP2 decision QA: independent options, simultaneous devices and exclusions', () => {
  it('serializes two simultaneous changes to the same decision version', async () => {
    const results = await Promise.all([change(first, 'choose', 'North', 0), change(second, 'choose', 'South', 0)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const snap = await snapshot();
    const chosen = snap.nodes[U.d]?.choices;
    expect(chosen).toHaveLength(1);
    const missing = chosen?.includes(U.n) ? 'South' : 'North';
    const secondWrite = await change(second, 'choose', missing, 1);
    expect(secondWrite.statusCode).toBe(200);
    const after = await snapshot();
    expect(after.nodes[U.d]?.choices).toHaveLength(2);
    expect(statuses(after)['BOTH']?.status).toBe('available');
  });

  it('never silently discards a selected option, and preserves other branch progress', async () => {
    await first.ok(change(first, 'choose', 'North', 0));
    const attempt = await second.post('/api/state/intent', { intent: { type: 'discard', nodeId: U.d, option: 'North' }, version: 1 });
    expect(attempt.statusCode).toBe(409);
    expect(codeOf(attempt)).toBe('option-selected');
    await first.ok(change(first, 'discard', 'East', 1));
    const snap = await snapshot();
    expect(snap.nodes[U.d]?.choices).toEqual([U.n]);
    expect(snap.nodes[U.d]?.discarded).toEqual([U.e]);
    expect(statuses(snap)['N']?.status).toBe('available');
    expect(statuses(snap)['S']?.status).toBe('locked');
    expect(statuses(snap)['EITHER']?.status).toBe('available');
    await first.ok(change(first, 'restore', 'East', 2));
    expect((await snapshot()).nodes[U.d]?.discarded).toEqual([]);
  });
});
