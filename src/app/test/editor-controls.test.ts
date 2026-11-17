import { evaluatePlan, type CompiledPlan, type NodeRecord } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { describe, expect, it, vi } from 'vitest';
import { isBusinessDayRule, listDescendants, makeBusinessDayRule, previewBusinessDayRule, readBusinessDays } from '../src/views/editor/draft/businessDays.ts';
import { dateFromDoc, dateToDoc } from '../src/views/editor/model.ts';
import { amountAt, amountForKey, amountFromMinor, amountPosition, buildAmountScale, describeTarget, displayAmount, normalizeAmountText, readAmount, readQuantityText, typeAmount } from '../src/views/ui/controls/moneyModel.ts';
import { buildScale, describeWall, endFromValue, marginOf, moveRangeEnd, positionOf, readWall, slideEnd, stepFrom, typeEnd, valueAt, valueForKey, windowAround, writeWall } from '../src/views/ui/controls/rangeModel.ts';
import { FORMAT_VERSION } from '@plan/config';

vi.mock('../src/i18n/index.ts', () => ({ t: () => ({}) }));

/**
 * REQ_SLIDER_VIEW, REQ_SLIDER_EDIT, REQ_SLIDER_SYNC, REQ_MONEY_CONTROLS,
 * REQ_NEW_CONTROLS_QA, REQ_DATES_BUSINESS_DAYS_EDITOR: the models behind the sliders and the exact
 * fields (edges just before / at / after), the money controls and the business-day rule.
 */

const min = (text: string): number => {
  const v = readWall(text);
  if (!v || v.unit !== 'minute') throw new Error(text);
  return v.n;
};
const day = (text: string): number => {
  const v = readWall(text);
  if (!v || v.unit !== 'day') throw new Error(text);
  return v.n;
};

describe('REQ_SLIDER_VIEW · wall-clock readings', () => {
  it('a date without a time stays a day; with a time, a minute; round trip exact', () => {
    expect(readWall('2026-11-10')?.unit).toBe('day');
    expect(readWall('2026-11-10 17:30')?.unit).toBe('minute');
    expect(readWall('2026-11-10T17:30')?.unit).toBe('minute');
    for (const t of ['2026-11-10', '2026-11-10 17:32', '2026-12-31 23:59', '2027-01-01 00:00', '2028-02-29']) expect(writeWall(readWall(t) ?? { unit: 'day', n: 0 })).toBe(t);
    expect(readWall('2026-02-30')).toBeNull();
    expect(readWall('2026-11-10 24:00')).toBeNull();
    expect(readWall('tomorrow')).toBeNull();
  });

  it('«17:30 ± 1 h» is the window 16:30–18:30, never a duration', () => {
    const w = windowAround(min('2026-11-10 17:30'), 60);
    expect(writeWall({ unit: 'minute', n: w.from })).toBe('2026-11-10 16:30');
    expect(writeWall({ unit: 'minute', n: w.to })).toBe('2026-11-10 18:30');
    expect(marginOf(min('2026-11-10 17:30'), w.from, w.to)).toBe(60);
    // Not symmetric: not a «±» window
    expect(marginOf(min('2026-11-10 17:30'), min('2026-11-10 16:00'), w.to)).toBeNull();
    expect(windowAround(10, -5)).toEqual({ from: 10, to: 10 });
  });

  it('a window that crosses midnight keeps both days', () => {
    const w = windowAround(min('2026-11-10 23:30'), 60);
    expect(writeWall({ unit: 'minute', n: w.to })).toBe('2026-11-11 00:30');
    const s = buildScale('minute', [w.from, w.to]);
    expect(writeWall({ unit: 'minute', n: s.min })).toBe('2026-11-10 00:00');
    expect(writeWall({ unit: 'minute', n: s.max })).toBe('2026-11-12 00:00');
  });

  it('a multi-day range of days keeps its granularity (step of one day)', () => {
    const s = buildScale('day', [day('2026-11-10'), day('2026-11-20')]);
    expect(s.step).toBe(1);
    expect(s.min).toBeLessThan(day('2026-11-10'));
    expect(s.max).toBeGreaterThan(day('2026-11-20'));
    expect(writeWall({ unit: 'day', n: valueAt(s, positionOf(s, day('2026-11-15'))) })).toBe('2026-11-15');
  });

  it('DST: the repeated hour and the gap are told apart (America/Santiago and Europe/Madrid)', () => {
    // Europe/Madrid: 2026-03-29 02:30 does not exist; 2026-10-25 02:30 happens twice
    expect(describeWall({ unit: 'minute', n: min('2026-03-29 02:30') }, 'Europe/Madrid')).toBe('skipped');
    expect(describeWall({ unit: 'minute', n: min('2026-10-25 02:30') }, 'Europe/Madrid')).toBe('repeated');
    expect(describeWall({ unit: 'minute', n: min('2026-10-25 04:30') }, 'Europe/Madrid')).toBe('unique');
    // A day is never ambiguous
    expect(describeWall({ unit: 'day', n: day('2026-10-25') }, 'Europe/Madrid')).toBe('unique');
    // Wall arithmetic: the day of the change still has 1440 minutes on the scale
    expect(min('2026-10-26 00:00') - min('2026-10-25 00:00')).toBe(1440);
  });
});

