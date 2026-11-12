import { evaluatePlan, type CompiledPlan, type Issue } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { describe, expect, it } from 'vitest';
import { combineProblems, issueKey, wizardProblems, type WizardForm } from '../src/views/wizard/checks.ts';

/** APP_CREAR_ERRORES / APP_CREAR_FECHAS: what the wizard says before «Create» */

const NOW = new Date(2026, 10, 10, 12, 0);
const es = localeSync('es_CL').m;
const en = localeSync('en_GB').m;

const YAML = `format: 8
plan:
  title: Mudanza
lines:
  - id: MUD
    name: Mudanza
    goal: LISTO
    steps:
      - { id: CAJAS, title: Comprar cajas, state: done }
      - { id: CAMION, title: Reservar el camión, date: 2026-11-20 }
      - { id: LISTO, type: milestone, title: Todo listo, requires: CAMION }
`;

function fixture(): CompiledPlan {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.plan) throw new Error(r.issues.map((i) => i.code).join(', '));
  return r.plan;
}

const plan = fixture();
const lane = plan.lanes.find((l) => l.id === 'MUD');
const base: WizardForm = {
  title: 'Embalar la cocina',
  description: '',
  kind: 'task',
  options: [],
  selection: 'single',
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

/** «Comprar cajas» is done (as the database would say) */
const state = { CAJAS: { checked: true, choice: null, value: null, iteration: 0, doneAt: '2026-11-02T10:00:00.000Z', failedAck: null, updatedAt: null } };
const ev = evaluatePlan(plan, state, NOW);
const check = (form: Partial<WizardForm>, more: { mode?: 'step' | 'line'; option?: string; tag?: string; m?: typeof es } = {}) =>
  wizardProblems({ form: { ...base, ...form }, mode: more.mode ?? 'step', plan, ev, now: NOW, pendingOption: more.option ?? '', pendingTag: more.tag ?? '', m: more.m ?? es });
const codes = (list: ReturnType<typeof check>) => list.map((p) => `${p.severity}:${p.code}`);

describe('the wizard says what is missing', () => {
  it('a title, the name of a new line, the options of a decision', () => {
    expect(codes(check({ title: '  ' }))).toContain('error:title-missing');
    expect(check({ title: '' }).find((p) => p.code === 'title-missing')).toMatchObject({ step: 'what', lazy: true });
    expect(codes(check({ lineUid: 'new', newLine: '' }))).toContain('error:line-name-missing');
    expect(check({ lineUid: 'new' }, { mode: 'line' }).find((p) => p.code === 'line-name-missing')?.text).toBe(es.wizard.check.lineNameMissing);
    expect(codes(check({ kind: 'decision' }))).toContain('error:decision-no-options');
    expect(codes(check({ kind: 'decision', options: ['Sí'] }))).toContain('warning:options-one');
    expect(codes(check({ kind: 'decision', options: ['Sí', 'No'] }))).toEqual([]);
    expect(codes(check({ kind: 'decision', selection: 'multiple', options: ['Sí', 'No'] }))).toEqual([]);
  });

  it('texts typed but not added, repeated names and a goal that is replaced', () => {
    expect(check({ kind: 'decision', options: ['Sí'] }, { option: 'Tal vez' }).find((p) => p.code === 'option-pending')?.text).toContain('«Tal vez»');
    expect(codes(check({}, { tag: 'urgente' }))).toContain('warning:tag-pending');
    expect(codes(check({ title: 'reservar el CAMIÓN' }))).toContain('warning:title-repeated');
    expect(codes(check({ lineUid: 'new', newLine: 'mudanza' }))).toContain('warning:line-repeated');
    expect(check({ goal: true }).find((p) => p.code === 'goal-replaces')?.text).toContain('«Todo listo»');
  });

  it('a step that would need and wait for the same one, and a done step that would wait', () => {
    expect(codes(check({ requires: ['CAMION'], dependents: ['CAMION'] }))).toContain('error:both-ways');
    expect(ev.nodes['CAJAS']?.done).toBe(true);
    expect(codes(check({ dependents: ['CAJAS'] }))).toContain('warning:dependent-done');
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
    expect(late?.text).toMatch(/fecha límite/);
    expect(late?.text).toMatch(/Cambia la fecha/);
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
    const later = check({ date: '2026-11-15', requires: ['CAMION'] }).find((p) => p.code === 'requirement-later');
    expect(later?.text).toContain('«Reservar el camión»');
  });

  it('every message exists in English too, without missing values', () => {
    const all = check(
      { title: '', kind: 'decision', options: ['Sí'], lineUid: 'new', newLine: '', goal: true, requires: ['CAMION'], dependents: ['CAMION', 'CAJAS'], date: '2026-11-25', due: '2026-11-21', deadline: '2026-11-01', durationN: '1.5' },
      { option: 'Tal vez', tag: 'x', m: en },
    );
    expect(all.length).toBeGreaterThan(8);
    for (const p of all) expect(p.text).not.toMatch(/undefined|NaN|\[object/);
  });
});

describe('the plan rules, in the wizard', () => {
  const issue = (code: Issue['code'], severity: Issue['severity'], params: Issue['params'] = {}): Issue => ({ code, severity, params, nodeId: 'EMBALAR' });

  it('only the new ones, without those the wizard already says, each at its question', () => {
    const old = issue('deadline-unreachable', 'warning', { step: 'LISTO' });
    const found = [old, issue('title-missing', 'warning'), issue('date-before-requirement', 'error', { step: 'EMBALAR', ref: 'CAMION' }), issue('cycle', 'error')];
    const local = check({ date: '2026-11-15', requires: ['CAMION'], dependents: ['CAMION'] });
    const all = combineProblems(local, found, new Set([issueKey(old)]), (i) => i.code);
    const plan = all.filter((p) => !local.includes(p));
    expect(plan.map((p) => `${p.step}:${p.code}`)).toEqual(['when:date-before-requirement']);
    // The requirement planned too late is said once, as the plan rule
    expect(all.some((p) => p.code === 'requirement-later')).toBe(false);
    expect(all.some((p) => p.code === 'both-ways')).toBe(true);
  });
});
