import { HOUR_MS, PRIORITY_HIGHLIGHT_HOURS, PRIORITY_LEVELS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { applyOps, classifyNode, estimateEarliestAvailability, evaluatePlan, isBlockedBeyond, isEventHighlighted, isStepHighlighted, planIntent, resolveEffectivePriority, type CompiledPlan, type Intent, type NodeRecord } from '../src/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-10T12:00:00');

function load(lines: string, now = NOW) {
  return loadYaml(planWith(lines), now);
}
function compile(lines: string): CompiledPlan {
  const r = load(lines);
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}
function apply(plan: CompiledPlan, state: Record<string, NodeRecord>, intents: Intent[], now = NOW): Record<string, NodeRecord> {
  let s = state;
  for (const intent of intents) {
    const r = planIntent(plan, evaluatePlan(plan, s, now), intent);
    if (r.rejected) throw new Error(`${intent.type} ${intent.nodeId}: ${r.msg.code}`);
    s = applyOps(s, r.ops, now.toISOString());
  }
  return s;
}

const MAINTENANCE = `  - id: ROOM
    name: Room
    goal: REHEARSAL
    steps:
      - { id: MANT, title: Room maintenance, date: { from: "2026-11-10 09:00", to: "2026-11-10 13:00" }, blocks: { targets: [ROOM, WORKS_LIGHT], reason: Maintenance } }
      - { id: REHEARSAL, title: Rehearse in the room }
  - id: WORKS
    name: Works
    goal: WORKS_LIGHT
    steps:
      - { id: WORKS_LIGHT, title: Test the lights }
      - { id: WORKS_CURTAIN, title: Test the curtain }
`;

describe('blocking events (REQ_BLOCKING_MODEL, REQ_BLOCKING_EVAL)', () => {
  it('an active confirmed window [from, to) blocks its targets (a line, a step) and releases them at the exact end', () => {
    const plan = compile(MAINTENANCE);
    const during = evaluatePlan(plan, {}, NOW);
    expect(during.nodes['REHEARSAL']).toMatchObject({ status: 'blocked', blockReason: { kind: 'event', sources: ['MANT'], reason: 'Maintenance' } });
    expect((during.nodes['REHEARSAL']!.blockReason as { until: Date }).until.getTime()).toBe(new Date('2026-11-10T13:00:00').getTime());
    expect(during.nodes['WORKS_LIGHT']?.status).toBe('blocked');
    // not a target
    expect(during.nodes['WORKS_CURTAIN']?.status).toBe('available');
    // The controller stays reachable to finish or cancel it, even though it blocks its own line
    expect(during.nodes['MANT']?.status).toBe('available');
    expect(planIntent(plan, during, { type: 'check', nodeId: 'REHEARSAL' })).toMatchObject({ rejected: true, msg: { code: 'blocked-event' } });
    const atEnd = evaluatePlan(plan, {}, new Date('2026-11-10T13:00:00'));
    expect(atEnd.nodes['REHEARSAL']?.status).toBe('available');
    const before = evaluatePlan(plan, {}, new Date('2026-11-10T08:59:59'));
    expect(before.nodes['REHEARSAL']?.status).toBe('available');
    expect(evaluatePlan(plan, {}, new Date('2026-11-10T09:00:00')).nodes['REHEARSAL']?.status).toBe('blocked');
  });

  it('a finished or cancelled event blocks nothing; a step already done keeps its state', () => {
    const plan = compile(MAINTENANCE);
    const finished = apply(plan, {}, [{ type: 'check', nodeId: 'MANT' }]);
    expect(evaluatePlan(plan, finished, NOW).nodes['REHEARSAL']?.status).toBe('available');
    const cancelled = apply(plan, {}, [{ type: 'cancel', nodeId: 'MANT' }]);
    expect(evaluatePlan(plan, cancelled, NOW).nodes['REHEARSAL']?.status).toBe('available');
    const doneBefore = applyOps({}, [{ nodeId: 'REHEARSAL', patch: { checked: true } }], '2026-11-10T08:00:00.000Z');
    expect(evaluatePlan(plan, doneBefore, NOW).nodes['REHEARSAL']).toMatchObject({ done: true, status: 'done' });
  });

  it('activated by progress (when: doing): from entering doing until leaving it; several sources keep the block until the last ends', () => {
    const plan = compile(`  - id: A
    name: A
    goal: OBJ
    steps:
      - { id: OBJ, title: Goal }
  - id: C
    name: C
    goal: C1
    steps:
      - { id: C1, title: Controller one, blocks: { targets: [OBJ], when: doing } }
      - { id: C2, title: Controller two, blocks: { targets: [OBJ], when: doing } }
`);
    let s = apply(plan, {}, [
      { type: 'start', nodeId: 'C1' },
      { type: 'start', nodeId: 'C2' },
    ]);
    expect(evaluatePlan(plan, s, NOW).nodes['OBJ']).toMatchObject({ status: 'blocked', blockReason: { kind: 'event', sources: ['C1', 'C2'], until: null } });
    s = apply(plan, s, [{ type: 'check', nodeId: 'C1' }]);
    expect(evaluatePlan(plan, s, NOW).nodes['OBJ']?.status).toBe('blocked');
    s = apply(plan, s, [{ type: 'pause', nodeId: 'C2' }]);
    expect(evaluatePlan(plan, s, NOW).nodes['OBJ']?.status).toBe('available');
  });

  it('cycles between controllers and targets, and a window rule without a date, are refused', () => {
    const cycle = load(`  - id: A
    name: A
    goal: A1
    steps:
      - { id: A1, title: One, blocks: { targets: [B1], when: doing } }
  - id: B
    name: B
    goal: B1
    steps:
      - { id: B1, title: Two, blocks: { targets: [A], when: doing } }
`);
    expect(cycle.issues.find((i) => i.code === 'block-rule-cycle')).toMatchObject({ severity: 'fatal' });
    const noDate = load(`  - id: A\n    name: A\n    goal: A1\n    steps:\n      - { id: A1, title: One, blocks: { targets: [A2], when: window } }\n      - { id: A2, title: Two }\n`);
    expect(noDate.issues.map((i) => i.code)).toContain('block-window-missing');
    const unknown = load(`  - id: A\n    name: A\n    goal: A1\n    steps:\n      - { id: A1, title: One, blocks: { targets: [NOPE], when: doing } }\n`);
    expect(unknown.issues.find((i) => i.code === 'ref-unknown')?.params['ref']).toBe('NOPE');
  });
});

