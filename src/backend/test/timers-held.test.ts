import type { PlanResponse, UploadPreviewResponse } from '@plan/core';
import { FORMAT_VERSION, PLATFORM } from '@plan/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANA, startApp, uid, type Client, type TestApp } from './helpers.ts';

/**
 * REQ_BLOCKING_EVAL × REQ_TIMERS_AUTO: a timer whose time comes while an active blocking event
 * holds it back is never completed by the server during the block; its job stays pending (checked
 * again while the end of the block is unknown) and completes it once the block is released, at the
 * instant of its own time.
 */

let t: TestApp;
let ana: Client;
/** The clock of the timer jobs (the requests use the real one) */
let clock = Date.now();
beforeAll(async () => {
  t = await startApp({}, undefined, { now: () => clock });
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

const day = (offsetDays: number): string => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const U = { plan: uid('planheld'), line: uid('lineheld'), wait: uid('stepheldwait'), ctrl: uid('stepheldctrl') };

const yaml = `format: ${FORMAT_VERSION}
plan:
  uid: "${U.plan}"
  title: Held timers
  start: "${day(-3)}"
lines:
  - uid: "${U.line}"
    id: L
    name: Delivery
    steps:
      - { uid: "${U.wait}", id: WAIT, type: wait, title: Wait for the truck, date: "${day(1)} 05:00" }
      - { uid: "${U.ctrl}", id: AUDIT, title: Audit the dock, blocks: { targets: [WAIT], when: doing } }
`;

const plan = () => ana.ok<PlanResponse>(ana.get('/api/plan'));
const intent = async (body: Record<string, unknown>) => {
  const p = await plan();
  return ana.ok(ana.post('/api/state/intent', { intent: body, version: p.nodes[String(body['nodeId'])]?.version ?? 0 }));
};

describe('timers held back by a block', () => {
  it('the job waits while the controller is doing and completes the timer after the release, at its own instant', async () => {
    const preview = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { files: [{ name: 'tasks.yaml', text: yaml }], intent: 'replace' }));
    await ana.ok(ana.post('/api/plan/upload/apply', { token: preview.token, confirmations: ['replace-plan', 'lose-content'] }));
    await intent({ type: 'start', nodeId: U.ctrl });
    const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    const job = async () => t.db.kysely.selectFrom('timer_jobs').selectAll().where('user_id', '=', userId).where('node_uid', '=', U.wait).executeTakeFirstOrThrow();
    expect(await job()).toMatchObject({ status: 'pending' });

    // Its time comes while the audit is in progress: held, so the job is postponed (never completed)
    clock = Date.now() + 2 * 86_400_000;
    const first = await t.deps.timers.runDue();
    expect(first).toMatchObject({ postponed: 1, done: 0 });
    expect(await job()).toMatchObject({ status: 'pending', result: 'held', due_at: new Date(clock + PLATFORM.timers.heldRetryMs).toISOString() });
    expect((await plan()).nodes[U.wait]?.checked ?? false).toBe(false);

    // The audit ends: the write schedules the job again at the timer's own instant and the sweep completes it
    await intent({ type: 'check', nodeId: U.ctrl });
    const due = await job();
    expect(due.status).toBe('pending');
    expect(Date.parse(due.due_at)).toBeLessThanOrEqual(clock);
    expect(await t.deps.timers.runDue()).toMatchObject({ done: 1 });
    const after = await plan();
    expect(after.nodes[U.wait]?.checked).toBe(true);
    expect(after.nodes[U.wait]?.doneAt).toBe(due.due_at);
  });
});
