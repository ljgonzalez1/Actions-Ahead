import { describe, expect, it } from 'vitest';
import { all, any, atom } from '@plan/core';
import {
  dateFromDoc, dateToDoc, durationFromDoc, durationToDoc,
  reqFromExpr, reqToDoc, same, EMPTY_DATE, EMPTY_REQ,
} from '../src/views/editor/model.ts';

/** Round-trip the persisted editor model across simple, relative and expressive inputs. */
describe('editable dates and durations', () => {
  it('keeps empty, date-only, dated-time and relative expressions distinct', () => {
    expect(dateToDoc(dateFromDoc(undefined))).toBeUndefined();
    expect(dateFromDoc('2026-11-11')).toMatchObject({ mode: 'day', day: '2026-11-11' });
    expect(dateToDoc(dateFromDoc('2026-11-11'))).toBe('2026-11-11');
    expect(dateToDoc(dateFromDoc('2026-11-11 12:30'))).toBe('2026-11-11 12:30');
    expect(dateFromDoc('STEP_A.done + 3 bd')).toMatchObject({ mode: 'relative', step: 'STEP_A', field: 'done', amount: '3', unit: 'bd' });
    expect(dateToDoc(dateFromDoc('STEP_A.done + 3 bd'))).toBe('STEP_A.done + 3 bd');
    expect(dateToDoc(dateFromDoc('STEP_A - 1 h'))).toBe('STEP_A - 1 h');
    expect(dateToDoc(dateFromDoc('STEP_A'))).toBe('STEP_A');
    expect(dateToDoc(dateFromDoc(['a', 'b']))).toEqual(['a', 'b']);
  });

  it('does not silently invent incomplete date expressions', () => {
    expect(dateToDoc({ ...EMPTY_DATE, mode: 'day' })).toBeUndefined();
    expect(dateToDoc({ ...EMPTY_DATE, mode: 'time', day: '2026-11-11' })).toBe('2026-11-11');
    expect(dateToDoc({ ...EMPTY_DATE, mode: 'relative', amount: '2' })).toBeUndefined();
    expect(dateToDoc({ ...EMPTY_DATE, mode: 'text', text: ' A ; ; B ' })).toEqual(['A', 'B']);
    expect(dateToDoc({ ...EMPTY_DATE, mode: 'text', text: 'one' })).toBe('one');
    expect(dateToDoc(dateFromDoc('custom expression'))).toBe('custom expression');
  });

  it('keeps numeric and arbitrary duration representations, rejecting invalid increments', () => {
    expect(durationToDoc(durationFromDoc(undefined))).toBeUndefined();
    expect(durationToDoc(durationFromDoc(3))).toBe('3 d');
    expect(durationToDoc(durationFromDoc('1.5 h'))).toBe('1.5 h');
    expect(durationToDoc(durationFromDoc('custom'))).toBe('custom');
    expect(durationToDoc({ amount: '-1', unit: 'h', text: '', raw: false })).toBeUndefined();
    expect(durationToDoc({ amount: '', unit: 'h', text: ' ', raw: true })).toBeUndefined();
  });
});

describe('requirements', () => {
  it('keeps unrelated JSON values distinct without reference identity dependence', () => {
    expect(same({ value: 3 }, { value: 3 })).toBe(true);
    expect(same(undefined, null)).toBe(true);
    expect(same({ value: 2 }, { value: 3 })).toBe(false);
    expect(reqToDoc({ ...EMPTY_REQ, items: [] })).toBeUndefined();
    expect(reqFromExpr(null)).toMatchObject({ mode: 'all', items: [] });
  });

  it('round-trips atomic and boolean dependency expressions', () => {
    // A pure atom and a compound expression must not lose their identifiers.
    for (const req of [atom('A'), all([atom('A'), atom('B')]), any([atom('A'), atom('C')])]) {
      const display = reqFromExpr(req);
      expect(display.mode).not.toBe('none');
      expect(reqToDoc(display)).toBeDefined();
    }
  });
});
