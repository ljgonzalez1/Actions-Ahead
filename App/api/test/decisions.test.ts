import type { IntentResponse, PlanResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

let app: TestApp;
let owner: Client;
beforeAll(async () => {
  app = await startApp();
  owner = await app.login(ANA);
});
afterAll(async () => app.close());

it('persists independent option states across sessions and guards cardinality edits', async () => {
  const id = uid('choice');
  const text = `format: 8
plan: { title: Decide }
lines:
  - id: LINE
    name: Routes
    steps:
      - { uid: "${id}", id: CHOOSE, title: Choose, type: decision, decision_mode: many, options: [North, East, West] }
`;
  const preview = await owner.ok<UploadPreviewResponse>(owner.post('/api/plan/upload/preview', { text }));
  await owner.ok(owner.post('/api/plan/upload/apply', { text, token: preview.token }));
  const discarded = await owner.ok<IntentResponse>(owner.post('/api/state/intent', {
    version: 0, intent: { type: 'discard-option', nodeId: id, option: 'West' },
  }));
  expect(discarded.records[id]).toMatchObject({ decision: { confirmed: [], discarded: ['West'] }, version: 1, doneAt: null });

  const other = await app.login(ANA);
  const decided = await other.ok<IntentResponse>(other.post('/api/state/intent', {
    version: 1, intent: { type: 'decide', nodeId: id, options: ['North', 'East'] },
  }));
  expect(decided.records[id]).toMatchObject({ decision: { confirmed: ['North', 'East'], discarded: ['West'] }, version: 2 });
  expect(decided.records[id]?.doneAt).toEqual(expect.any(String));
  const stale = await owner.post('/api/state/intent', { version: 1, intent: { type: 'restore-option', nodeId: id, option: 'West' } });
  expect(codeOf(stale)).toBe('state-conflict');

  const snapshot = await owner.ok<PlanResponse>(owner.get('/api/plan'));
  expect(snapshot.nodes[id]).toEqual(decided.records[id]);
  const invalid = await owner.post('/api/plan/edit', {
    rev: snapshot.rev, ops: [{ op: 'step.update', uid: id, set: { decision_mode: 'one' } }],
  });
  expect(codeOf(invalid)).toBe('plan-invalid');
  const after = await owner.ok<PlanResponse>(owner.get('/api/plan'));
  expect(after.rev).toBe(snapshot.rev);
  expect(after.nodes[id]).toEqual(snapshot.nodes[id]);
});
