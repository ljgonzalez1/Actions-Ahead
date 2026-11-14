import { describe, expect, it } from 'vitest';
import {
  dateFromDoc, dateToDoc, durationFromDoc, durationToDoc, same, EMPTY_DATE, DATE_UNITS,
} from '../src/views/editor/model.ts';

describe('Date model round trips: all supported units and forms', () => {
  it.each(DATE_UNITS)('round-trips relative dates in %s', (unit) => {
    const text = `PREVIOUS + 2 ${unit}`;
    const parsed = dateFromDoc(text);
    expect(parsed).toMatchObject({ mode: 'relative', step: 'PREVIOUS', amount: '2', unit, sign: '+' });
    expect(dateToDoc(parsed)).toBe(text);
  });
  it.each(['2026-11-10', '2026-11-12', '2028-02-29'])('retains calendar date %s', (date) => {
    expect(dateToDoc(dateFromDoc(date))).toBe(date);
  });
  it.each(['2026-11-10 00:00', '2027-12-31 23:59'])('retains local datetime %s', (date) => {
    expect(dateToDoc(dateFromDoc(date))).toBe(date);
  });
  it('does not turn absent dates into a fake calendar day', () => {
    for (const value of [null, undefined, '']) {
      expect(dateFromDoc(value).mode).toBe('none');
      expect(dateToDoc(dateFromDoc(value))).toBeUndefined();
    }
  });
  it('does not invent a missing hour', () => {
    expect(dateToDoc({ ...EMPTY_DATE, mode: 'time', day: '2026-11-18' })).toBe('2026-11-18');
    expect(dateToDoc({ ...EMPTY_DATE, mode: 'time', time: '10:00' })).toBeUndefined();
  });
  it('preserves a relative dependency with negative offset and field', () => {
    const parsed = dateFromDoc('PREVIOUS.done - 3 bd');
    expect(parsed).toMatchObject({ mode: 'relative', step: 'PREVIOUS', field: 'done', sign: '-', amount: '3', unit: 'bd' });
    expect(dateToDoc(parsed)).toBe('PREVIOUS.done - 3 bd');
  });
  it('retains multiple textual expressions as separate document values', () => {
    const parsed = dateFromDoc(['WHEN_A', 'WHEN_B']);
    expect(parsed.mode).toBe('text');
    expect(dateToDoc(parsed)).toEqual(['WHEN_A', 'WHEN_B']);
    expect(dateToDoc({ ...parsed, text: ' A ; ; B ; ' })).toEqual(['A', 'B']);
  });
  it.each(DATE_UNITS)('round-trips duration %s', (unit) => {
    const parsed = durationFromDoc(`2 ${unit}`);
    expect(parsed).toMatchObject({ amount: '2', unit, raw: false });
    expect(durationToDoc(parsed)).toBe(`2 ${unit}`);
  });
  it('preserves raw duration expressions instead of pretending to parse them', () => {
    expect(durationFromDoc('AFTER_ABC').raw).toBe(true);
    expect(durationToDoc(durationFromDoc(' AFTER_ABC '))).toBe('AFTER_ABC');
    expect(durationToDoc({ amount: '-1', unit: 'd', raw: false, text: '' })).toBeUndefined();
  });
  it('compares values structurally and treats undefined and null identically', () => {
    expect(same({ x: [1, 2] }, { x: [1, 2] })).toBe(true);
    expect(same({ x: [1, 2] }, { x: [2, 1] })).toBe(false);
    expect(same(null, undefined)).toBe(true);
  });
});
