import { PLAN_LIMITS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { checkEditOps } from '../src/edit/validate.ts';
import { evaluatePlan, type NodeRecord } from '../src/index.ts';
import { countdown, formatCountdown, lateCheck, nextTimer, stepTimers } from '../src/timers.ts';
import { done, planWith, loadYaml, describeIssues } from './helpers.ts';
import { local } from './waits.helpers.ts';

/** REQ_CASES_EDGE: countdowns of the steps (starts, ends, all-day dates, the past) and the shape check of edits */

const NOW = local('2026-11-10 12:00');

describe('countdowns', () => {
  it('round up while counting down and down once past, and show D:HH:MM', () => {
    expect(countdown(new Date(NOW.getTime() + 59_500), NOW)).toEqual({ days: 0, hours: 0, minutes: 1, past: false });
    expect(countdown(new Date(NOW.getTime() - 90_000), NOW)).toEqual({ days: 0, hours: 0, minutes: 1, past: true });
    expect(countdown(new Date(NOW.getTime() + (2 * 24 * 60 + 3 * 60 + 4) * 60_000), NOW)).toEqual({ days: 2, hours: 3, minutes: 4, past: false });
    expect(countdown(NOW, NOW)).toEqual({ days: 0, hours: 0, minutes: 0, past: false });
    expect(formatCountdown({ days: 3, hours: 4, minutes: 5, past: false })).toBe('3:04:05');
    expect(formatCountdown({ days: 120, hours: 23, minutes: 59, past: false })).toBe('120:23:59');
  });

  const r = loadYaml(
    planWith(
      '  - id: A\n    name: A\n    steps:\n' +
        '      - { id: DAY, title: All day, date: 2026-11-12 }\n' +
        '      - { id: STRETCH, title: Stretch, date: { from: "2026-11-09 10:00", to: "2026-11-11 18:00" } }\n' +
        '      - { id: FINISHED, title: Done, date: 2026-11-15 }\n' +
        '      - { id: EXPIRED, title: Expired, deadline: 2026-11-08 }\n' +
        '      - { id: PAST, title: Past, date: "2026-11-09 08:00" }\n',
    ),
    NOW,
  );
  if (!r.plan) throw new Error(describeIssues(r));
  const plan = r.plan;
  const records: Record<string, NodeRecord | undefined> = { FINISHED: done() };
  const ev = evaluatePlan(plan, records, NOW);
  const ne = (id: string) => {
    const x = ev.nodes[id];
    if (!x) throw new Error(id);
    return x;
  };

  it('count to the start of an all-day date (its morning), and to the end of a range once started', () => {
    const t = stepTimers(ne('DAY'));
    expect(t.start?.getTime()).toBe(local('2026-11-12 00:00').getTime());
    expect(t.end?.getTime()).toBe(local('2026-11-13 00:00').getTime());
    expect(nextTimer(ne('DAY'), NOW)).toEqual({ kind: 'start', countdown: { days: 1, hours: 12, minutes: 0, past: false } });
    expect(nextTimer(ne('STRETCH'), NOW)).toEqual({ kind: 'end', countdown: { days: 1, hours: 6, minutes: 0, past: false } });
  });

  it('show nothing for steps done, without dates ahead, or past', () => {
    expect(nextTimer(ne('FINISHED'), NOW)).toBeNull();
    expect(nextTimer(ne('PAST'), NOW)).toBeNull();
    expect(stepTimers(ne('EXPIRED'))).toEqual({ start: null, end: null });
  });

  it('a step failed by its hard deadline can still be checked, counting from the end of that day', () => {
    const late = lateCheck(ne('EXPIRED'));
    expect(ne('EXPIRED').status).toBe('failed');
    expect(late).toEqual({ reason: 'deadline', since: local('2026-11-09 00:00') });
    expect(lateCheck(ne('DAY'))).toBeNull();
  });
});

describe('the shape of a batch of edits', () => {
  const U = 'a'.repeat(64);
  const V = 'b'.repeat(64);
  it('accepts every operation well formed', () => {
    const ops = [
      { op: 'plan.update', set: { title: 'X' } },
      { op: 'timeline.replace', items: [{ date: '2026-11-10', text: 'T' }] },
      { op: 'line.create', uid: U, line: { name: 'L' }, position: 0 },
      { op: 'line.update', uid: U, set: { name: 'M' } },
      { op: 'line.delete', uid: U, steps: 'move', target: V, detach: true },
      { op: 'line.reorder', order: [U, V] },
      { op: 'step.create', uid: V, line: U, step: { title: 'S' } },
      { op: 'step.update', uid: V, set: { title: 'S2' } },
      { op: 'step.move', uid: V, line: U },
      { op: 'step.delete', uid: V, detach: false },
    ];
    const r = checkEditOps(ops);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.ops).toHaveLength(ops.length);
  });

  it('refuses empty or oversized batches, unknown operations and every malformed field (saying which)', () => {
    expect(checkEditOps([])).toEqual({ ok: false, params: { field: 'ops', max: PLAN_LIMITS.opsPerRequest } });
    expect(checkEditOps('ops')).toMatchObject({ ok: false });
    expect(checkEditOps(Array.from({ length: PLAN_LIMITS.opsPerRequest + 1 }, () => ({ op: 'plan.update', set: {} })))).toMatchObject({ ok: false, params: { field: 'ops' } });
    const field = (op: unknown) => {
      const r = checkEditOps([op]);
      return r.ok ? null : r.params['field'];
    };
    expect(field(null)).toBe('op');
    expect(field([1])).toBe('op');
    expect(field(new Date())).toBe('op');
    expect(field({ op: 'plan.delete' })).toBe('op');
    expect(field({ op: 'plan.update', set: [] })).toBe('set');
    expect(field({ op: 'timeline.replace', items: [1] })).toBe('items');
    expect(field({ op: 'timeline.replace', items: Array.from({ length: PLAN_LIMITS.timeline + 1 }, () => ({})) })).toBe('items');
    expect(field({ op: 'line.create', uid: 'short', line: {} })).toBe('uid');
    expect(field({ op: 'line.create', line: 'L' })).toBe('line');
    expect(field({ op: 'line.create', line: {}, position: -1 })).toBe('position');
    expect(field({ op: 'line.create', line: {}, position: 1.5 })).toBe('position');
    expect(field({ op: 'line.update', uid: U })).toBe('set');
    expect(field({ op: 'line.update', set: {} })).toBe('uid');
    expect(field({ op: 'line.delete', uid: U, steps: 'keep' })).toBe('steps');
    expect(field({ op: 'line.delete', uid: U, steps: 'move' })).toBe('target');
    expect(field({ op: 'line.delete', uid: U, steps: 'delete', detach: 'yes' })).toBe('detach');
    expect(field({ op: 'line.reorder', order: [U, 'x'] })).toBe('order');
    expect(field({ op: 'step.create', line: U, step: {}, uid: 1 })).toBe('uid');
    expect(field({ op: 'step.create', line: 'x', step: {} })).toBe('line');
    expect(field({ op: 'step.create', line: U, step: null })).toBe('step');
    expect(field({ op: 'step.update', uid: U, set: null })).toBe('set');
    expect(field({ op: 'step.move', uid: U })).toBe('line');
    expect(field({ op: 'step.move', line: U })).toBe('uid');
    expect(field({ op: 'step.delete', uid: 'x' })).toBe('uid');
    expect(field({ op: 'step.delete', uid: U, detach: 1 })).toBe('detach');
    // The position of the bad operation in the batch
    const r = checkEditOps([
      { op: 'plan.update', set: {} },
      { op: 'step.move', uid: U },
    ]);
    expect(r).toEqual({ ok: false, params: { op: 2, field: 'line' } });
  });
});
