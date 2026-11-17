import { FORMAT_VERSION } from '@plan/config';
import { evaluatePlan, type CompiledPlan } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { PRACTICE_STAGES, practiceLines, practiceReport, type PracticeStart } from '../src/lib/practiceModel.ts';

/**
 * The guided practice: two lines built by hand (START → A → B → C → D and START → E → F → G), B also
 * needs F, C opens 1 hour after B is done and has 4 hours to be done, G must be done within a week.
 * The steps are recognised by how they are linked (any names, any order of creation); only lines
 * created after the practice started count.
 */

const STARTED = new Date(2026, 10, 13, 10, 0).getTime();

interface Parts {
  dinner?: string;
  guests?: string;
  extraLines?: string;
  /** Lines written before the dinner (their order in the file) */
  guestsFirst?: boolean;
}

const C_OK = 'not_before: "BUY.done + 1 h", deadline: "BUY.done + 5 h"';
const G_OK = 'deadline: 2026-11-19';

function dinner(c = C_OK, d = '{ id: SERVE, title: Serve the dinner, requires: COOK }', b = 'requires: [MENU, INVITE]'): string {
  return `  - id: DIN
    name: Dinner
    order: 1
    steps:
      - { id: MENU, title: Choose the menu }
      - { id: BUY, title: Buy the groceries, ${b} }
      - { id: COOK, title: Cook the dinner, requires: BUY${c ? `, ${c}` : ''} }
      - ${d}
`;
}

function guests(g = G_OK, order = 2): string {
  return `  - id: GUE
    name: Guests
    order: ${order}
    steps:
      - { id: LIST, title: Make the guest list }
      - { id: INVITE, title: Send the invitations, requires: LIST }
      - { id: CONFIRM, title: Confirm who is coming, requires: INVITE${g ? `, ${g}` : ''} }
`;
}

function build(p: Parts): CompiledPlan {
  const lines = p.guestsFirst ? [p.guests ?? '', p.dinner ?? ''] : [p.dinner ?? '', p.guests ?? ''];
  const text = `format: ${FORMAT_VERSION}\nplan:\n  title: Dinner at home\n  start: 2026-11-13\nlines:\n${p.extraLines ?? ''}${lines.join('')}`;
  const r = loadPlanText(text, { now: new Date(STARTED) });
  if (!r.plan) throw new Error(`fixture: ${JSON.stringify(r.issues.filter((i) => i.severity !== 'warning' && i.severity !== 'info'))}`);
  return r.plan;
}

const report = (plan: CompiledPlan, start: PracticeStart = { startedAt: STARTED, baseline: [] }) => practiceReport(plan, evaluatePlan(plan, {}, new Date(STARTED), {}), start);
const laneUid = (plan: CompiledPlan, id: string) => plan.lanes.find((l) => l.id === id)!.uid;

