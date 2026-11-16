import { describe, expect, it } from 'vitest';
import { applyOps, computeTimerDue, evaluatePlan, listDueTimers, planIntent, planTimerCompletion, type CompiledPlan, type Intent, type NodeRecord, type StateMap } from '../src/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';

/**
 * REQ_BLOCKING_EVAL: an automatic completion (a wait, a milestone, a reached quantity…) that happens
 * while an active blocking event or XOR occupant blocks its step is held back until the release; one
 * that happened before the block began is history and stays.
 */

const at = (local: string): Date => new Date(local.replace(' ', 'T'));

function compile(lines: string): CompiledPlan {
  const r = loadYaml(planWith(lines), at('2026-11-10 08:00'));
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}

/** Applies intents at a given moment (each one is planned on the evaluation of that moment) */
function act(plan: CompiledPlan, state: StateMap, when: string, ...intents: Intent[]): Record<string, NodeRecord> {
  let s = { ...state } as Record<string, NodeRecord>;
  for (const intent of intents) {
    const r = planIntent(plan, evaluatePlan(plan, s, at(when)), intent);
    if (r.rejected) throw new Error(`${intent.type} ${intent.nodeId}: ${r.msg.code}`);
    s = applyOps(s, r.ops, at(when).toISOString());
  }
  return s;
}

const record = (extra: Partial<NodeRecord>): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...extra });

/** A maintenance window (09:00–13:00) that blocks a wait W; N is a milestone after W and S a task after W */
const WINDOW = (waitAt: string) => `  - id: L
    name: Line
    goal: N
    steps:
      - { id: MANT, title: Maintenance, date: { from: "2026-11-10 09:00", to: "2026-11-10 13:00" }, blocks: { targets: [W], reason: Maintenance } }
      - { id: W, type: wait, title: Wait for the delivery, date: "${waitAt}" }
      - { id: N, type: milestone, title: Delivered, requires: W }
      - { id: S, title: Unpack, requires: W }
`;

