/** 12.2: the very same intents Kanban dispatches, against real account state and
 * transactional version checks. This is API integration, not a drag/drop browser E2E.
 */
import { EMPTY_RECORD, type Intent, type PlanResponse, type IntentResponse, type UploadPreviewResponse } from '@plan/core';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { ANA, codeOf, startApp, uid, type TestApp, type Client } from './helpers.ts';

const U = {
  plan: uid('kanban-plan'), line: uid('kanban-line'), a: uid('kanban-a'), b: uid('kanban-b'),
  c: uid('kanban-c'), prerequisite: uid('kanban-prerequisite'), future: uid('kanban-future'),
};
const yaml = `format: 8
plan: { uid: ${U.plan}, title: Kanban API }
lines:
  - uid: ${U.line}
    id: KAN
    name: Kanban
    steps:
      - { uid: ${U.a}, id: A, title: Primero }
      - { uid: ${U.prerequisite}, id: PRE, title: Requisito }
      - { uid: ${U.b}, id: B, title: Dependiente, requires: PRE }
      - { uid: ${U.c}, id: C, title: Independiente }
      - { uid: ${U.future}, id: FUTURE, title: Futuro, not_before: 2099-01-01 }
`;
let t: TestApp; let first: Client; let second: Client;
const snap = () => first.ok<PlanResponse>(first.get('/api/plan'));
const act = (who: Client, version: number, intent: Intent) => who.post('/api/state/intent', { version, intent });
const progressOf = (plan: PlanResponse, uid: string) => plan.nodes[uid] ?? { ...EMPTY_RECORD, version: 0 };
beforeAll(async () => {
  t = await startApp();
  first = await t.login(ANA);
  second = await t.login(ANA);
  const p = await first.ok<UploadPreviewResponse>(first.post('/api/plan/upload/preview', { text: yaml }));
  await first.ok(first.post('/api/plan/upload/apply', { text: yaml, token: p.token }));
});
afterAll(async () => t.close());

describe('12.2: Kanban transitions are versioned real API operations', () => {
  it('Todo → Doing → Todo → Done → Todo, preserving the single UID', async () => {
    const start = await snap();
    expect(start.nodes[U.a]).toBeUndefined(); // Untouched steps have implicit version zero.
    expect(start.document.lines.flatMap((line) => line.steps).filter((step) => step.uid === U.a)).toHaveLength(1);
    const doing = await first.ok<IntentResponse>(act(first, 0, { type: 'phase', nodeId: U.a, phase: 'doing' }));
    expect(doing.records[U.a]).toMatchObject({ version: 1, phase: 'doing' });
    const back = await first.ok<IntentResponse>(act(first, 1, { type: 'phase', nodeId: U.a, phase: null }));
    expect(back.records[U.a]).toMatchObject({ version: 2, checked: false });
    expect(back.records[U.a]?.phase ?? null).toBeNull();
    const checked = await first.ok<IntentResponse>(act(first, 2, { type: 'check', nodeId: U.a }));
    expect(checked.records[U.a]).toMatchObject({ version: 3, checked: true });
    const reopened = await first.ok<IntentResponse>(act(first, 3, { type: 'uncheck', nodeId: U.a }));
    expect(reopened.records[U.a]).toMatchObject({ version: 4, checked: false });
    const end = await snap();
    expect(end.nodes[U.a]).toMatchObject({ version: 4, checked: false, doneAt: null });
    expect(end.document.lines.flatMap((line) => line.steps).filter((step) => step.uid === U.a)).toHaveLength(1);
  });
  it('a dependent card stays locked until its prerequisite is complete', async () => {
    const before = await snap();
    const denied = await first.ok<IntentResponse>(act(first, 0, { type: 'check', nodeId: U.b }));
    expect(denied.records).toEqual({});
    expect(denied.seq).toBe(before.seq);
    expect(denied.msg.code).toBe('requirements-pending');
    await first.ok(act(first, 0, { type: 'check', nodeId: U.prerequisite }));
    const allowed = await first.ok<IntentResponse>(act(first, 0, { type: 'phase', nodeId: U.b, phase: 'doing' }));
    expect(allowed.records[U.b]).toMatchObject({ phase: 'doing', version: 1 });
  });
  it('two devices cannot overwrite the same revision silently', async () => {
    const version = progressOf(await snap(), U.c).version;
    const responses = await Promise.all([
      act(first, version, { type: 'phase', nodeId: U.c, phase: 'doing' }),
      act(second, version, { type: 'check', nodeId: U.c }),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(codeOf(responses.find((r) => r.statusCode === 409)!)).toBe('state-conflict');
    const accepted = responses.find((r) => r.statusCode === 200)!.json() as IntentResponse;
    const record = accepted.records[U.c]!;
    expect(record.version).toBe(version + 1);
    const stored = progressOf(await snap(), U.c);
    expect([stored.version, stored.checked, stored.phase]).toEqual([record.version, record.checked, record.phase]);
  });
  it('future not-before dates prevent premature completion', async () => {
    const before = await snap();
    const result = await first.ok<IntentResponse>(act(first, 0, { type: 'check', nodeId: U.future }));
    expect(result.records).toEqual({});
    expect(result.seq).toBe(before.seq);
    const after = await snap();
    expect(after.nodes[U.future]).toBeUndefined();
    expect(progressOf(after, U.future)).toMatchObject({ checked: false, version: 0 });
  });
});
