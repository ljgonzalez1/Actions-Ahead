import { describe, expect, it } from 'vitest';
import {
  assertFunds, assertMetricsRecord, convertedUnits, decimalUnits, fundBalances, metricSummary,
  partialSummary, quotaSummary, releaseMoney, updateMoney, updatePartial, updateQuota,
  unitsText, validateFund, validateMoneySpec, validatePartialSpec, validateQuotaSpec,
  type QuotaSpec, type PartialSpec, type MoneySpec, type FundSpec,
} from '../src/metrics.ts';

// Test helpers use explicit instants to avoid dependence on the machine timezone.
const at = (value: string) => new Date(value);
const quota: QuotaSpec = {
  required: 2, time_zone: 'America/Santiago',
  periods: [{ id: 'week_1', start: '2026-09-01T00:00:00-04:00', end: '2026-09-08T00:00:00-03:00' }],
  opportunities: [1, 2, 3].map((n) => ({ id: `try_${n}`, label: `Try ${n}`, period: 'week_1' })),
};
const partial: PartialSpec = { required: '10.50', decimals: 2, unit: 'km', thresholds: ['5.25', '8'] };
const fund: FundSpec = { id: 'house', currency: 'CLP', available: '1000', decimals: 0 };
const money: MoneySpec = { fund: 'house', currency: 'CLP', required: '600', min: '0', max: '2000', step: '1' };

describe('exact decimal quantities', () => {
  it('uses bigint, preserving large amounts and fractional exactness', () => {
    expect(decimalUnits('9007199254740993.25', 2)).toBe(900719925474099325n);
    expect(unitsText(decimalUnits('100.20', 2) + decimalUnits('0.05', 2), 2)).toBe('100.25');
    expect(unitsText(-12345n, 3)).toBe('-12.345');
  });
  it.each(['-1', '1e4', '1,5', '0.001', 'NaN', '01', ''])('rejects invalid exact decimals: %s', (value) => {
    expect(() => decimalUnits(value, 2)).toThrow();
  });
  it('explicit FX rate uses half-up rounding without floats', () => {
    expect(convertedUnits('1', 0, '1.005', 2)).toBe(101n);
    expect(convertedUnits('2', 0, '1.005', 2)).toBe(201n);
    validateFund({ id: 'foreign', currency: 'USD', available: '50.50', decimals: 2, fx: { from: 'CLP', rate: '0.001100', date: '2026-11-10', rounding: 'half-up' } });
  });
});

