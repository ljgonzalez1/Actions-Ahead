import { QUANTITY_LIMITS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import {
  combineThresholds,
  evaluateQuantity,
  findQuantityCompletedAt,
  meetsQuantityThreshold,
  readContributions,
  readDecimal,
  readQuantityProgress,
  readQuantitySpec,
  removeContribution,
  sumContributions,
  upsertContribution,
  type Contribution,
  type QuantitySpec,
} from '../src/quantity/index.ts';

/** REQ_PARTIAL_MODEL: quantities that can be met partially */

const KM: QuantitySpec = { unit: 'km', required: 100 };
const c = (id: string, amount: number): Contribution => ({ id, amount, at: null });

describe('REQ_PARTIAL_MODEL · reading a quantity', () => {
  it('reads unit and required amount', () => {
    expect(readQuantitySpec({ unit: ' km ', required: 100 })).toEqual({ spec: { unit: 'km', required: 100 }, problems: [] });
    expect(readQuantitySpec({ unit: 'pages', required: '12.5' }).spec).toEqual({ unit: 'pages', required: 12.5 });
  });

  it('refuses a missing unit, a required amount of 0, negatives, exponents and too many decimals', () => {
    expect(readQuantitySpec({ required: 10 }).problems.map((p) => p.code)).toEqual(['quantity-unit-invalid']);
    expect(readQuantitySpec({ unit: 'km', required: 0 }).problems.map((p) => p.code)).toEqual(['quantity-required-invalid']);
    expect(readQuantitySpec({ unit: 'km', required: -5 }).problems.map((p) => p.code)).toEqual(['quantity-negative']);
    expect(readQuantitySpec({ unit: 'km', required: '1e3' }).problems.map((p) => p.code)).toEqual(['quantity-required-invalid']);
    expect(readQuantitySpec({ unit: 'km', required: '0.1234567' }).problems.map((p) => p.code)).toEqual(['quantity-decimals']);
    expect(readQuantitySpec({ unit: 'km', required: QUANTITY_LIMITS.max * 10 }).problems.map((p) => p.code)).toEqual(['quantity-out-of-range']);
    expect(readQuantitySpec('100 km').problems.map((p) => p.code)).toEqual(['quantity-invalid']);
    expect(readQuantitySpec({ unit: 'x'.repeat(QUANTITY_LIMITS.unit + 1), required: 1 }).problems.map((p) => p.code)).toEqual(['quantity-unit-invalid']);
  });

  it('decimals are read exactly as written (never through an exponent)', () => {
    expect(readDecimal('007.50')).toEqual({ ok: true, negative: false, int: '7', frac: '5' });
    expect(readDecimal(1e21)).toEqual({ ok: false, reason: 'exponent' });
    expect(readDecimal('1,000')).toEqual({ ok: false, reason: 'not-a-number' });
    expect(readDecimal(Number.NaN)).toEqual({ ok: false, reason: 'not-a-number' });
  });

  it('contributions have unique ids; duplicates and invalid entries are reported and left out', () => {
    const r = readContributions([
      { id: 'c1', amount: 25, at: '2026-11-02 10:00', note: 'First jog\u0007' },
      { id: 'c1', amount: 5 },
      { id: 'bad id', amount: 1 },
      { id: 'c2', amount: -1 },
      { id: 'c3', amount: 1, at: '2026-02-30' },
    ]);
    expect(r.contributions).toEqual([
      { id: 'c1', amount: 25, at: '2026-11-02 10:00', note: 'First jog' },
      { id: 'c3', amount: 1, at: null },
    ]);
    expect(r.problems.map((p) => p.code)).toEqual(['contribution-duplicate', 'contribution-id-invalid', 'quantity-negative', 'contribution-at-invalid']);
    expect(r.problems[0]?.path).toEqual([1, 'id']);
  });

  it('the progress is the contributions or the shorthand «achieved»; both disagreeing is reported', () => {
    expect(readQuantityProgress({ achieved: 40 })).toEqual({ contributions: [{ id: 'achieved', amount: 40, at: null }], problems: [] });
    expect(
      readQuantityProgress({
        contributions: [
          { id: 'a', amount: 30 },
          { id: 'b', amount: 10 },
        ],
        achieved: 40,
      }).problems,
    ).toEqual([]);
    expect(readQuantityProgress({ contributions: [{ id: 'a', amount: 30 }], achieved: 40 }).problems.map((p) => p.code)).toEqual(['quantity-progress-ambiguous']);
    expect(readQuantityProgress({ done: true })).toEqual({ contributions: [], problems: [] });
  });
});

describe('REQ_PARTIAL_MODEL · evaluation and thresholds', () => {
  it('sums exactly (0.1 + 0.2 = 0.3)', () => {
    expect(sumContributions([c('a', 0.1), c('b', 0.2)])).toBe(0.3);
    expect(evaluateQuantity({ unit: 'l', required: 0.3 }, [c('a', 0.1), c('b', 0.2)]).complete).toBe(true);
  });

  it('0, below, exactly at and above the total', () => {
    expect(evaluateQuantity(KM, [])).toMatchObject({ achieved: 0, missing: 100, percent: 0, complete: false });
    expect(evaluateQuantity(KM, [c('a', 99.999999)])).toMatchObject({ complete: false, missingText: '0.000001' });
    expect(evaluateQuantity(KM, [c('a', 60), c('b', 40)])).toMatchObject({ achieved: 100, missing: 0, percent: 100, complete: true });
    expect(evaluateQuantity(KM, [c('a', 130)])).toMatchObject({ achieved: 130, missing: 0, percent: 130, ratio: 1.3, complete: true });
  });

  it('the percentage is derived (2 decimals for display)', () => {
    expect(evaluateQuantity({ unit: 'pages', required: 3 }, [c('a', 1)]).percent).toBe(33.33);
  });

  it('a partial threshold is not the whole quantity: a lower explicit threshold is met first', () => {
    const ev = evaluateQuantity(KM, [c('a', 60)]);
    expect(ev.complete).toBe(false);
    expect(meetsQuantityThreshold(ev, { percent: 60 })).toBe(true);
    expect(meetsQuantityThreshold(ev, { amount: 60 })).toBe(true);
    expect(meetsQuantityThreshold(ev, { percent: 60.000001 })).toBe(false);
    expect(meetsQuantityThreshold(ev, { amount: 60.000001 })).toBe(false);
    expect(meetsQuantityThreshold(evaluateQuantity(KM, [c('a', 59.999999)]), { percent: 60 })).toBe(false);
    expect(meetsQuantityThreshold(ev, { percent: -1 })).toBe(false);
  });

  it('a correction replaces a contribution (never sums twice) and a revocation lowers the total', () => {
    let list = [c('a', 30), c('b', 30)];
    list = upsertContribution(list, c('b', 40));
    expect(sumContributions(list)).toBe(70);
    expect(meetsQuantityThreshold(evaluateQuantity(KM, list), { percent: 60 })).toBe(true);
    list = removeContribution(list, 'b');
    expect(sumContributions(list)).toBe(30);
    expect(meetsQuantityThreshold(evaluateQuantity(KM, list), { percent: 60 })).toBe(false);
    list = upsertContribution(list, c('z', 5));
    expect(list.map((x) => x.id)).toEqual(['a', 'z']);
  });

  it('a repeated id counts once', () => {
    expect(sumContributions([c('a', 10), c('a', 10)])).toBe(10);
    expect(evaluateQuantity(KM, [c('a', 50), c('a', 50)]).achieved).toBe(50);
  });

  it('AND / OR of thresholds', () => {
    const ev = evaluateQuantity(KM, [c('a', 50)]);
    const lower = meetsQuantityThreshold(ev, { percent: 40 });
    const higher = meetsQuantityThreshold(ev, { percent: 80 });
    expect(combineThresholds('all', [lower, higher])).toBe(false);
    expect(combineThresholds('any', [lower, higher])).toBe(true);
    expect(combineThresholds('all', [])).toBe(true);
    expect(combineThresholds('any', [])).toBe(false);
  });
});

describe('REQ_BLOCKING_EVAL · when a quantity was completed (replaying its contributions)', () => {
  const t = (s: string): number | null => (s === 'bad' ? null : Date.parse(s));
  const timed = (id: string, amount: number, at: string | null): Contribution => ({ id, amount, at });

  it('the moment of the contribution that reached the whole amount, in time order (exact decimals)', () => {
    const list = [timed('b', 70, '2026-11-10T10:00:00Z'), timed('a', 30, '2026-11-10T09:00:00Z'), timed('c', 5, '2026-11-10T11:00:00Z')];
    expect(findQuantityCompletedAt(KM, list, t)).toBe(Date.parse('2026-11-10T10:00:00Z'));
    const tenths: QuantitySpec = { unit: 'l', required: 0.3 };
    expect(findQuantityCompletedAt(tenths, [timed('a', 0.1, '2026-11-10T09:00:00Z'), timed('b', 0.2, '2026-11-10T09:30:00Z')], t)).toBe(Date.parse('2026-11-10T09:30:00Z'));
  });

  it('null while it is not complete; unknown (-Infinity) when a contribution has no time; a duplicated id counts once', () => {
    expect(findQuantityCompletedAt(KM, [timed('a', 99, '2026-11-10T09:00:00Z')], t)).toBeNull();
    expect(findQuantityCompletedAt(KM, [timed('a', 100, null)], t)).toBe(Number.NEGATIVE_INFINITY);
    expect(findQuantityCompletedAt(KM, [timed('a', 100, 'bad')], t)).toBe(Number.NEGATIVE_INFINITY);
    expect(findQuantityCompletedAt(KM, [timed('a', 60, '2026-11-10T09:00:00Z'), timed('a', 60, '2026-11-10T10:00:00Z')], t)).toBeNull();
    expect(findQuantityCompletedAt({ unit: 'km', required: 0 }, [], t)).toBeNull();
  });
});
