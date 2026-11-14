import { describe, expect, it } from 'vitest';
import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type NodeRecord, type StateMap } from '../src/index.ts';
import { fixtureFree, local } from './waits.helpers.ts';

/**
 * APP_ESPERAS_AUTO: waits with a fixed time complete by themselves when their requirements are met
 * at that time or within their range, and never when their requirements are not met.
 */

const doneAt = (iso: string): NodeRecord => ({ checked: true, choice: null, value: null, iteration: 0, doneAt: iso, failedAck: null, updatedAt: iso });

/** A task A, and a wait W that requires it, with the given dates; and a step N that counts from W */
function plan(wait: string): CompiledPlan {
  return fixtureFree(`  - id: L
    name: Línea
    goal: N
    steps:
      - { id: A, title: Pedir la hora }
      - { id: W, type: wait, title: Esperar, requires: A, ${wait} }
      - { id: N, type: milestone, title: Listo, requires: W }
      - { id: F, title: Después, requires: W, date: W.done + 1 d }
`);
}

const status = (p: CompiledPlan, state: StateMap, now: string) => {
  const ev = evaluatePlan(p, state, local(now));
  return { w: ev.nodes['W']?.status, n: ev.nodes['N']?.status, wDone: ev.dates.field('W', 'done')?.date.getTime() ?? null, f: ev.nodes['F']?.timing.scheduled?.date.getTime() ?? null };
};

describe('waits with a fixed time complete by themselves', () => {
  it('at their time, once the requirements are met (and not before)', () => {
    const p = plan('date: 2026-11-10 15:00');
    const a = { A: doneAt(local('2026-11-09 10:00').toISOString()) };
    expect(status(p, a, '2026-11-10 14:59').w).not.toBe('done');
    const after = status(p, a, '2026-11-10 15:00');
    expect(after.w).toBe('done');
    expect(after.n).toBe('done');
    expect(after.wDone).toBe(local('2026-11-10 15:00').getTime());
    // Dates counted from it use the moment it completed
    expect(after.f).toBe(local('2026-11-11').getTime());
  });

  it('never when the requirements are not met, even long after its time', () => {
    const p = plan('date: 2026-11-10 15:00');
    const s = status(p, {}, '2026-11-20 10:00');
    expect(s.w).not.toBe('done');
    expect(s.wDone).toBeNull();
    expect(s.f).toBeNull();
  });

  it('requirements met after its time: it completes when they are met', () => {
    const p = plan('date: 2026-11-10 15:00');
    const s = status(p, { A: doneAt(local('2026-11-12 09:30').toISOString()) }, '2026-11-12 10:00');
    expect(s.w).toBe('done');
    expect(s.wDone).toBe(local('2026-11-12 09:30').getTime());
  });

  it('a whole day: from the start of that day', () => {
    const p = plan('date: 2026-11-10');
    const a = { A: doneAt(local('2026-11-01 10:00').toISOString()) };
    expect(status(p, a, '2026-11-09 23:59').w).not.toBe('done');
    expect(status(p, a, '2026-11-10 00:00').w).toBe('done');
  });

  it('a range: when the requirements are met within it, limits included', () => {
    const p = plan('date: { from: 2026-11-10 09:00, to: 2026-11-10 13:00 }');
    // Met before the range: completes at its start
    const before = { A: doneAt(local('2026-11-09 18:00').toISOString()) };
    expect(status(p, before, '2026-11-10 08:59').w).not.toBe('done');
    expect(status(p, before, '2026-11-10 09:00')).toMatchObject({ w: 'done', wDone: local('2026-11-10 09:00').getTime() });
    // Met inside the range (at its very end): completes then
    const atEnd = { A: doneAt(local('2026-11-10 13:00').toISOString()) };
    expect(status(p, atEnd, '2026-11-10 13:05')).toMatchObject({ w: 'done', wDone: local('2026-11-10 13:00').getTime() });
    // Met after the range: left to be checked by hand
    const late = { A: doneAt(local('2026-11-10 13:01').toISOString()) };
    expect(status(p, late, '2026-11-10 14:00').w).not.toBe('done');
  });

  it('«auto_complete» works as before, with its requirements met', () => {
    const p = plan('auto_complete: 2026-11-15');
    expect(status(p, {}, '2026-11-16 10:00').w).not.toBe('done');
    expect(status(p, { A: doneAt(local('2026-11-01 10:00').toISOString()) }, '2026-11-15 00:00').w).toBe('done');
  });

  it('a wait without a time still waits to be checked', () => {
    const p = plan('expected: { from: A.done + 2 d, to: A.done + 5 d }');
    expect(status(p, { A: doneAt(local('2026-11-01 10:00').toISOString()) }, '2026-11-20 10:00').w).not.toBe('done');
  });
});


describe('cancelled automatic steps and completion-date references', () => {
  const p = fixtureFree(`  - id: L
    name: Línea
    goal: W
    steps:
      - { id: A, title: Automatic step, auto_complete: "2026-11-10 10:00" }
      - { id: W, type: wait, title: One hour after A, requires: none, auto_complete: "A.done + 1 h" }
`);
  const before = local('2026-11-10 09:00');
  const after = local('2026-11-10 12:00');

  it('a step cancelled before its automatic time never publishes A.done or completes the independent wait', () => {
    expect(p.nodes['A']?.checkable).toBe(true);
    const intent = planIntent(p, evaluatePlan(p, {}, before), { type: 'phase', nodeId: 'A', phase: 'cancelled' });
    expect(intent.rejected).not.toBe(true);
    const state = applyOps({}, intent.ops, before.toISOString());

    const ev = evaluatePlan(p, state, after);
    expect(ev.nodes['A']?.status).toBe('cancelled');
    expect(ev.nodes['A']?.done).toBe(false);
    expect(ev.dates.field('A', 'done')).toBeNull();
    expect(ev.nodes['W']?.timing.autoAt).toBeNull();
    expect(ev.nodes['W']?.done).toBe(false);
    expect(ev.dates.field('W', 'done')).toBeNull();
  });

  it('without cancellation A.done is published and the independent wait completes at A.done + 1 h', () => {
    const ev = evaluatePlan(p, {}, after);
    expect(ev.nodes['A']?.status).toBe('done');
    expect(ev.dates.field('A', 'done')?.date.getTime()).toBe(local('2026-11-10 10:00').getTime());
    expect(ev.nodes['W']?.status).toBe('done');
    expect(ev.dates.field('W', 'done')?.date.getTime()).toBe(local('2026-11-10 11:00').getTime());
  });
});