const XOR = `  - id: L
    name: Line
    goal: A
    steps:
      - { id: A, title: Use the room (A), exclusive: ROOM }
      - { id: B, title: Use the room (B), exclusive: ROOM }
`;

describe('XOR groups (REQ_BLOCKING_EVAL)', () => {
  it('the first activation takes the group; the other waits until the release; with nobody active both are available', () => {
    const plan = compile(XOR);
    expect(evaluatePlan(plan, {}, NOW).nodes['B']?.status).toBe('available');
    let s = apply(plan, {}, [{ type: 'start', nodeId: 'A' }]);
    let ev = evaluatePlan(plan, s, NOW);
    expect(ev.exclusives['ROOM']).toEqual({ group: 'ROOM', occupant: 'A', conflict: [] });
    expect(ev.nodes['B']).toMatchObject({ status: 'blocked', blockReason: { kind: 'exclusive', group: 'ROOM', occupant: 'A' } });
    expect(planIntent(plan, ev, { type: 'start', nodeId: 'B' })).toMatchObject({ rejected: true, msg: { code: 'blocked-exclusive' } });
    s = apply(plan, s, [{ type: 'check', nodeId: 'A' }]);
    ev = evaluatePlan(plan, s, NOW);
    expect(ev.exclusives['ROOM']?.occupant).toBeNull();
    expect(ev.nodes['B']?.status).toBe('available');
  });

  it('two members in doing (two devices) keep only the earliest occupant and flag the conflict: never two occupants', () => {
    const plan = compile(XOR);
    const rec = (startedAt: string): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, phase: 'doing', startedAt });
    const ev = evaluatePlan(plan, { A: rec('2026-11-10T10:00:01.000Z'), B: rec('2026-11-10T10:00:00.000Z') }, NOW);
    expect(ev.exclusives['ROOM']).toEqual({ group: 'ROOM', occupant: 'B', conflict: ['B', 'A'] });
    expect(ev.nodes['A']?.status).toBe('blocked');
    expect(classifyNode(plan, ev, 'A')).toBe('time_conflict');
  });

  it('imported windows that overlap without a legitimate occupant are a visible conflict and neither activates', () => {
    const lines = `  - id: L
    name: Line
    goal: A
    steps:
      - { id: A, title: Shift A, exclusive: ROOM, date: { from: "2026-11-10 10:00", to: "2026-11-10 14:00" } }
      - { id: B, title: Shift B, exclusive: ROOM, date: { from: "2026-11-10 11:00", to: "2026-11-10 15:00" } }
`;
    const r = load(lines);
    expect(r.issues.find((i) => i.code === 'exclusive-overlap')).toMatchObject({ severity: 'warning', params: { group: 'ROOM', steps: 'A, B' } });
    const ev = evaluatePlan(r.plan!, {}, NOW);
    expect(ev.exclusives['ROOM']).toMatchObject({ occupant: null, conflict: ['A', 'B'] });
    expect(classifyNode(r.plan!, ev, 'A')).toBe('time_conflict');
    // Before 11:00 only A's window is active: A occupies, B waits
    const at1030 = evaluatePlan(r.plan!, {}, new Date('2026-11-10T10:30:00'));
    expect(at1030.exclusives['ROOM']?.occupant).toBe('A');
    expect(at1030.nodes['B']?.status).toBe('blocked');
  });
});

