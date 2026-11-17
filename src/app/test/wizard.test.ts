import { evaluatePlan, type CompiledPlan, type Issue } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { describe, expect, it } from 'vitest';
import { combineProblems, issueKey, wizardProblems, type WizardForm } from '../src/views/wizard/checks.ts';
import { FORMAT_VERSION } from '@plan/config';

/** REQ_CREATE_ERRORS / REQ_CREATE_DATES: what the wizard says before «Create» */

const NOW = new Date(2026, 10, 10, 12, 0);
const es = localeSync('es_CL').m;
const en = localeSync('en_US').m;

const YAML = `format: ${FORMAT_VERSION}
plan:
  title: Moving
lines:
  - id: MUD
    name: Moving
    goal: READY
    steps:
      - { id: BOXES, title: Buy boxes, state: done }
      - { id: TRUCK, title: Book the truck, date: 2026-11-20 }
      - { id: READY, type: milestone, title: All ready, requires: TRUCK }
`;

function fixture(): CompiledPlan {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.plan) throw new Error(r.issues.map((i) => i.code).join(', '));
  return r.plan;
}

const plan = fixture();
const lane = plan.lanes.find((l) => l.id === 'MUD');
const base: WizardForm = {
  title: 'Pack the kitchen',
  description: '',
  kind: 'task',
  options: [],
  lineUid: lane?.uid ?? 'new',
  newLine: '',
  priority: 'normal',
  tabs: [],
  goal: false,
  requires: [],
  dependents: [],
  blocked: '',
  date: '',
  time: '',
  durationN: '',
  durationU: 'd',
  due: '',
  deadline: '',
  address: '',
  tags: [],
  files: [],
};

/** «Buy boxes» is done (as the database would say) */
const state = { BOXES: { checked: true, choice: null, value: null, iteration: 0, doneAt: '2026-11-02T10:00:00.000Z', failedAck: null, updatedAt: null } };
const ev = evaluatePlan(plan, state, NOW);
const check = (form: Partial<WizardForm>, more: { mode?: 'step' | 'line'; option?: string; tag?: string; m?: typeof es } = {}) =>
  wizardProblems({ form: { ...base, ...form }, mode: more.mode ?? 'step', plan, ev, now: NOW, pendingOption: more.option ?? '', pendingTag: more.tag ?? '', m: more.m ?? en });
const codes = (list: ReturnType<typeof check>) => list.map((p) => `${p.severity}:${p.code}`);

describe('the wizard says what is missing', () => {
  it('a title, the name of a new line, the options of a decision', () => {
    expect(codes(check({ title: '  ' }))).toContain('error:title-missing');
    expect(check({ title: '' }).find((p) => p.code === 'title-missing')).toMatchObject({ step: 'what', lazy: true });
    expect(codes(check({ lineUid: 'new', newLine: '' }))).toContain('error:line-name-missing');
    expect(check({ lineUid: 'new' }, { mode: 'line' }).find((p) => p.code === 'line-name-missing')?.text).toBe(en.wizard.check.lineNameMissing);
    expect(codes(check({ kind: 'decision' }))).toContain('error:decision-no-options');
    expect(codes(check({ kind: 'decision', options: ['Yes'] }))).toContain('warning:options-one');
    expect(codes(check({ kind: 'decision', options: ['Yes', 'No'] }))).toEqual([]);
  });

  it('texts typed but not added, repeated names and a goal that is replaced', () => {
    expect(check({ kind: 'decision', options: ['Yes'] }, { option: 'Maybe' }).find((p) => p.code === 'option-pending')?.text).toContain('«Maybe»');
    expect(codes(check({}, { tag: 'urgent' }))).toContain('warning:tag-pending');
    expect(codes(check({ title: 'book the TRUCK' }))).toContain('warning:title-repeated');
    expect(codes(check({ lineUid: 'new', newLine: 'moving' }))).toContain('warning:line-repeated');
    expect(check({ goal: true }).find((p) => p.code === 'goal-replaces')?.text).toContain('«All ready»');
  });

  it('a step that would need and wait for the same one, and a done step that would wait', () => {
    expect(codes(check({ requires: ['TRUCK'], dependents: ['TRUCK'] }))).toContain('error:both-ways');
    expect(ev.nodes['BOXES']?.done).toBe(true);
    expect(codes(check({ dependents: ['BOXES'] }))).toContain('warning:dependent-done');
  });
});