describe('REQ_SLIDER_EDIT · keyboard, drag and the ends', () => {
  const s = buildScale('minute', [min('2026-11-10 16:30'), min('2026-11-10 18:30')]);

  it('the step follows the unit and the span', () => {
    expect(s.step).toBe(5);
    expect(buildScale('minute', [min('2026-11-10 10:00'), min('2026-11-10 14:00')]).step).toBe(15);
    expect(buildScale('minute', [min('2026-11-10 08:00'), min('2026-11-11 18:00')]).step).toBe(60);
    expect(buildScale('minute', [min('2026-11-01 08:00'), min('2026-11-20 08:00')]).step).toBe(1440);
  });

  it('arrows move one step from the exact value, landing on the grid; Home / End go to the ends', () => {
    const at = min('2026-11-10 17:32');
    expect(writeWall({ unit: 'minute', n: stepFrom(s, at, 1) })).toBe('2026-11-10 17:35');
    expect(writeWall({ unit: 'minute', n: stepFrom(s, at, -1) })).toBe('2026-11-10 17:30');
    expect(writeWall({ unit: 'minute', n: stepFrom(s, min('2026-11-10 17:30'), 1) })).toBe('2026-11-10 17:35');
    expect(writeWall({ unit: 'minute', n: stepFrom(s, min('2026-11-10 17:30'), -1) })).toBe('2026-11-10 17:25');
    expect(valueForKey(s, at, 'Home')).toBe(s.min);
    expect(valueForKey(s, at, 'End')).toBe(s.max);
    expect(valueForKey(s, at, 'PageUp')).toBe(min('2026-11-10 18:00'));
    expect(valueForKey(s, at, 'a')).toBeNull();
    // Never out of the scale
    expect(stepFrom(s, s.max, 1)).toBe(s.max);
    expect(stepFrom(s, s.min, -1)).toBe(s.min);
  });

  it('dragging lands on the grid; positions outside stay at the ends', () => {
    expect(valueAt(s, 0)).toBe(s.min);
    expect(valueAt(s, 1)).toBe(s.max);
    expect(valueAt(s, -1)).toBe(s.min);
    expect((valueAt(s, 0.123) - s.min) % s.step).toBe(0);
    expect(positionOf(s, s.min - 100)).toBe(0);
    expect(positionOf(s, s.max + 100)).toBe(1);
  });

  it('the ends never cross: just before, at and past the other end', () => {
    const r = { start: min('2026-11-10 16:30'), end: min('2026-11-10 18:30') };
    expect(moveRangeEnd(r, 'start', r.end - 1)).toEqual({ start: r.end - 1, end: r.end, stopped: null });
    expect(moveRangeEnd(r, 'start', r.end)).toEqual({ start: r.end, end: r.end, stopped: null });
    expect(moveRangeEnd(r, 'start', r.end + 1)).toEqual({ start: r.end, end: r.end, stopped: 'cross' });
    expect(moveRangeEnd(r, 'end', r.start - 1)).toEqual({ start: r.start, end: r.start, stopped: 'cross' });
    // A range without an end yet: the start moves freely
    expect(moveRangeEnd({ start: r.start, end: null }, 'start', r.end + 60).stopped).toBeNull();
  });

  it('hard limits stop the moving end and say which one', () => {
    const r = { start: min('2026-11-10 16:30'), end: min('2026-11-10 18:30') };
    const limits = { min: min('2026-11-10 16:00'), max: min('2026-11-10 19:00') };
    expect(moveRangeEnd(r, 'start', min('2026-11-10 15:00'), limits)).toMatchObject({ start: limits.min, stopped: 'min-limit' });
    expect(moveRangeEnd(r, 'end', min('2026-11-10 20:00'), limits)).toMatchObject({ end: limits.max, stopped: 'max-limit' });
    expect(moveRangeEnd(r, 'end', limits.max, limits).stopped).toBeNull();
  });
});

