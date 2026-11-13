import { evaluatePlan, type PlanResponse, type UploadPreviewResponse } from '@plan/core';
import { loadPlanDocument } from '@plan/core/file';
import { Deadline } from '../src/services/ack.ts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

/** Bulk completions must follow the same availability rules as individual actions. */
const U = {
  plan: uid('selectionplan'),
  line: uid('selectionline'),
  a: uid('selectiona'),
  b: uid('selectionb'),
  c: uid('selectionc'),
};

const YAML = `format: 8
plan:
  uid: ${U.plan}
  title: Bulk selection rules
  start: "2026-11-01"
lines:
  - uid: ${U.line}
    id: LINE
    name: Steps
    goal: C
    steps:
      - { uid: ${U.a}, id: A, title: First action }
      - { uid: ${U.b}, id: B, title: Second action, requires: A }
      - { uid: ${U.c}, id: C, title: Conditionally blocked action, blocked_if: "A and not B" }
`;

const steps = (...ids: Array<keyof Pick<typeof U, 'a' | 'b' | 'c'>>) => ({ steps: ids.map((id) => ({ uid: U[id], version: 0 })) });

describe('bulk completion with changing availability', () => {
  let t: TestApp;
  let ana: Client;

  beforeEach(async () => {
    t = await startApp();
    ana = await t.login(ANA);
    const preview = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { text: YAML }));
    await ana.ok(ana.post('/api/plan/upload/apply', { text: YAML, token: preview.token }));
  });
  afterEach(async () => t.close());

  it('rejects A and C together when completing A blocks C, without saving either change', async () => {
    const before = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const plan = loadPlanDocument(before.document).plan;
    if (!plan) throw new Error('Could not load test plan');
    const initial = evaluatePlan(plan, {}, new Date());
    expect(initial.nodes['A']?.status).toBe('available');
    expect(initial.nodes['C']?.status).toBe('available');

    const response = await ana.post('/api/state/complete-selection', steps('a', 'c'));
    expect(response.statusCode).toBe(409);
    expect(codeOf(response)).toBe('state-conflict');

    // The whole selection is transactional: A must roll back when C becomes blocked.
    const after = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(after.nodes).toEqual(before.nodes);
    expect(after.seq).toBe(before.seq);
    expect(after.seqHash).toBe(before.seqHash);
  });

  it('rolls back an expired bulk operation and releases the account lock for a subsequent write', async () => {
    const account = await t.deps.accounts.byUsername(ANA.username);
    if (!account) throw new Error('Expected test account');
    const requests = [{ intent: { type: 'check' as const, nodeId: U.a }, version: 0 }];
    await expect(t.deps.plans.completeSelection(account.id, requests, new Deadline(Date.now() - 1))).rejects.toThrow();
    const afterRejection = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(afterRejection.nodes[U.a]?.checked ?? false).toBe(false);
    const valid = await ana.post('/api/state/complete-selection', steps('a'));
    expect(valid.statusCode).toBe(200);
    const afterSuccess = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(afterSuccess.nodes[U.a]).toMatchObject({ checked: true, version: 1 });
  });

  it('re-evaluates after each completion so A, B, C can complete in order', async () => {
    const response = await ana.post('/api/state/complete-selection', steps('a', 'b', 'c'));
    expect(response.statusCode).toBe(200);
    const result = response.json() as { records: Record<string, { checked: boolean; version: number }> };
    for (const id of [U.a, U.b, U.c]) expect(result.records[id]).toMatchObject({ checked: true, version: 1 });

    const after = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    for (const id of [U.a, U.b, U.c]) expect(after.nodes[id]).toMatchObject({ checked: true, version: 1 });
  });
});