describe('the wizard says which date is wrong and how to fix it', () => {
  it('dates in the past (a whole day counts until it ends)', () => {
    expect(codes(check({ date: '2026-11-09' }))).toContain('warning:date-past');
    expect(codes(check({ date: '2026-11-10' }))).not.toContain('warning:date-past');
    expect(codes(check({ date: '2026-11-10', time: '09:00' }))).toContain('warning:date-past');
    expect(codes(check({ deadline: '2026-11-01' }))).toContain('warning:deadline-past');
    expect(codes(check({ due: '2026-11-01' }))).toContain('warning:due-past');
  });

  it('a date after the hard deadline is an error; a soft deadline out of place is a warning', () => {
    const late = check({ date: '2026-11-25', deadline: '2026-11-22' }).find((p) => p.code === 'date-after-deadline');
    expect(late).toMatchObject({ severity: 'error', step: 'when' });
    // It names both dates and what to change
    expect(late?.text).toMatch(/hard deadline/);
    expect(late?.text).toMatch(/Move the date/);
    // The same day is fine: a whole day ends at midnight
    expect(codes(check({ date: '2026-11-22', time: '18:00', deadline: '2026-11-22' }))).not.toContain('error:date-after-deadline');
    expect(codes(check({ date: '2026-11-25', due: '2026-11-21' }))).toContain('warning:due-before-date');
    expect(codes(check({ due: '2026-11-28', deadline: '2026-11-22' }))).toContain('warning:due-after-deadline');
  });

  it('durations, waits without a date and requirements planned later', () => {
    expect(codes(check({ durationN: '0' }))).toContain('error:duration-invalid');
    expect(codes(check({ durationN: '-2' }))).toContain('error:duration-invalid');
    expect(codes(check({ durationN: '1.5', durationU: 'd' }))).toContain('error:duration-decimal');
    expect(codes(check({ durationN: '1.5', durationU: 'h' }))).toEqual([]);
    expect(codes(check({ kind: 'wait' }))).toContain('info:wait-no-date');
    expect(codes(check({ kind: 'wait', date: '2026-11-15' }))).not.toContain('info:wait-no-date');
    const later = check({ date: '2026-11-15', requires: ['TRUCK'] }).find((p) => p.code === 'requirement-later');
    expect(later?.text).toContain('«Book the truck»');
  });

  it('every message exists in English too, without missing values', () => {
    const all = check(
      { title: '', kind: 'decision', options: ['Yes'], lineUid: 'new', newLine: '', goal: true, requires: ['TRUCK'], dependents: ['TRUCK', 'BOXES'], date: '2026-11-25', due: '2026-11-21', deadline: '2026-11-01', durationN: '1.5' },
      { option: 'Maybe', tag: 'x', m: en },
    );
    expect(all.length).toBeGreaterThan(8);
    for (const p of all) expect(p.text).not.toMatch(/undefined|NaN|\[object/);
  });
});

describe('the plan rules, in the wizard', () => {
  const issue = (code: Issue['code'], severity: Issue['severity'], params: Issue['params'] = {}): Issue => ({ code, severity, params, nodeId: 'EMBALAR' });

  it('only the new ones, without those the wizard already says, each at its question', () => {
    const old = issue('deadline-unreachable', 'warning', { step: 'READY' });
    const found = [old, issue('title-missing', 'warning'), issue('date-before-requirement', 'error', { step: 'EMBALAR', ref: 'TRUCK' }), issue('cycle', 'error')];
    const local = check({ date: '2026-11-15', requires: ['TRUCK'], dependents: ['TRUCK'] });
    const all = combineProblems(local, found, new Set([issueKey(old)]), (i) => i.code);
    const plan = all.filter((p) => !local.includes(p));
    expect(plan.map((p) => `${p.step}:${p.code}`)).toEqual(['when:date-before-requirement']);
    // The requirement planned too late is said once, as the plan rule
    expect(all.some((p) => p.code === 'requirement-later')).toBe(false);
    expect(all.some((p) => p.code === 'both-ways')).toBe(true);
  });
});