describe('REQ_SLIDER_SYNC · the exact field and the thumb', () => {
  it('an invalid text stays with its error and the last valid value is kept', () => {
    let e = endFromValue(readWall('2026-11-10 17:30'));
    e = typeEnd(e, '2026-11-10 17:3', 'minute');
    expect(e).toMatchObject({ text: '2026-11-10 17:3', error: 'invalid' });
    expect(writeWall(e.value ?? { unit: 'minute', n: 0 })).toBe('2026-11-10 17:30');
    e = typeEnd(e, '2026-11-10 17:32', 'minute');
    expect(e).toMatchObject({ text: '2026-11-10 17:32', error: null });
    // A minute the slider cannot represent exactly is not rounded
    expect(writeWall(e.value ?? { unit: 'minute', n: 0 })).toBe('2026-11-10 17:32');
  });

  it('a date without a time never gets one (and a time is not dropped silently)', () => {
    const e = typeEnd(endFromValue(readWall('2026-11-10')), '2026-11-10 09:00', 'day');
    expect(e.error).toBe('granularity');
    expect(e.value?.unit).toBe('day');
    expect(typeEnd(e, '2026-11-11', 'day')).toMatchObject({ error: null, value: { unit: 'day' } });
    expect(typeEnd(e, '', 'day')).toEqual({ text: '', value: null, error: null });
  });

  it('moving the thumb writes the canonical text: no loop, the same value both ways', () => {
    const e = slideEnd(min('2026-11-10 17:45'), 'minute');
    expect(e.text).toBe('2026-11-10 17:45');
    expect(typeEnd(e, e.text, 'minute')).toEqual(e);
  });
});