describe('priorities (REQ_PRIORITY_EDIT)', () => {
  const lines = `  - id: L
    name: Line
    priority: high
    goal: B
    steps:
      - { id: A, title: Inherits }
      - { id: B, title: Own, priority: low }
  - id: M
    name: Other
    goal: C
    steps:
      - { id: C, title: Normal by default }
`;
  it('a step inherits the priority of its line unless it has its own; normal by default', () => {
    const plan = compile(lines);
    expect(resolveEffectivePriority(plan, 'A')).toEqual({ priority: 'high', inherited: true });
    expect(resolveEffectivePriority(plan, 'B')).toEqual({ priority: 'low', inherited: false });
    expect(resolveEffectivePriority(plan, 'C')).toEqual({ priority: 'normal', inherited: true });
    const ev = evaluatePlan(plan, {}, NOW);
    expect(ev.nodes['A']).toMatchObject({ priority: 'high', priorityInherited: true });
    // Changing the line changes the inherited ones only
    const changed = compile(lines.replace('priority: high', 'priority: very_high'));
    expect(evaluatePlan(changed, {}, NOW).nodes['A']?.priority).toBe('very_high');
    expect(evaluatePlan(changed, {}, NOW).nodes['B']?.priority).toBe('low');
  });
});

describe('highlight by effective priority (REQ_PRIORITY_HIGHLIGHT)', () => {
  const start = new Date('2026-11-20T10:00:00');
  for (const priority of PRIORITY_LEVELS) {
    const windowMs = PRIORITY_HIGHLIGHT_HOURS[priority] * HOUR_MS;
    it(`${priority}: ${PRIORITY_HIGHLIGHT_HOURS[priority]} h before — just before (no), exactly at the start of the window (yes), after (yes)`, () => {
      const e = { start, end: null, priority, terminal: false };
      expect(isEventHighlighted(e, new Date(start.getTime() - windowMs - 1))).toBe(false);
      expect(isEventHighlighted(e, new Date(start.getTime() - windowMs))).toBe(true);
      expect(isEventHighlighted(e, new Date(start.getTime() - windowMs + 1))).toBe(true);
      expect(isEventHighlighted(e, start)).toBe(true);
      expect(isEventHighlighted(e, new Date(start.getTime() + 1))).toBe(false);
    });
  }
  it('terminal states are never highlighted; ranges stay highlighted until their end; the step predicate uses the effective priority', () => {
    expect(isEventHighlighted({ start, end: null, priority: 'very_high', terminal: true }, start)).toBe(false);
    expect(isEventHighlighted({ start, end: new Date(start.getTime() + 2 * HOUR_MS), priority: 'low', terminal: false }, new Date(start.getTime() + HOUR_MS))).toBe(true);
    const plan = compile(`  - id: L\n    name: L\n    priority: very_high\n    goal: A\n    steps:\n      - { id: A, title: Appointment, date: "2026-11-15 10:00" }\n`);
    // 5 days before: inside the 168 h of very_high, outside the 24 h of normal
    expect(isStepHighlighted(evaluatePlan(plan, {}, NOW).nodes['A']!, NOW)).toBe(true);
    const normal = compile(`  - id: L\n    name: L\n    goal: A\n    steps:\n      - { id: A, title: Appointment, date: "2026-11-15 10:00" }\n`);
    expect(isStepHighlighted(evaluatePlan(normal, {}, NOW).nodes['A']!, NOW)).toBe(false);
  });
});

