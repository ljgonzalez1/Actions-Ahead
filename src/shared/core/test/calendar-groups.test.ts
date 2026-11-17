import { CALENDAR_GROUPS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { agendaDays, agendaEvents, buildTimeline, evaluatePlan, type NodeRecord, type StateMap } from '../src/index.ts';
import { fixtureFree, local } from './waits.helpers.ts';

/**
 * Visibility filters of the calendar: every event in exactly one group, from the real states of
 * the plan, with a clear priority; filtering never touches the plan.
 */

const NOW = local('2026-11-10 12:00');
const done = (iso: string): NodeRecord => ({ checked: true, choice: null, value: null, iteration: 0, doneAt: iso, failedAck: null, updatedAt: iso });
const chosen = (option: string): NodeRecord => ({ checked: false, choice: option, value: null, iteration: 0, doneAt: local('2026-11-01 10:00').toISOString(), failedAck: null, updatedAt: null });

const plan = fixtureFree(`  - id: A
    name: Paperwork
    steps:
      - { id: FINISHED, title: Done, date: 2026-11-05 }
      - { id: LATE, title: Late, date: 2026-11-08 }
      - { id: FAILED, title: Failed, date: 2026-11-01, deadline: 2026-11-03 }
      - { id: COURSE, title: In progress, date: { from: 2026-11-09, to: 2026-11-12 } }
      - { id: NEXT_ONE, title: Next, date: 2026-11-20 }
      - { id: WAITING, title: Wait, requires: LATE, date: 2026-11-25 }
      - { id: BLOQ, title: Blocked by hand, date: 2026-11-21, blocked: A paper is missing }
      - { id: NOTE, type: note, title: Note, date: 2026-11-22, annotates: NEXT_ONE }
  - id: B
    name: Decision
    steps:
      - { id: CHOOSE, type: decision, title: Choose, options: [Train, Plane] }
      - { id: TRAIN, title: Train, requires: CHOOSE=Train, date: 2026-11-24 }
      - { id: PLANE, title: Plane, requires: CHOOSE=Plane, date: 2026-11-24 }
  - id: C
    name: Cancelled
    cancelled: true
    steps:
      - { id: CANCELLED, title: Cancelled, date: 2026-11-26 }
`);

const state: StateMap = { FINISHED: done(local('2026-11-05 10:00').toISOString()), CHOOSE: chosen('Plane') };

const groups = (s: StateMap = state) => {
  const ev = evaluatePlan(plan, s, NOW);
  const out: Record<string, string | null> = {};
  for (const e of agendaEvents(buildTimeline(plan, ev), plan, ev)) out[e.key] = e.group;
  return out;
};

describe('groups of the calendar', () => {
  it('come from the states of the plan, one per event', () => {
    const g = groups();
    expect(g['FINISHED.date']).toBe('done');
    expect(g['LATE.date']).toBe('overdue');
    expect(g['FAILED.date']).toBe('failed');
    expect(g['FAILED.deadline']).toBe('failed');
    expect(g['COURSE.date']).toBe('active');
    expect(g['NEXT_ONE.date']).toBe('pending');
    // Waiting for a requirement that may still be met, or blocked by hand: still pending
    expect(g['WAITING.date']).toBe('pending');
    expect(g['BLOQ.date']).toBe('pending');
    // Another option was chosen: it will not be done
    expect(g['TRAIN.date']).toBe('blocked');
    expect(g['PLANE.date']).toBe('pending');
    expect(g['CANCELLED.date']).toBe('cancelled');
    // Notes have no state of their own
    expect(g['NOTE.date']).toBeNull();
    for (const v of Object.values(g)) if (v !== null) expect(CALENDAR_GROUPS).toContain(v);
  });

  it('done wins over overdue; a whole day is not overdue until it ends', () => {
    const g = groups({ ...state, LATE: done(local('2026-11-10 09:00').toISOString()) });
    expect(g['LATE.date']).toBe('done');
    const today = fixtureFree(`  - id: A
    name: Today
    steps:
      - { id: THIS_DAY, title: Today, date: 2026-11-10 }
      - { id: HOUR, title: At ten, date: 2026-11-10 10:00 }
`);
    const ev = evaluatePlan(today, {}, NOW);
    const byKey = Object.fromEntries(agendaEvents(buildTimeline(today, ev), today, ev).map((e) => [e.key, e.group]));
    expect(byKey['THIS_DAY.date']).toBe('pending');
    expect(byKey['HOUR.date']).toBe('overdue');
  });

  it('filter what is shown, without changing the evaluation', () => {
    const ev = evaluatePlan(plan, state, NOW);
    const entries = buildTimeline(plan, ev);
    const all = agendaDays(local('2026-11-01'), 30, entries, plan, ev).flatMap((d) => d.events.map((e) => e.key));
    const onlyDone = agendaDays(local('2026-11-01'), 30, entries, plan, ev, (e) => e.group === null || e.group === 'done').flatMap((d) => d.events.map((e) => e.key));
    expect(new Set(onlyDone)).toEqual(new Set(['FINISHED.date', 'NOTE.date']));
    expect(all.length).toBeGreaterThan(onlyDone.length);
    expect(evaluatePlan(plan, state, NOW).nodes['LATE']?.status).toBe(ev.nodes['LATE']?.status);
  });
});
