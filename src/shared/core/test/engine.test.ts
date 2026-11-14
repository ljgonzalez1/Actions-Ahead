import { describe, expect, it } from 'vitest';
import { evaluatePlan, lateCheck, newlyCompletedLines, planIntent, START_ID, type CompiledPlan, type NodeRecord } from '../src/index.ts';
import { at, check, describeIssues, done, fixturePlan, loadYaml, planWith, run } from './helpers.ts';

const plan = fixturePlan('engine.yaml');
const NOW = at('2026-11-04T10:00:00');

function compile(text: string): CompiledPlan {
  const r = loadYaml(text, NOW);
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}

describe('engine: routes and decisions', () => {
  it('initial state: roots available, the decision locked until its requirement', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    expect(ev.nodes['R1']!.status).toBe('available');
    expect(ev.nodes['DEC']!.status).toBe('locked');
    expect(ev.nodes[START_ID]!.done).toBe(true);
  });

  it('choosing an option excludes the other branches', () => {
    const s = run(plan, {}, NOW, [...check('PREP'), { type: 'choose', nodeId: 'DEC', option: 'B' }]);
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['OB']!.done).toBe(true);
    expect(ev.nodes['B1']!.status).toBe('available');
    expect(ev.nodes['A1']!.status).toBe('excluded');
    expect(ev.nodes['SA0']!.status).toBe('excluded'); // it was only useful for route A
  });

  it('a detour does not discard the other branches', () => {
    const s = run(plan, {}, NOW, [{ type: 'choose', nodeId: 'Q1', option: 'Ask for clarification' }]);
    const ev = evaluatePlan(plan, s, NOW);
    expect(ev.nodes['QA']!.status).toBe('available');
    expect(ev.nodes['QS']!.status).not.toBe('excluded');
  });

  it('loop: «restarts» goes back to the beginning of the loop', () => {
    const s1 = run(plan, {}, NOW, check('L1'));
    const later = at('2026-11-07T10:00:00');
    const s2 = run(plan, s1, later, [{ type: 'choose', nodeId: 'L3', option: 'No' }, ...check('L4')]);
    const ev = evaluatePlan(plan, s2, later);
    expect(ev.nodes['L1']!.done).toBe(false);
    expect(s2['L1']!.iteration).toBe(1);
  });

  it('intents answer with codes and values (localized by the interface)', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    const r = planIntent(plan, ev, { type: 'check', nodeId: 'DEC' });
    expect(r.rejected).toBe(true);
    expect(r.msg.code).toBe('choose-needed');
    const ok = planIntent(plan, ev, { type: 'check', nodeId: 'R1' });
    expect(ok.msg).toEqual({ code: 'done', params: { title: 'Root with a soft deadline' } });
    const locked = planIntent(plan, ev, { type: 'check', nodeId: 'P1' });
    expect(locked.msg.code).toBe('requirements-pending');
  });
});