describe('REQ_MONEY_CONTROLS · amounts', () => {
  it('reads exact amounts in the minor unit of the currency', () => {
    expect(readAmount('150000', 'CLP')).toEqual({ ok: true, minor: 150000 });
    expect(readAmount('150.000', 'CLP')).toEqual({ ok: true, minor: 150000 });
    expect(readAmount('150 000', 'CLP')).toEqual({ ok: true, minor: 150000 });
    expect(readAmount('1,500', 'USD')).toEqual({ ok: true, minor: 150000 });
    expect(readAmount('1.500,25', 'EUR')).toEqual({ ok: true, minor: 150025 });
    expect(readAmount('1,500.25', 'USD')).toEqual({ ok: true, minor: 150025 });
    expect(readAmount('12,5', 'USD')).toEqual({ ok: true, minor: 1250 });
    expect(readAmount('1.500', 'KWD')).toEqual({ ok: true, minor: 1500 });
    expect(normalizeAmountText('1.234.567', 0)).toBe('1234567');
  });

  it('refuses what cannot be exact: decimals the currency does not have, negative, text, unknown currency', () => {
    expect(readAmount('10.5', 'CLP')).toMatchObject({ ok: false, error: 'decimals', decimals: 0 });
    expect(readAmount('10.5555', 'USD')).toMatchObject({ ok: false, error: 'decimals' });
    // Three digits after a single mark group thousands in a currency with fewer decimals
    expect(readAmount('10.555', 'USD')).toEqual({ ok: true, minor: 1055500 });
    expect(readAmount('-5', 'USD')).toMatchObject({ ok: false, error: 'negative' });
    expect(readAmount('abc', 'USD')).toMatchObject({ ok: false, error: 'invalid' });
    expect(readAmount('', 'USD')).toMatchObject({ ok: false, error: 'invalid' });
    expect(readAmount('10', 'XX')).toMatchObject({ ok: false, error: 'currency' });
    expect(readAmount('1e5', 'USD')).toMatchObject({ ok: false });
  });

  it('0, partial, exact and excess: the excess is kept and marked, never cut', () => {
    const s = buildAmountScale(150000, 'CLP');
    expect(amountPosition(s, 0)).toEqual({ p: 0, exceeds: false });
    expect(amountPosition(s, 75000)).toEqual({ p: 0.5, exceeds: false });
    expect(amountPosition(s, 150000)).toEqual({ p: 1, exceeds: false });
    expect(amountPosition(s, 200000)).toEqual({ p: 1, exceeds: true });
    expect(describeTarget(150000, 200000)).toMatchObject({ missing: 0, excess: 50000 });
    expect(describeTarget(150000, 100000)).toMatchObject({ missing: 50000, excess: 0 });
    // End keeps an amount above the target as it is
    expect(amountForKey(s, 200000, 'End')).toBe(200000);
    expect(amountForKey(s, 200000, 'ArrowRight')).toBe(200000);
  });

  it('the slider moves on round steps of whole units; the top is exact', () => {
    const s = buildAmountScale(123456, 'CLP');
    expect(s.step).toBe(2000);
    expect(amountAt(s, 1)).toBe(123456);
    expect(amountAt(s, 0.5) % s.step).toBe(0);
    expect(amountForKey(s, 1000, 'ArrowRight')).toBe(2000);
    expect(amountForKey(s, 1000, 'ArrowLeft')).toBe(0);
    expect(amountForKey(s, 2000, 'ArrowLeft')).toBe(0);
    expect(amountForKey(s, 0, 'ArrowLeft')).toBe(0);
    expect(buildAmountScale(1999, 'USD').step).toBe(100);
  });

  it('the exact field keeps an invalid text and the last valid amount', () => {
    let a = amountFromMinor(150000, 'CLP');
    expect(a.text).toBe('150000');
    a = typeAmount(a, '150.5', 'CLP');
    expect(a).toMatchObject({ text: '150.5', minor: 150000, error: 'decimals' });
    a = typeAmount(a, '90000', 'CLP');
    expect(a).toMatchObject({ minor: 90000, error: null });
  });

  it('display in the language of the interface', () => {
    expect(displayAmount(150000, 'CLP', 'es-CL')).toMatch(/150\.000/);
    expect(displayAmount(120050, 'USD', 'en-US')).toBe('$1,200.50');
  });

  it('partial quantities accept the decimals of the format', () => {
    expect(readQuantityText('2,5', 6)).toBe(2.5);
    expect(readQuantityText('0', 6)).toBe(0);
    expect(readQuantityText('-1', 6)).toBeNull();
    expect(readQuantityText('1.1234567', 6)).toBeNull();
  });
});

/* ───────────── REQ_DATES_BUSINESS_DAYS_EDITOR ───────────── */

const NOW = new Date(2026, 10, 10, 12, 0);
const YAML = `format: ${FORMAT_VERSION}
plan:
  title: Paperwork
  start: "2026-11-01"
  holidays: ["2026-11-16"]
lines:
  - id: TRA
    name: Paperwork
    steps:
      - { id: PAPERWORK, title: Hand in the papers }
      - { id: ANSWER, title: Receive the answer, requires: PAPERWORK, due: "PAPERWORK.done + 5 bd" }
      - { id: SIGNATURE, title: Sign, requires: ANSWER }
`;
function load(): CompiledPlan {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.plan) throw new Error(r.issues.map((i) => i.code).join(', '));
  return r.plan;
}
const plan = load();
const rec = (p: Partial<NodeRecord> = {}): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...p });