describe('automatic completions held back by an active block (REQ_BLOCKING_EVAL)', () => {
  it('a wait whose time comes inside an active window does not complete: it and what follows it wait for the release', () => {
    const plan = compile(WINDOW('2026-11-10 10:00'));
    const during = evaluatePlan(plan, {}, at('2026-11-10 11:00'));
    expect(during.nodes['W']).toMatchObject({ done: false, held: true, status: 'blocked', blockReason: { kind: 'event', sources: ['MANT'] } });
    expect(during.dates.field('W', 'done')).toBeNull();
    expect(during.nodes['N']).toMatchObject({ done: false, status: 'locked' });
    expect(during.nodes['S']?.status).toBe('locked');
    expect(during.available).not.toContain('S');
    // Released at the exact end of the window: it completes and its successors follow
    const after = evaluatePlan(plan, {}, at('2026-11-10 13:00'));
    expect(after.nodes['W']).toMatchObject({ done: true, held: false, status: 'done' });
    expect(after.nodes['N']?.done).toBe(true);
    expect(after.nodes['S']?.status).toBe('available');
  });

  it('a completion that happened before the block began is history and stays', () => {
    const plan = compile(WINDOW('2026-11-10 08:30'));
    const during = evaluatePlan(plan, {}, at('2026-11-10 11:00'));
    expect(during.nodes['W']).toMatchObject({ done: true, held: false, status: 'done' });
    expect(during.nodes['N']?.done).toBe(true);
    expect(during.nodes['S']?.status).toBe('available');
  });

  it('a milestone whose requirements are met while its controller is doing waits; met before the controller started, it stays done', () => {
    const plan = compile(`  - id: L
    name: Line
    goal: M
    steps:
      - { id: A, title: Prepare }
      - { id: M, type: milestone, title: Prepared, requires: A }
      - { id: NEXT, title: Go on, requires: M }
  - id: C
    name: Controller
    goal: CTRL
    steps:
      - { id: CTRL, title: Audit, blocks: { targets: [M], when: doing } }
`);
    const late = act(plan, act(plan, {}, '2026-11-10 09:00', { type: 'start', nodeId: 'CTRL' }), '2026-11-10 10:00', { type: 'check', nodeId: 'A' });
    const held = evaluatePlan(plan, late, at('2026-11-10 11:00'));
    expect(held.nodes['M']).toMatchObject({ done: false, held: true, status: 'blocked' });
    expect(held.nodes['NEXT']?.status).toBe('locked');
    const released = act(plan, late, '2026-11-10 12:00', { type: 'check', nodeId: 'CTRL' });
    const free = evaluatePlan(plan, released, at('2026-11-10 12:00'));
    expect(free.nodes['M']).toMatchObject({ done: true, held: false });
    expect(free.nodes['NEXT']?.status).toBe('available');

    const early = act(plan, act(plan, {}, '2026-11-10 08:00', { type: 'check', nodeId: 'A' }), '2026-11-10 09:00', { type: 'start', nodeId: 'CTRL' });
    const kept = evaluatePlan(plan, early, at('2026-11-10 11:00'));
    expect(kept.nodes['M']).toMatchObject({ done: true, held: false, status: 'done' });
    expect(kept.nodes['NEXT']?.status).toBe('available');
  });

  it('a measured step reached during the block waits; reached before it began, it stays done', () => {
    const plan = compile(`  - id: L
    name: Line
    goal: Q
    steps:
      - { id: Q, title: Run 100 km, quantity: { unit: km, required: 100 } }
      - { id: AFTER, title: Rest, requires: Q }
  - id: C
    name: Controller
    goal: CTRL
    steps:
      - { id: CTRL, title: Injury, blocks: { targets: [Q], when: doing } }
`);
    const started = act(plan, {}, '2026-11-10 09:00', { type: 'start', nodeId: 'CTRL' });
    const during = { ...started, Q: record({ contributions: [{ id: 'c1', amount: 40, at: '2026-11-10 08:00' }, { id: 'c2', amount: 60, at: '2026-11-10 10:00' }] }) };
    const held = evaluatePlan(plan, during, at('2026-11-10 11:00'));
    expect(held.nodes['Q']).toMatchObject({ done: false, held: true, status: 'blocked' });
    expect(held.nodes['Q']?.quantity?.complete).toBe(true);
    expect(held.nodes['AFTER']?.status).toBe('locked');
    const before = { ...started, Q: record({ contributions: [{ id: 'c1', amount: 40, at: '2026-11-10 08:00' }, { id: 'c2', amount: 60, at: '2026-11-10 08:30' }] }) };
    expect(evaluatePlan(plan, before, at('2026-11-10 11:00')).nodes['Q']).toMatchObject({ done: true, held: false });
    // Contributions without a known time: the moment is unknown, so the completion is kept
    const unknown = { ...started, Q: record({ contributions: [{ id: 'c1', amount: 100, at: null }] }) };
    expect(evaluatePlan(plan, unknown, at('2026-11-10 11:00')).nodes['Q']?.done).toBe(true);
  });

  it('the occupant of an XOR group holds back the automatic completion of another member', () => {
    const plan = compile(`  - id: L
    name: Line
    goal: W
    steps:
      - { id: OCC, title: Use the room, exclusive: ROOM }
      - { id: W, type: wait, title: Room booked for the delivery, date: "2026-11-10 10:00", exclusive: ROOM }
      - { id: AFTER, title: Receive, requires: W }
`);
    const occupied = act(plan, {}, '2026-11-10 09:00', { type: 'start', nodeId: 'OCC' });
    const held = evaluatePlan(plan, occupied, at('2026-11-10 11:00'));
    expect(held.nodes['W']).toMatchObject({ done: false, held: true, status: 'blocked', blockReason: { kind: 'exclusive', occupant: 'OCC' } });
    expect(held.nodes['AFTER']?.status).toBe('locked');
    const released = act(plan, occupied, '2026-11-10 12:00', { type: 'check', nodeId: 'OCC' });
    expect(evaluatePlan(plan, released, at('2026-11-10 12:00')).nodes['W']).toMatchObject({ done: true, held: false });
  });

  it('a member that took the XOR group first is not held back by a later occupant (the passes settle on the history)', () => {
    const plan = compile(`  - id: L
    name: Line
    goal: LOAD
    steps:
      - { id: LOAD, title: Load the boxes, quantity: { unit: boxes, required: 2 }, exclusive: DOCK }
      - { id: UNLOAD, title: Unload the truck, exclusive: DOCK }
      - { id: AFTER, title: Ship, requires: LOAD }
`);
    // Two members in doing (data from two devices): LOAD started first and was completed while it held the dock
    const s: StateMap = {
      LOAD: record({ phase: 'doing', startedAt: at('2026-11-10 08:00').toISOString(), contributions: [{ id: 'c1', amount: 2, at: '2026-11-10 10:00' }] }),
      UNLOAD: record({ phase: 'doing', startedAt: at('2026-11-10 09:00').toISOString() }),
    };
    const ev = evaluatePlan(plan, s, at('2026-11-10 11:00'));
    expect(ev.nodes['LOAD']).toMatchObject({ done: true, held: false });
    expect(ev.nodes['AFTER']?.status).toBe('available');
    expect(ev.exclusives['DOCK']?.occupant).toBe('UNLOAD');
  });

  it('a payment confirmed while its step is blocked waits for the release', () => {
    const plan = compile(`  - id: L
    name: Line
    goal: PAY
    steps:
      - { id: PAY, title: Pay the hall, money: { currency: CLP, amount: "1000" } }
      - { id: AFTER, title: Book, requires: PAY }
  - id: C
    name: Controller
    goal: CTRL
    steps:
      - { id: CTRL, title: Dispute, blocks: { targets: [PAY], when: doing } }
`);
    const started = act(plan, {}, '2026-11-10 09:00', { type: 'start', nodeId: 'CTRL' });
    const paid = (when: string): StateMap => ({ ...started, PAY: record({ money: [{ id: 'm1', kind: 'paid', amountMinor: 1000, currency: 'CLP', original: null, at: when, note: null }] }) });
    expect(evaluatePlan(plan, paid('2026-11-10 10:00'), at('2026-11-10 11:00')).nodes['PAY']).toMatchObject({ done: false, held: true, status: 'blocked' });
    expect(evaluatePlan(plan, paid('2026-11-10 08:00'), at('2026-11-10 11:00')).nodes['PAY']).toMatchObject({ done: true, held: false });
  });

  it('a block that exists only because of the completion does not hold it back (the completion came first)', () => {
    const plan = compile(`  - id: L
    name: Line
    goal: AFTER
    steps:
      - { id: W, type: wait, title: Wait, date: "2026-11-10 10:00" }
      - { id: GUARD, title: Guard, requires: W, date: { from: "2026-11-10 09:00", to: "2026-11-10 13:00" }, blocks: { targets: [W, AFTER] } }
      - { id: AFTER, title: After, requires: W }
`);
    const ev = evaluatePlan(plan, {}, at('2026-11-10 11:00'));
    expect(ev.nodes['W']).toMatchObject({ done: true, held: false });
    expect(ev.nodes['GUARD']?.status).toBe('available');
    // The guard is active (its requirement was met inside its window) and blocks the step after the wait
    expect(ev.nodes['AFTER']).toMatchObject({ status: 'blocked', blockReason: { kind: 'event', sources: ['GUARD'] } });
  });

  it('a held timer keeps its job: due at the known release, never completed by the server while held', () => {
    const plan = compile(WINDOW('2026-11-10 10:00'));
    const ev = evaluatePlan(plan, {}, at('2026-11-10 11:00'));
    const t = computeTimerDue(plan, ev, 'W');
    expect(t).toMatchObject({ held: true, source: 'wait-time' });
    expect(t.dueAt?.getTime()).toBe(at('2026-11-10 13:00').getTime());
    expect(listDueTimers(plan, ev, new Date(0), at('2026-12-01 00:00')).map((x) => x.nodeId)).toEqual(['W']);
    expect(planTimerCompletion(plan, ev, 'W')).toBeNull();
    // Released: the server records the completion at its own instant
    const after = evaluatePlan(plan, {}, at('2026-11-10 13:00'));
    expect(computeTimerDue(plan, after, 'W')).toMatchObject({ held: false });
    expect(planTimerCompletion(plan, after, 'W')).toMatchObject({ nodeId: 'W', patch: { checked: true, doneAt: at('2026-11-10 10:00').toISOString() } });
    // A completion recorded before the block (the server's) is history: the block does not undo it
    const recorded = { W: record({ checked: true, doneAt: at('2026-11-10 10:00').toISOString() }) };
    expect(evaluatePlan(plan, recorded, at('2026-11-10 11:00')).nodes['W']).toMatchObject({ done: true, held: false });
  });

  it('a held timer whose release is unknown (a doing controller) has no known due instant', () => {
    const plan = compile(`  - id: L
    name: Line
    goal: W
    steps:
      - { id: W, type: wait, title: Wait, date: "2026-11-10 10:00" }
  - id: C
    name: Controller
    goal: CTRL
    steps:
      - { id: CTRL, title: Audit, blocks: { targets: [W], when: doing } }
`);
    const s = act(plan, {}, '2026-11-10 09:00', { type: 'start', nodeId: 'CTRL' });
    // Blocked before its time: still due at its time (its job runs then, and waits if the block is still on)
    const before = evaluatePlan(plan, s, at('2026-11-10 09:30'));
    expect(before.nodes['W']).toMatchObject({ status: 'blocked', ready: false, readyExceptEvents: true, held: false });
    expect(computeTimerDue(plan, before, 'W')).toMatchObject({ held: false, dueAt: at('2026-11-10 10:00') });
    const ev = evaluatePlan(plan, s, at('2026-11-10 11:00'));
    expect(ev.nodes['W']?.held).toBe(true);
    expect(computeTimerDue(plan, ev, 'W')).toMatchObject({ held: true, dueAt: null });
    expect(listDueTimers(plan, ev, new Date(0), at('2026-12-01 00:00')).map((x) => x.nodeId)).toEqual(['W']);
  });

  it('a held step does not fail for being late: its completion happened in time', () => {
    const plan = compile(`  - id: L
    name: Line
    goal: Q
    steps:
      - { id: Q, title: Collect, date: "2026-11-10 10:00", quantity: { unit: boxes, required: 2 } }
  - id: C
    name: Controller
    goal: CTRL
    steps:
      - { id: CTRL, title: Audit, blocks: { targets: [Q], when: doing } }
`);
    const started = act(plan, {}, '2026-11-10 09:00', { type: 'start', nodeId: 'CTRL' });
    const s = { ...started, Q: record({ contributions: [{ id: 'c1', amount: 2, at: '2026-11-10 09:30' }] }) };
    const ev = evaluatePlan(plan, s, at('2026-11-14 10:00'));
    expect(ev.nodes['Q']).toMatchObject({ done: false, held: true, status: 'blocked' });
  });
});
