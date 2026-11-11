/** 12.2: the very same intents Kanban dispatches, against real account state and
 * transactional version checks. This is API integration, not a drag/drop browser E2E.
 */
import type { PlanResponse, IntentResponse, UploadPreviewResponse } from '@plan/core';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { ANA, codeOf, startApp, uid, type TestApp, type Client } from './helpers.ts';

const U = { plan: uid('kanban-plan'), line: uid('kanban-line'), a: uid('kanban-a'), b: uid('kanban-b'), c: uid('kanban-c'), future: uid('kanban-future') };
const yaml = `format: 8
plan: { uid: ${U.plan}, title: Kanban API }
lines:
  - uid: ${U.line}
    id: KAN
    name: Kanban
    steps:
      - { uid: ${U.a}, id: A, title: Primero }
      - { uid: ${U.b}, id: B, title: Dependiente, requires: A }
      - { uid: ${U.c}, id: C, title: Independiente }
      - { uid: ${U.future}, id: FUTURE, title: Futuro, not_before: 2099-01-01 }
`;
let t: TestApp; let first: Client; let second: Client;
const snap = () => first.ok<PlanResponse>(first.get('/api/plan'));
const act = (who: Client, id: string, version: number, type: string, phase?: 'doing' | null) =>
  who.post('/api/state/intent', { version, intent: type === 'phase' ? { type, nodeId: id, phase } : { type, nodeId: id } });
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
    const start = (await snap()).nodes[U.a];
    expect(start?.version).toBe(0);
    const doing = await first.ok<IntentResponse>(act(first, U.a, 0, 'phase', 'doing'));
    expect(doing.records[U.a]).toMatchObject({ version: 1, phase: 'doing' });
    const back = await first.ok<IntentResponse>(act(first, U.a, 1, 'phase', null));
    expect(back.records[U.a]).toMatchObject({ version: 2, phase: null });
    const checked = await first.ok<IntentResponse>(act(first, U.a, 2, 'check'));
    expect(checked.records[U.a]).toMatchObject({ version: 3, checked: true });
    const reopened = await first.ok<IntentResponse>(act(first, U.a, 3, 'uncheck'));
    expect(reopened.records[U.a]).toMatchObject({ version: 4, checked: false });
    expect((await snap()).nodes[U.a]?.version).toBe(4);
  });
  it('a dependent card stays locked until its prerequisite is complete', async () => {
    const denied = await first.ok<IntentResponse>(act(first, U.b, 0, 'check'));
    expect(Object.keys(denied.records)).toHaveLength(0);
    await first.ok(act(first, U.a, 4, 'check'));
    const allowed = await first.ok<IntentResponse>(act(first, U.b, 0, 'phase', 'doing'));
    expect(allowed.records[U.b]).toMatchObject({ phase: 'doing', version: 1 });
  });
  it('two devices cannot overwrite the same revision silently', async () => {
    const current = (await snap()).nodes[U.c]?.version ?? 0;
    const accepted = await first.ok<IntentResponse>(act(first, U.c, current, 'phase', 'doing'));
    expect(accepted.records[U.c]?.version).toBe(current + 1);
    const stale = await act(second, U.c, current, 'check');
    expect(stale.statusCode).toBe(409);
    expect(codeOf(stale)).toBe('state-conflict');
  });
  it('future not-before dates prevent premature completion', async () => {
    const result = await first.ok<IntentResponse>(act(first, U.future, 0, 'check'));
    expect(result.records[U.future]).toBeUndefined();
    expect((await snap()).nodes[U.future]?.checked).toBe(false);
  });
});