describe('REQ_DATES_BUSINESS_DAYS_EDITOR · «N business days after completing X»', () => {
  it('the rule round-trips through the document, also with N = 0', () => {
    const v = dateFromDoc('PAPERWORK.done + 5 bd');
    expect(isBusinessDayRule(v)).toBe(true);
    expect(dateToDoc(v)).toBe('PAPERWORK.done + 5 bd');
    const zero = makeBusinessDayRule('PAPERWORK', '0');
    expect(dateToDoc(zero)).toBe('PAPERWORK.done + 0 bd');
    expect(isBusinessDayRule(dateFromDoc('PAPERWORK.done + 0 bd'))).toBe(true);
    expect(isBusinessDayRule(dateFromDoc('PAPERWORK.done + 5 d'))).toBe(false);
    // The core reads it back as a date of the step (format check)
    const r = loadPlanText(YAML.replace('PAPERWORK.done + 5 bd', 'PAPERWORK.done + 0 bd'), { now: NOW });
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('N must be an integer ≥ 0', () => {
    expect(readBusinessDays('5')).toEqual({ ok: true, n: 5 });
    expect(readBusinessDays('0')).toEqual({ ok: true, n: 0 });
    expect(readBusinessDays('2.5')).toEqual({ ok: false, problem: 'not-integer' });
    expect(readBusinessDays('-1')).toEqual({ ok: false, problem: 'negative' });
    expect(readBusinessDays('')).toEqual({ ok: false, problem: 'not-integer' });
  });

  it('pending while the requirement is not done', () => {
    const p = previewBusinessDayRule(plan, evaluatePlan(plan, {}, NOW), 'ANSWER', makeBusinessDayRule('PAPERWORK', '5'));
    expect(p.status).toBe('pending');
    expect(p.result).toBeNull();
  });

  it('done on a Friday with the Monday a holiday: counted from the day after, skipping both', () => {
    // Friday 2026-11-13; Saturday, Sunday and Monday 16 (holiday) do not count
    const ev = evaluatePlan(plan, { PAPERWORK: rec({ checked: true, doneAt: new Date(2026, 10, 13, 18, 0).toISOString() }) }, NOW);
    const p = previewBusinessDayRule(plan, ev, 'ANSWER', makeBusinessDayRule('PAPERWORK', '1'));
    expect(p.status).toBe('computed');
    expect(p.result?.getDate()).toBe(17);
    expect(p.skipped).toEqual(['2026-11-14', '2026-11-15', '2026-11-16']);
    expect(p.holidays).toEqual(['2026-11-16']);
    // N = 0: the day of the completion
    expect(previewBusinessDayRule(plan, ev, 'ANSWER', makeBusinessDayRule('PAPERWORK', '0')).result?.getDate()).toBe(13);
    // The same as the engine computes for the step
    const five = previewBusinessDayRule(plan, ev, 'ANSWER', makeBusinessDayRule('PAPERWORK', '5'));
    expect(five.result?.getTime()).toBe(ev.nodes['ANSWER']?.timing.due?.date.getTime());
  });

  it('refuses itself, a later step (a circle), an unknown step and a bad N', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    expect(previewBusinessDayRule(plan, ev, 'ANSWER', makeBusinessDayRule('ANSWER', '1')).problem).toBe('self');
    expect(previewBusinessDayRule(plan, ev, 'ANSWER', makeBusinessDayRule('SIGNATURE', '1')).problem).toBe('cycle');
    expect(previewBusinessDayRule(plan, ev, 'ANSWER', makeBusinessDayRule('NOTHING', '1')).problem).toBe('step-unknown');
    expect(previewBusinessDayRule(plan, ev, 'ANSWER', makeBusinessDayRule('', '1')).problem).toBe('step-missing');
    expect(previewBusinessDayRule(plan, ev, 'ANSWER', makeBusinessDayRule('PAPERWORK', '1.5')).problem).toBe('not-integer');
    expect([...listDescendants(plan, 'PAPERWORK')].sort()).toEqual(['ANSWER', 'SIGNATURE']);
    // A new step (no key yet) can refer to any step
    expect(previewBusinessDayRule(plan, ev, null, makeBusinessDayRule('SIGNATURE', '1')).status).toBe('pending');
  });
});
