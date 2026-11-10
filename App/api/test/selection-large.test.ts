import type { UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Deadline } from '../src/services/ack.ts';
import { ANA, startApp, uid, type Client, type TestApp } from './helpers.ts';

/** A large independent plan must not cause a full-plan reevaluation per selected step. */
const COUNT = 5_001;
const uidOf = (index: number): string => uid(`selectionlarge${index}`);
const largeYaml = `format: 8
plan:
  uid: ${uid('selectionlargeplan')}
  title: Bulk completion cost
lines:
  - uid: ${uid('selectionlargeline')}
    id: BULK
    name: Independent tasks
    steps:
${Array.from({ length: COUNT }, (_, index) => `      - { uid: ${uidOf(index)}, id: STEP${index}, title: Action ${index} }`).join('\n')}
`;

/** Server deadline and account lock are also tested on an oversized graph. */
describe('large-plan bulk completion and lock cleanup', () => {
  let t: TestApp;
  let ana: Client;
  let userId: number;

  beforeAll(async () => {
    t = await startApp();
    ana = await t.login(ANA);
    const user = await t.deps.accounts.byUsername(ANA.username);
    if (!user) throw new Error('No test account');
    userId = user.id;
    const preview = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { text: largeYaml }));
    await ana.ok(ana.post('/api/plan/upload/apply', { text: largeYaml, token: preview.token }));
  }, 90_000);
  afterAll(async () => { if (t) await t.close(); });

  it('completes 100 unrelated tasks within one major acknowledgment instead of 100 full graph scans', async () => {
    const steps = Array.from({ length: 100 }, (_, index) => ({ uid: uidOf(index), version: 0 }));
    const started = performance.now();
    const response = await ana.post('/api/state/complete-selection', { steps });
    const durationMs = performance.now() - started;
    expect(response.statusCode).toBe(200);
    expect(durationMs).toBeLessThan(30_000);
    const result = response.json() as { records: Record<string, { checked: boolean; version: number }> };
    expect(Object.keys(result.records)).toHaveLength(100);
    for (const step of steps) expect(result.records[step.uid]).toMatchObject({ checked: true, version: 1 });
  }, 45_000);

  it('rolls back an expired write and releases the lock for the next valid request', async () => {
    await expect(t.deps.plans.completeSelection(
      userId,
      [{ intent: { type: 'check', nodeId: uidOf(200) }, version: 0 }],
      new Deadline(Date.now() - 1),
    )).rejects.toThrow();
    const response = await ana.post('/api/state/complete-selection', { steps: [{ uid: uidOf(201), version: 0 }] });
    expect(response.statusCode).toBe(200);
    const result = response.json() as { records: Record<string, { checked: boolean; version: number }> };
    expect(result.records[uidOf(201)]).toMatchObject({ checked: true, version: 1 });
  }, 45_000);
});