describe('n-out-of-m opportunities and half-open periods', () => {
  it('permits the implicit all-time period in a non-UTC IANA zone', () => {
    const implicit: QuotaSpec = { ...quota, periods: [], opportunities: quota.opportunities.map(({ period: _period, ...item }) => item) };
    expect(() => validateQuotaSpec(implicit)).not.toThrow();
    const state = updateQuota(implicit, undefined, { id: 'default_1', period: 'default', opportunity: 'try_1', outcome: 'success' }, at('2026-11-10T12:00:00Z'));
    expect(quotaSummary(implicit, state, at('2026-11-10T12:00:00Z'))[0]).toMatchObject({ period: 'default', successes: 1 });
    // Explicit bounds remain strict even when the offset resembles the sentinel value.
    expect(() => validateQuotaSpec({ ...implicit, periods: [{ id: 'default', start: '2026-11-01T00:00:00Z', end: '2026-12-01T00:00:00Z' }] })).toThrow(/offset/i);
  });
  it.each(['America/Santiago', 'Europe/Paris', 'America/New_York', 'Asia/Tokyo', 'UTC'])(
    'accepts implicit open-ended quota periods in %s without accepting mismatched explicit offsets', (zone) => {
      const implicit: QuotaSpec = {
        ...quota, time_zone: zone, periods: [],
        opportunities: quota.opportunities.map(({ period: _period, ...item }) => item),
      };
      expect(() => validateQuotaSpec(implicit)).not.toThrow();
      const state = updateQuota(implicit, undefined,
        { id: 'test', period: 'default', opportunity: 'try_1', outcome: 'success' },
        at('2026-11-10T12:00:00Z'));
      expect(quotaSummary(implicit, state, at('2026-11-10T12:00:00Z'))[0]?.successes).toBe(1);
    },
  );
  it('rejects n>m, duplicate opportunities and bad timezone', () => {
    validateQuotaSpec(quota);
    expect(() => validateQuotaSpec({ ...quota, required: 4 })).toThrow();
    expect(() => validateQuotaSpec({ ...quota, opportunities: [quota.opportunities[0]!, quota.opportunities[0]!] })).toThrow();
    expect(() => validateQuotaSpec({ ...quota, time_zone: 'Mars/Phobos' })).toThrow();
    expect(() => validateQuotaSpec({ ...quota, periods: [{ ...quota.periods[0]!, end: '2026-09-08T00:00:00-04:00' }] })).toThrow(/offset/i);
  });
  it('counts a success only once, logs corrections, and detects impossibility', () => {
    const now = at('2026-09-02T12:00:00Z');
    let state = updateQuota(quota, undefined, { id: 'event_1', period: 'week_1', opportunity: 'try_1', outcome: 'success' }, now);
    state = updateQuota(quota, state, { id: 'event_1', period: 'week_1', opportunity: 'try_1', outcome: 'success' }, now);
    expect(state.events).toHaveLength(1);
    expect(quotaSummary(quota, state, now)[0]).toMatchObject({ successes: 1, failures: 0, pending: 2, missing: 1 });
    expect(() => updateQuota(quota, state, { id: 'event_2', period: 'week_1', opportunity: 'try_1', outcome: 'failure' }, now)).toThrow(/reason/i);
    state = updateQuota(quota, state, { id: 'event_2', period: 'week_1', opportunity: 'try_1', outcome: 'failure', reason: 'Corrected match sheet' }, now);
    state = updateQuota(quota, state, { id: 'event_3', period: 'week_1', opportunity: 'try_2', outcome: 'failure' }, now);
    expect(quotaSummary(quota, state, now)[0]).toMatchObject({ successes: 0, failures: 2, pending: 1, impossible: true });
    state = updateQuota(quota, state, { id: 'event_4', period: 'week_1', opportunity: 'try_1', outcome: 'success', reason: 'Verified replay' }, now);
    state = updateQuota(quota, state, { id: 'event_5', period: 'week_1', opportunity: 'try_3', outcome: 'success' }, now);
    expect(quotaSummary(quota, state, now)[0]).toMatchObject({ successes: 2, reached: true, missing: 0 });
    assertMetricsRecord({ quota }, { quota: state }, []);
  });
  it('closes an expired interval and retains corrected historical revisions', () => {
    const end = at('2026-09-08T03:00:00Z');
    expect(() => updateQuota(quota, undefined, { id: 'close_early', period: 'week_1', close: true }, at('2026-09-08T02:59:59Z'))).toThrow();
    let r = updateQuota(quota, undefined, { id: 'close_1', period: 'week_1', close: true }, end);
    expect(r.closures).toHaveLength(1);
    expect(r.closures[0]).toMatchObject({ revision: 1, impossible: true });
    expect(() => updateQuota(quota, r, { id: 'after', period: 'week_1', opportunity: 'try_1', outcome: 'success' }, end)).toThrow(/reason/i);
    r = updateQuota(quota, r, { id: 'after', period: 'week_1', opportunity: 'try_1', outcome: 'success', reason: 'Found official result' }, end);
    expect(r.closures).toHaveLength(2);
    expect(r.closures[1]).toMatchObject({ revision: 2, successes: 1 });
    assertMetricsRecord({ quota }, { quota: r }, []);
  });
  it('preserves instants across the Chile daylight-saving transition', () => {
    const spec: QuotaSpec = { ...quota, required: 1, periods: [{ id: 'dst', start: '2026-09-05T00:00:00-04:00', end: '2026-09-07T00:00:00-03:00' }], opportunities: [{ id: 'attempt', label: 'Attempt', period: 'dst' }] };
    validateQuotaSpec(spec);
    expect(quotaSummary(spec, undefined, at('2026-09-06T02:59:59Z'))[0]?.impossible).toBe(false);
    expect(quotaSummary(spec, undefined, at('2026-09-07T03:00:00Z'))[0]?.impossible).toBe(true);
  });
});