describe('the practice of two lines', () => {
  it('a plan without new lines has done nothing yet, and the first thing to do is the first line', () => {
    const plan = build({ extraLines: '  - id: OLD\n    name: Old line\n    steps:\n      - { id: OLD_A, title: Something else }\n' });
    const r = report(plan, { startedAt: STARTED, baseline: [laneUid(plan, 'OLD')] });
    expect(r.completed).toBe(0);
    expect(r.current).toBe('line1');
    expect(r.binding.line1).toBeNull();
  });

  it('the whole exercise done: every stage, the binding of every step, nothing left', () => {
    const plan = build({ dinner: dinner(), guests: guests() });
    const r = report(plan);
    expect(r.current).toBeNull();
    expect(r.completed).toBe(PRACTICE_STAGES.length);
    expect(r.binding.steps).toEqual({ a: 'MENU', b: 'BUY', c: 'COOK', d: 'SERVE', e: 'LIST', f: 'INVITE', g: 'CONFIRM' });
    expect(r.binding.line1).toBe(laneUid(plan, 'DIN'));
    expect(r.binding.line2).toBe(laneUid(plan, 'GUE'));
    expect(r.hints).toEqual({});
    expect(practiceLines(plan, { startedAt: STARTED, baseline: [] }).sort()).toEqual([laneUid(plan, 'DIN'), laneUid(plan, 'GUE')].sort());
  });

  it('recognises the lines whatever their order in the plan, and ignores the lines that were there before', () => {
    const plan = build({ dinner: dinner(), guests: guests(G_OK, 0), guestsFirst: true, extraLines: '  - id: OLD\n    name: Old line\n    steps:\n      - { id: OLD_A, title: Something else }\n      - { id: OLD_B, title: And more, requires: OLD_A }\n' });
    const r = report(plan, { startedAt: STARTED, baseline: [laneUid(plan, 'OLD')] });
    expect(r.current).toBeNull();
    expect(r.binding.line1).toBe(laneUid(plan, 'DIN'));
    expect(practiceLines(plan, { startedAt: STARTED, baseline: [laneUid(plan, 'OLD')] })).not.toContain(laneUid(plan, 'OLD'));
  });

  it('goes stage by stage: a line alone, then its steps', () => {
    const one = build({ dinner: '  - id: DIN\n    name: Dinner\n    steps:\n      - { id: MENU, title: Choose the menu }\n' });
    expect(report(one)).toMatchObject({ completed: 2, current: 'b' });
    const two = build({ dinner: dinner(C_OK, '{ id: SERVE, title: Serve the dinner, requires: COOK }', 'requires: MENU') });
    // Without the second line: the dinner is complete except the requirement that crosses lines and the window counted from B
    const r = report(two);
    expect(r.done).toMatchObject({ line1: true, a: true, b: true, c: true, d: true, line2: false, cross: false, window: true });
    expect(r.current).toBe('line2');
  });

  it('the requirement that crosses from «Guests» to «Dinner» is needed', () => {
    const r = report(build({ dinner: dinner(C_OK, '{ id: SERVE, title: Serve the dinner, requires: COOK }', 'requires: MENU'), guests: guests() }));
    expect(r.current).toBe('cross');
    expect(r.done.cross).toBe(false);
  });

  it('the window of C: 1 hour after B is done, then 4 hours (counted from B or from its own start)', () => {
    expect(report(build({ dinner: dinner('not_before: "BUY.done + 60 min", deadline: "COOK.not_before + 4 h"'), guests: guests() })).done.window).toBe(true);
    expect(report(build({ dinner: dinner(''), guests: guests() })).hints.window).toBe('no-not-before');
    expect(report(build({ dinner: dinner('not_before: "BUY.done + 2 h", deadline: "BUY.done + 5 h"'), guests: guests() })).hints.window).toBe('not-before-wrong');
    expect(report(build({ dinner: dinner('not_before: "BUY.done + 1 h"'), guests: guests() })).hints.window).toBe('no-deadline');
    expect(report(build({ dinner: dinner('not_before: "BUY.done + 1 h", due: "BUY.done + 5 h"'), guests: guests() })).hints.window).toBe('soft-deadline');
    expect(report(build({ dinner: dinner('not_before: "BUY.done + 1 h", deadline: "BUY.done + 4 h"'), guests: guests() })).hints.window).toBe('deadline-wrong');
  });

  it('G must be done within a week of the start of the practice, on a fixed day', () => {
    expect(report(build({ dinner: dinner(), guests: guests('deadline: 2026-11-20') })).done.week).toBe(true);
    expect(report(build({ dinner: dinner(), guests: guests('deadline: start + 1 w') })).done.week).toBe(true);
    expect(report(build({ dinner: dinner(), guests: guests('') })).hints.week).toBe('no-deadline');
    expect(report(build({ dinner: dinner(), guests: guests('due: 2026-11-19') })).hints.week).toBe('soft-deadline');
    expect(report(build({ dinner: dinner(), guests: guests('deadline: today + 1 w') })).hints.week).toBe('deadline-moves');
    expect(report(build({ dinner: dinner(), guests: guests('deadline: 2026-12-20') })).hints.week).toBe('deadline-far');
    expect(report(build({ dinner: dinner(), guests: guests('deadline: 2026-11-01') })).hints.week).toBe('deadline-far');
  });

  it('the steps of the exercise are activities, and D is the goal of its line', () => {
    const wait = report(build({ dinner: dinner(C_OK, '{ id: SERVE, title: Serve the dinner, type: wait, requires: COOK }'), guests: guests() }));
    expect(wait.done.d).toBe(false);
    expect(wait.hints.d).toBe('not-task');
    const other = build({
      dinner: dinner(C_OK).replace('    order: 1\n', '    order: 1\n    goal: COOK\n'),
      guests: guests(),
    });
    const r = report(other);
    expect(r.done.d).toBe(false);
    expect(r.hints.d).toBe('not-goal');
  });

  it('an archived new line does not count', () => {
    const plan = build({ dinner: dinner().replace('    order: 1\n', '    order: 1\n    archived: true\n'), guests: guests() });
    const r = report(plan);
    expect(r.binding.line1).not.toBe(laneUid(plan, 'DIN'));
    expect(r.done.cross).toBe(false);
  });
});