describe('engine: time, failures and accepting them', () => {
  const p = compile(
    planWith(
      '  - id: A\n    name: A\n    priority: high\n    goal: A3\n    steps:\n' +
        '      - { id: A1, title: "Appointment", date: "2026-11-05 09:00" }\n' +
        '      - { id: A2, title: "After", requires: A1 }\n' +
        '      - { id: A3, type: milestone, title: "End", requires: A2 }\n' +
        '      - { id: V, title: "With a deadline", deadline: "2026-11-06" }\n',
    ),
  );

  it('upcoming: highlighted within 48 h', () => {
    const ev = evaluatePlan(p, {}, NOW);
    expect(ev.nodes['A1']!.timing.upcoming).toBe(true);
    expect(ev.nodes['V']!.timing.upcoming).toBe(true);
  });

  it('after its date: late; 48 h later it fails and drags what depends on it', () => {
    const late = evaluatePlan(p, {}, at('2026-11-05T20:00:00'));
    expect(late.nodes['A1']!.status).toBe('available');
    expect(late.nodes['A1']!.timing.late).toBe(true);
    const failed = evaluatePlan(p, {}, at('2026-11-07T10:00:00'));
    expect(failed.nodes['A1']!.status).toBe('failed');
    expect(failed.nodes['A1']!.failedBy).toBe('late');
    expect(failed.nodes['A2']!.status).toBe('failed');
    expect(failed.nodes['A2']!.failedBy).toBe('upstream');
    expect(failed.nodes['A2']!.failRoots).toEqual(['A1']);
    expect(failed.roadblocks).toContain('A1');
    expect(failed.lanes['A']!.status).toBe('failed');
    expect(failed.lanes['A']!.canArchive).toBe(true);
  });

  it('a passed hard deadline fails at once', () => {
    const ev = evaluatePlan(p, {}, at('2026-11-07T00:30:00'));
    expect(ev.nodes['V']!.status).toBe('failed');
    expect(ev.nodes['V']!.failedBy).toBe('deadline');
  });

  it('accepting the failure stops highlighting the route', () => {
    const when = at('2026-11-07T10:00:00');
    const ev = evaluatePlan(p, {}, when);
    const r = planIntent(p, ev, { type: 'ack', nodeId: 'A2', value: true });
    expect(r.ops.map((o) => o.nodeId)).toEqual(['A1']);
    expect(r.ops[0]!.action).toBe('ack');
    const s = run(p, {}, when, [{ type: 'ack', nodeId: 'A2', value: true }]);
    const ev2 = evaluatePlan(p, s, when);
    expect(ev2.nodes['A2']!.roadblock).toBe(false);
    expect(ev2.nodes['A2']!.failAcknowledged).toBe(true);
    expect(ev2.roadblocks).toEqual(expect.not.arrayContaining(['A1']));
  });

  it('a step done in time neither fails nor gets cancelled', () => {
    const cancelled = compile(
      planWith(
        '  - id: A\n    name: A\n    goal: A3\n    cancelled: true\n    steps:\n' +
          '      - { id: A1, title: "Appointment", date: "2026-11-05 09:00" }\n' +
          '      - { id: A2, title: "After", requires: A1 }\n' +
          '      - { id: A3, type: milestone, title: "End", requires: A2 }\n',
      ),
    );
    const s: Record<string, NodeRecord> = { A1: done('2026-11-05T09:30:00.000Z') };
    const ev = evaluatePlan(cancelled, s, at('2026-11-10T10:00:00'));
    expect(ev.nodes['A1']!.status).toBe('done');
    expect(ev.nodes['A2']!.status).toBe('cancelled');
  });

  it('a step can be checked late (it was not checked in time), only with an explicit confirmation', () => {
    const when = at('2026-11-08T10:00:00');
    const ev = evaluatePlan(p, {}, when);
    expect(lateCheck(ev.nodes['A1']!)?.reason).toBe('late');
    const asked = planIntent(p, ev, { type: 'check', nodeId: 'A1' });
    expect(asked.rejected && asked.needsLateConfirm).toBe(true);
    expect(asked.msg.code).toBe('late-confirm');
    const s = run(p, {}, when, [{ type: 'check', nodeId: 'A1', confirmLate: true }]);
    expect(evaluatePlan(p, s, when).nodes['A1']!.status).toBe('done');
  });
});

describe('engine: lines (goal, cancellation, archive, sharing)', () => {
  const lines = (flagA = '') =>
    planWith(
      `  - id: A\n    name: A\n    goal: A2\n${flagA}    steps:\n      - { id: A1, title: One }\n      - { id: A2, title: Two, requires: A1 }\n` +
        '  - id: B\n    name: B\n    goal: B1\n    steps:\n      - { id: B1, title: "Uses A", requires: A2 }\n      - { id: B2, title: "Alternative", requires: "A2 or B1" }\n',
    );
  const p = compile(lines());

  it('when the goal is met the line is complete and can be archived', () => {
    const s = run(p, {}, NOW, check('A1', 'A2'));
    const ev = evaluatePlan(p, s, NOW);
    expect(ev.lanes['A']!.status).toBe('completed');
    expect(ev.lanes['A']!.canArchive).toBe(true);
    expect(ev.lanes['B']!.status).toBe('active');
    expect(ev.lanes['B']!.canArchive).toBe(false);
    expect(newlyCompletedLines(evaluatePlan(p, run(p, {}, NOW, check('A1')), NOW), ev)).toEqual(['A']);
  });

  it('a cancelled line: its steps are cancelled and what depends on it cannot be met', () => {
    const c = compile(lines('    cancelled: true\n'));
    const ev = evaluatePlan(c, {}, NOW);
    expect(ev.nodes['A1']!.status).toBe('cancelled');
    expect(ev.nodes['B1']!.status).toBe('excluded');
    expect(ev.nodes['B1']!.excludedBy).toBe('cancel');
    expect(ev.lanes['A']!.status).toBe('cancelled');
    expect(ev.lanes['A']!.canArchive).toBe(true);
  });

  it('an archived line leaves the available steps', () => {
    const a = compile(lines('    archived: true\n'));
    const ev = evaluatePlan(a, {}, NOW);
    expect(ev.available).not.toContain('A1');
    expect(ev.lanes['A']!.archived).toBe(true);
  });

  it('a collapsed line comes from the stored view state', () => {
    const uid = p.lanes.find((l) => l.id === 'A')!.uid;
    const ev = evaluatePlan(p, {}, NOW, { [uid]: { collapsed: true, updatedAt: null } });
    expect(ev.lanes['A']!.collapsed).toBe(true);
    expect(ev.lanes['B']!.collapsed).toBe(false);
  });

  it('a shared step counts in every line it belongs to', () => {
    const shared = compile(
      planWith(
        '  - id: A\n    name: A\n    goal: A2\n    steps:\n      - { id: A1, title: One, shared_with: [B] }\n      - { id: A2, title: Two, requires: A1 }\n' +
          '  - id: B\n    name: B\n    goal: B1\n    steps:\n      - { id: B1, title: "Uses A", requires: A1 }\n',
      ),
    );
    expect(shared.nodes['A1']!.shared).toEqual(['B']);
    const ev = evaluatePlan(shared, run(shared, {}, NOW, check('A1')), NOW);
    expect(ev.lanes['A']!.progress).toEqual({ done: 1, total: 2, available: 1 });
    expect(ev.lanes['B']!.progress).toEqual({ done: 1, total: 2, available: 1 });
  });
});