describe('classification of every event (owner request «Events and diagram»)', () => {
  const lines = `  - id: L
    name: Line
    goal: FINISH
    steps:
      - { id: FINISHED, title: Done }
      - { id: FAILS, title: Expired, deadline: "2026-11-01" }
      - { id: CANCELS, title: Cancelled }
      - { id: DEC, title: Decide, type: decision, options: [Yes, No] }
      - { id: ROUTE_NO, title: Branch not chosen, requires: "DEC=«No»" }
      - { id: DOING, title: In progress }
      - { id: WAITING, title: Blocked by hand, blocked: Signature missing }
      - { id: FUTURE, title: Later on, not_before: "2026-11-20" }
      - { id: FREE, title: Available }
      - { id: FINISH, title: End, requires: FINISHED and FREE }
      - { id: IMPOSSIBLE, title: Impossible dates, not_before: "2026-11-15", deadline: "2026-11-12" }
`;
  it('puts each node in exactly one category with a fixed precedence', () => {
    const r = load(lines);
    const plan = r.plan!;
    const s = apply(plan, {}, [
      { type: 'check', nodeId: 'FINISHED' },
      { type: 'cancel', nodeId: 'CANCELS' },
      { type: 'choose', nodeId: 'DEC', option: 'Yes' },
      { type: 'start', nodeId: 'DOING' },
    ]);
    const ev = evaluatePlan(plan, s, NOW);
    const cat = (id: string) => classifyNode(plan, ev, id);
    expect(Object.fromEntries(['FINISHED', 'FAILS', 'CANCELS', 'ROUTE_NO', 'DOING', 'WAITING', 'FUTURE', 'FREE', 'FINISH', 'DEC', 'START'].map((id) => [id, cat(id)]))).toEqual({
      FINISHED: 'done',
      FAILS: 'failed',
      CANCELS: 'cancelled',
      ROUTE_NO: 'off_route',
      DOING: 'doing',
      WAITING: 'waiting',
      FUTURE: 'waiting',
      FREE: 'todo',
      FINISH: 'waiting',
      DEC: 'done',
      START: null,
    });
  });

  it('«blocked for more than three days»: provably not available within 72 h (exactly 72 h is not more)', () => {
    const plan = compile(`  - id: L
    name: L
    goal: C
    steps:
      - { id: FAR, title: In 5 days, not_before: "2026-11-15 12:00" }
      - { id: NEAR, title: In 2 days, not_before: "2026-11-12 12:00" }
      - { id: EXACT, title: En 72 horas, not_before: "2026-11-13 12:00" }
      - { id: AFTERWARDS, title: After far away, requires: FAR }
      - { id: C, title: Free }
`);
    const ev = evaluatePlan(plan, {}, NOW);
    expect(isBlockedBeyond(plan, ev, 'FAR')).toBe(true);
    expect(isBlockedBeyond(plan, ev, 'AFTERWARDS')).toBe(true);
    expect(isBlockedBeyond(plan, ev, 'NEAR')).toBe(false);
    expect(isBlockedBeyond(plan, ev, 'EXACT')).toBe(false);
    expect(estimateEarliestAvailability(plan, ev, 'EXACT')).toBe(new Date('2026-11-13T12:00:00').getTime());
    expect(isBlockedBeyond(plan, ev, 'C')).toBe(false);
    // Once it is available, marking is enabled again
    const later = evaluatePlan(plan, {}, new Date('2026-11-15T12:00:00'));
    expect(isBlockedBeyond(plan, later, 'FAR')).toBe(false);
    expect(classifyNode(plan, later, 'FAR')).toBe('todo');
  });
});