describe('partial quantities and reversibility', () => {
  it('evaluates thresholds separately from total completion', () => {
    validatePartialSpec(partial);
    let record = updatePartial(partial, undefined, { id: 'event_1', contribution: 'walk_1', amount: '5.25' }, at('2026-09-01T00:00:00Z'));
    expect(partialSummary(partial, record)).toMatchObject({ acquired: '5.25', missing: '5.25', reached: false, percent: 50, thresholds: { '5.25': true, '8': false } });
    record = updatePartial(partial, record, { id: 'event_2', contribution: 'walk_2', amount: '6.25' }, at('2026-09-02T00:00:00Z'));
    expect(partialSummary(partial, record)).toMatchObject({ acquired: '11.5', missing: '0', reached: true, percent: 100 });
    expect(() => updatePartial(partial, record, { id: 'event_3', contribution: 'walk_1', amount: null }, at('2026-09-02T00:00:00Z'))).toThrow(/reason/i);
    record = updatePartial(partial, record, { id: 'event_3', contribution: 'walk_1', amount: null, reason: 'Cancelled route' }, at('2026-09-02T00:00:00Z'));
    expect(partialSummary(partial, record)).toMatchObject({ acquired: '6.25', missing: '4.25', reached: false });
    assertMetricsRecord({ partial }, { partial: record }, []);
  });
  it('rejects tampered contributions and replayed event IDs', () => {
    const r = updatePartial(partial, undefined, { id: 'add_one', contribution: 'walk', amount: '1.25' }, at('2026-09-01T00:00:00Z'));
    expect(() => assertMetricsRecord({ partial }, { partial: { ...r, contributions: [{ ...r.contributions[0]!, amount: '999' }] } }, [])).toThrow();
    expect(updatePartial(partial, r, { id: 'add_one', contribution: 'walk', amount: '2.00' }, at('2026-09-01T00:00:00Z'))).toEqual(r);
  });
});

describe('fund reservations, confirmed payments and corrections', () => {
  it('enforces shared availability across steps and never treats reservation as payment', () => {
    validateMoneySpec(money, [fund]);
    expect(() => updateMoney({ ...money, currency: 'USD' }, fund, undefined, { id: 'wrong_currency', action: 'reserve', amount: '10' }, at('2026-09-02T12:00:00Z'))).toThrow(/currency/i);
    const t = at('2026-09-02T12:00:00Z');
    const a = updateMoney(money, fund, undefined, { id: 'reserve_a', action: 'reserve', amount: '700' }, t);
    const b = updateMoney(money, fund, undefined, { id: 'reserve_b', action: 'reserve', amount: '300' }, t);
    const nodes = { a: { money }, b: { money } }, state = { a: { metrics: { money: a } }, b: { metrics: { money: b } } };
    expect(fundBalances([fund], nodes, state)).toEqual({ house: '0' });
    assertFunds([fund], nodes, state);
    expect(() => assertFunds([fund], nodes, { a: state.a, b: { metrics: { money: { ...b, reserved: '301' } } } })).toThrow();
    const summary = metricSummary({ quota: null, partial: null, money }, state.a, [fund], { house: '0' }, t);
    expect(summary?.money).toMatchObject({ reserved: '700', paid: '0', reached: false, missing: '600' });
    expect(summary?.completed).toBe(false);
    assertMetricsRecord({ money }, { money: a }, [fund]);
  });
  it('moves reserved to paid only after explicit payment, permits refunds with reason', () => {
    const t = at('2026-09-02T12:00:00Z');
    const a = updateMoney(money, fund, undefined, { id: 'reserve_1', action: 'reserve', amount: '700' }, t);
    expect(() => updateMoney(money, fund, a, { id: 'pay_too_big', action: 'pay', amount: '800' }, t)).toThrow();
    const b = updateMoney(money, fund, a, { id: 'pay_1', action: 'pay', amount: '600' }, t);
    expect(b).toMatchObject({ reserved: '100', paid: '600' });
    expect(metricSummary({ quota: null, partial: null, money }, { metrics: { money: b } }, [fund], { house: '300' }, t)?.completed).toBe(true);
    expect(() => updateMoney(money, fund, b, { id: 'refund_1', action: 'refund', amount: '100' }, t)).toThrow();
    const c = updateMoney(money, fund, b, { id: 'refund_1', action: 'refund', amount: '100', reason: 'Transaction reversed' }, t);
    expect(c).toMatchObject({ reserved: '100', paid: '500' });
    expect(metricSummary({ quota: null, partial: null, money }, { metrics: { money: c } }, [fund], { house: '400' }, t)?.completed).toBe(false);
    const d = releaseMoney(fund, c, { id: 'release_1', amount: '100', reason: 'Budget reassigned' }, t);
    expect(d).toMatchObject({ reserved: '0', paid: '500' });
    assertMetricsRecord({ money }, { money: d }, [fund]);
  });
  it('detects forged payment totals and incompatible currencies', () => {
    expect(() => validateMoneySpec({ ...money, currency: 'USD' }, [fund])).toThrow();
    const r = updateMoney(money, fund, undefined, { id: 'reserve', action: 'reserve', amount: '20' }, at('2026-09-02T12:00:00Z'));
    expect(() => assertMetricsRecord({ money }, { money: { ...r, paid: '20' } }, [fund])).toThrow(/journal/i);
  });
});