describe('engine: risk and impossible steps (computed by the app)', () => {
  it('a wait with an uncertain window that may lose something later is at risk', () => {
    const p = compile(
      planWith(
        '  - id: T\n    name: Paperwork\n    goal: TRIP\n    steps:\n' +
          '      - { id: ASK, title: "Ask for the card" }\n' +
          '      - { id: CARD, type: wait, title: "The card arrives", requires: ASK, expected: { from: "2026-11-10", to: "2027-02-04" } }\n' +
          '      - { id: TRIP, title: "Trip", requires: CARD, date: "2026-12-01" }\n',
      ),
    );
    const s = run(p, {}, NOW, check('ASK'));
    const ev = evaluatePlan(p, s, NOW);
    expect(ev.nodes['CARD']!.risk?.affects).toContain('TRIP');
    expect(ev.nodes['TRIP']!.atRiskBy).toContain('CARD');
    expect(Object.values(ev.edgeMarks)).toContain('risk');
  });

  it('a fixed date its requirement cannot reach is impossible; another route solves it', () => {
    const p = compile(
      planWith(
        '  - id: X\n    name: X\n    goal: EVENT\n    steps:\n' +
          '      - { id: ROUTE, type: decision, title: "Route?", options: [Long, Short] }\n' +
          '      - { id: LONG, title: "Long preparation", requires: "ROUTE=Long", not_before: "2026-12-20" }\n' +
          '      - { id: SHORT, title: "Short preparation", requires: "ROUTE=Short" }\n' +
          '      - { id: EVENT, title: "Event", requires: "LONG or SHORT", date: "2026-12-10" }\n',
      ),
    );
    const s = run(p, {}, NOW, [{ type: 'choose', nodeId: 'ROUTE', option: 'Long' }]);
    const ev = evaluatePlan(p, s, NOW);
    expect(ev.nodes['EVENT']!.impossible?.cause).toBe('LONG');
    expect(ev.nodes['EVENT']!.impossible?.kind).toBe('date');
    expect(Object.values(ev.edgeMarks)).toContain('impossible');
    const s2 = run(p, {}, NOW, [{ type: 'choose', nodeId: 'ROUTE', option: 'Short' }]);
    const ev2 = evaluatePlan(p, s2, NOW);
    expect(ev2.nodes['EVENT']!.impossible).toBeNull();
  });
});

describe('engine: temporary block with «not»', () => {
  it('blocked from when A is done until B is', () => {
    const p = compile(
      planWith(
        '  - id: S\n    name: S\n    goal: C\n    steps:\n      - { id: A, title: Surgery }\n      - { id: B, type: wait, title: Recovery, requires: A }\n      - { id: C, title: Run, blocked_if: "A and not B" }\n',
      ),
    );
    expect(evaluatePlan(p, {}, NOW).nodes['C']!.status).toBe('available');
    const s = run(p, {}, NOW, check('A'));
    const blocked = evaluatePlan(p, s, NOW).nodes['C']!;
    expect(blocked.status).toBe('blocked');
    expect(blocked.blockReason).toEqual({ kind: 'condition' });
    const s2 = run(p, s, NOW, check('B'));
    expect(evaluatePlan(p, s2, NOW).nodes['C']!.status).toBe('available');
  });

  it('a manual block keeps its reason', () => {
    const p = compile(planWith('  - id: S\n    name: S\n    goal: A\n    steps:\n      - { id: A, title: Wait for the bank, blocked: "Bank strike" }\n'));
    expect(evaluatePlan(p, {}, NOW).nodes['A']!.blockReason).toEqual({ kind: 'manual', text: 'Bank strike' });
  });
});
