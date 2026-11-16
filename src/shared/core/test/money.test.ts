import { MONEY_LIMITS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { convertMoney, evaluateMoney, findMoneySatisfiedSince, formatMoney, getCurrencyMinorDigits, parseMoneyAmount, readMoneyEntries, readMoneySpec, releaseReservation, reserveFunds, type MoneyEntry, type MoneySpec } from '../src/quantity/index.ts';

/** REQ_MONEY_MODEL: money required, available, reserved and paid */

const RENT: MoneySpec = { currency: 'CLP', requiredMinor: 150_000, mode: 'payment' };
const entry = (id: string, kind: MoneyEntry['kind'], amountMinor: number): MoneyEntry => ({ id, kind, amountMinor, currency: 'CLP', original: null, at: null, note: null });

describe('REQ_MONEY_MODEL · amounts', () => {
  it('exact minor units per currency', () => {
    expect(getCurrencyMinorDigits('CLP')).toBe(0);
    expect(getCurrencyMinorDigits('USD')).toBe(2);
    expect(getCurrencyMinorDigits('KWD')).toBe(3);
    expect(getCurrencyMinorDigits('XYZ')).toBe(2);
    expect(parseMoneyAmount('150000', 'CLP')).toEqual({ ok: true, amountMinor: 150_000 });
    expect(parseMoneyAmount(150000, 'CLP')).toEqual({ ok: true, amountMinor: 150_000 });
    expect(parseMoneyAmount('1200.5', 'USD')).toEqual({ ok: true, amountMinor: 120_050 });
    expect(parseMoneyAmount('0.1', 'USD')).toEqual({ ok: true, amountMinor: 10 });
    expect(parseMoneyAmount('1.234', 'KWD')).toEqual({ ok: true, amountMinor: 1234 });
  });

  it('refuses more decimals than the currency has (never rounds in silence), exponents and negatives', () => {
    expect(parseMoneyAmount('150000.5', 'CLP')).toMatchObject({ ok: false, code: 'money-decimals', params: { decimals: 0 } });
    expect(parseMoneyAmount('10.001', 'USD')).toMatchObject({ ok: false, code: 'money-decimals' });
    expect(parseMoneyAmount('1e5', 'CLP')).toMatchObject({ ok: false, code: 'money-amount-invalid' });
    expect(parseMoneyAmount(1e21, 'CLP')).toMatchObject({ ok: false, code: 'money-amount-invalid' });
    expect(parseMoneyAmount('-100', 'CLP')).toMatchObject({ ok: false, code: 'money-negative' });
    expect(parseMoneyAmount('1.000', 'CLP')).toEqual({ ok: true, amountMinor: 1 });
    expect(parseMoneyAmount(String(MONEY_LIMITS.maxMinor + 1), 'CLP')).toMatchObject({ ok: false, code: 'money-out-of-range' });
  });

  it('formats canonically with every decimal of the currency', () => {
    expect(formatMoney(150_000, 'CLP')).toBe('150000');
    expect(formatMoney(120_050, 'USD')).toBe('1200.50');
    expect(formatMoney(5, 'USD')).toBe('0.05');
  });

  it('reads the spec of a step (payment by default)', () => {
    expect(readMoneySpec({ currency: 'CLP', amount: '150000' })).toEqual({ spec: RENT, problems: [] });
    expect(readMoneySpec({ currency: 'USD', amount: '99.90', mode: 'funds' }).spec).toEqual({ currency: 'USD', requiredMinor: 9990, mode: 'funds' });
    expect(readMoneySpec({ currency: 'pesos', amount: '1', mode: 'gratis' }).problems.map((p) => p.code)).toEqual(['money-currency-invalid', 'money-mode-invalid']);
    expect(readMoneySpec(null).problems.map((p) => p.code)).toEqual(['money-invalid']);
  });
});

describe('REQ_MONEY_MODEL · ledger and evaluation', () => {
  it('payment mode needs a CONFIRMED payment: having the money is not paying it', () => {
    const has = evaluateMoney(RENT, [entry('m1', 'available', 200_000)]);
    expect(has).toMatchObject({ fundsReady: true, paidInFull: false, satisfied: false, missingToPayMinor: 150_000 });
    const partly = evaluateMoney(RENT, [entry('m1', 'available', 200_000), entry('p1', 'paid', 100_000)]);
    expect(partly).toMatchObject({ satisfied: false, missingToPayMinor: 50_000, percentPaid: 66.67 });
    const paid = evaluateMoney(RENT, [entry('p1', 'paid', 100_000), entry('p2', 'paid', 50_000)]);
    expect(paid).toMatchObject({ satisfied: true, paidInFull: true, missingToPayMinor: 0, percentPaid: 100 });
  });

  it('funds mode needs free money (available − reserved)', () => {
    const spec: MoneySpec = { ...RENT, mode: 'funds' };
    expect(evaluateMoney(spec, [entry('a', 'available', 150_000)])).toMatchObject({ satisfied: true, freeMinor: 150_000 });
    expect(evaluateMoney(spec, [entry('a', 'available', 150_000), entry('r', 'reserved', 1)])).toMatchObject({ satisfied: false, freeMinor: 149_999, missingFundsMinor: 1 });
    expect(evaluateMoney(spec, [entry('a', 'available', 100), entry('r', 'reserved', 300)])).toMatchObject({ freeMinor: 0, overReserved: true, overReservedMinor: 200 });
  });

  it('expected money (a loan or scholarship asked for) is never counted as available', () => {
    const spec: MoneySpec = { ...RENT, mode: 'funds' };
    const ev = evaluateMoney(spec, [entry('beca', 'expected', 500_000), entry('a', 'available', 10_000)]);
    expect(ev).toMatchObject({ expectedMinor: 500_000, availableMinor: 10_000, freeMinor: 10_000, satisfied: false });
  });

  it('reads the ledger: unique ids, kinds, and no implicit currency mixing', () => {
    const r = readMoneyEntries(
      [
        { id: 'm1', kind: 'available', amount: '120000' },
        { id: 'm1', kind: 'paid', amount: '1' },
        { id: 'm2', kind: 'gift', amount: '1' },
        { id: 'm3', kind: 'available', amount: '100', currency: 'USD' },
        { id: 'm4', kind: 'available', amount: '100', currency: 'USD', rate: '950.25', rate_date: '2026-11-01' },
        { id: 'm5', kind: 'paid', amount: '10.5' },
      ],
      'CLP',
    );
    expect(r.problems.map((p) => p.code)).toEqual(['money-entry-duplicate', 'money-entry-kind-invalid', 'money-currency-mismatch', 'money-decimals']);
    expect(r.entries.map((e) => [e.id, e.amountMinor])).toEqual([
      ['m1', 120_000],
      ['m4', 95_025],
    ]);
    expect(r.entries[1]?.original).toEqual({ amountMinor: 10_000, currency: 'USD', rate: '950.25', rateDate: '2026-11-01' });
  });

  it('an entry in another currency is refused by the evaluation too (never mixed)', () => {
    const ev = evaluateMoney(RENT, [{ ...entry('u', 'paid', 150_000), currency: 'USD' }]);
    expect(ev.satisfied).toBe(false);
    expect(ev.problems.map((p) => p.code)).toEqual(['money-currency-mismatch']);
  });
});

describe('REQ_MONEY_MODEL · conversion (half to even, dated rate)', () => {
  it('converts with an explicit rate and date', () => {
    expect(convertMoney(10_000, 'USD', 'CLP', '950.25', '2026-11-01')).toEqual({ ok: true, amountMinor: 95_025, from: 'USD', to: 'CLP', rate: '950.25', rateDate: '2026-11-01', rounding: 'half-even' });
    expect(convertMoney(100_000, 'CLP', 'USD', '0.00105', '2026-11-01')).toMatchObject({ ok: true, amountMinor: 10_500 });
  });

  it('rounds half to even at the minor unit of the target', () => {
    // 1 USD × 0.5 = 0.5 CLP → 0 ; 3 USD → 1.5 → 2 ; 5 USD → 2.5 → 2 ; 7 USD → 3.5 → 4
    expect(convertMoney(100, 'USD', 'CLP', '0.5', '2026-11-01')).toMatchObject({ amountMinor: 0 });
    expect(convertMoney(300, 'USD', 'CLP', '0.5', '2026-11-01')).toMatchObject({ amountMinor: 2 });
    expect(convertMoney(500, 'USD', 'CLP', '0.5', '2026-11-01')).toMatchObject({ amountMinor: 2 });
    expect(convertMoney(700, 'USD', 'CLP', '0.5', '2026-11-01')).toMatchObject({ amountMinor: 4 });
    // Not half: ordinary rounding
    expect(convertMoney(1, 'USD', 'CLP', '9.51', '2026-11-01')).toMatchObject({ amountMinor: 0 });
    expect(convertMoney(1, 'USD', 'CLP', '60', '2026-11-01')).toMatchObject({ amountMinor: 1 });
  });

  it('refuses a missing or invalid rate or date', () => {
    expect(convertMoney(100, 'USD', 'CLP', '0', '2026-11-01')).toMatchObject({ ok: false, code: 'money-rate-invalid' });
    expect(convertMoney(100, 'USD', 'CLP', '-2', '2026-11-01')).toMatchObject({ ok: false, code: 'money-rate-invalid' });
    expect(convertMoney(100, 'USD', 'CLP', '950', '2026-02-30')).toMatchObject({ ok: false, code: 'money-rate-date-invalid' });
    expect(convertMoney(100, 'usd', 'CLP', '950', '2026-11-01')).toMatchObject({ ok: false, code: 'money-currency-invalid' });
  });
});

describe('REQ_MONEY_MODEL · reservations of a shared balance', () => {
  it('reserves, is idempotent for the same request, corrects and releases', () => {
    const pool = { availableMinor: 200_000 };
    const r1 = reserveFunds(pool, [], { id: 'arriendo', amountMinor: 150_000 });
    expect(r1).toMatchObject({ ok: true, freeAfterMinor: 50_000 });
    if (!r1.ok) return;
    const again = reserveFunds(pool, r1.reservations, { id: 'arriendo', amountMinor: 150_000 });
    expect(again).toMatchObject({ ok: true, freeAfterMinor: 50_000 });
    if (!again.ok) return;
    expect(again.reservations).toHaveLength(1);
    const corrected = reserveFunds(pool, again.reservations, { id: 'arriendo', amountMinor: 120_000 });
    expect(corrected).toMatchObject({ ok: true, freeAfterMinor: 80_000 });
    if (!corrected.ok) return;
    expect(corrected.reservations).toEqual([{ id: 'arriendo', amountMinor: 120_000 }]);
    expect(releaseReservation(corrected.reservations, 'arriendo')).toEqual([]);
  });

  it('two reservations competing for the same balance: the second one does not fit', () => {
    const pool = { availableMinor: 200_000 };
    const first = reserveFunds(pool, [], { id: 'arriendo', amountMinor: 150_000 });
    if (!first.ok) throw new Error('first reservation');
    expect(reserveFunds(pool, first.reservations, { id: 'viaje', amountMinor: 100_000 })).toEqual({ ok: false, code: 'money-insufficient', freeMinor: 50_000 });
    expect(reserveFunds(pool, first.reservations, { id: 'viaje', amountMinor: 50_000 })).toMatchObject({ ok: true, freeAfterMinor: 0 });
    expect(reserveFunds(pool, [], { id: 'x', amountMinor: -1 })).toMatchObject({ ok: false, code: 'money-amount-invalid' });
  });
});

describe('REQ_BLOCKING_EVAL · since when the money is satisfied (replaying the ledger)', () => {
  const t = (s: string): number | null => (s === 'bad' ? null : Date.parse(s));
  const at = (e: MoneyEntry, when: string | null): MoneyEntry => ({ ...e, at: when });
  const FUNDS: MoneySpec = { currency: 'CLP', requiredMinor: 100, mode: 'funds' };

  it('a payment: the moment of the entry that paid it in full; null while it is not paid', () => {
    expect(findMoneySatisfiedSince(RENT, [at(entry('a', 'paid', 100_000), '2026-11-10T09:00:00Z'), at(entry('b', 'paid', 50_000), '2026-11-10T10:00:00Z')], t)).toBe(Date.parse('2026-11-10T10:00:00Z'));
    expect(findMoneySatisfiedSince(RENT, [at(entry('a', 'paid', 100_000), '2026-11-10T09:00:00Z')], t)).toBeNull();
    // In time order, whatever the order of the ledger
    expect(findMoneySatisfiedSince(RENT, [at(entry('b', 'paid', 50_000), '2026-11-10T10:00:00Z'), at(entry('a', 'paid', 100_000), '2026-11-10T09:00:00Z')], t)).toBe(Date.parse('2026-11-10T10:00:00Z'));
  });

  it('funds: a reservation that lowered the free balance moves the moment to the latest crossing', () => {
    const ledger = [at(entry('a', 'available', 100), '2026-11-10T08:00:00Z'), at(entry('r', 'reserved', 50), '2026-11-10T09:00:00Z'), at(entry('b', 'available', 60), '2026-11-10T10:00:00Z')];
    expect(findMoneySatisfiedSince(FUNDS, ledger, t)).toBe(Date.parse('2026-11-10T10:00:00Z'));
  });

  it('unknown when an entry that counts has no time; entries of another currency or duplicated do not count', () => {
    expect(findMoneySatisfiedSince(RENT, [at(entry('a', 'paid', 150_000), null)], t)).toBe(Number.NEGATIVE_INFINITY);
    expect(findMoneySatisfiedSince(RENT, [at(entry('a', 'paid', 150_000), 'bad')], t)).toBe(Number.NEGATIVE_INFINITY);
    const other = { ...at(entry('x', 'paid', 1), null), currency: 'USD' };
    const dup = at(entry('a', 'paid', 7), null);
    expect(findMoneySatisfiedSince(RENT, [at(entry('a', 'paid', 150_000), '2026-11-10T09:00:00Z'), other, dup], t)).toBe(Date.parse('2026-11-10T09:00:00Z'));
    // Nothing required: satisfied since always
    expect(findMoneySatisfiedSince({ ...FUNDS, requiredMinor: 0 }, [], t)).toBe(Number.NEGATIVE_INFINITY);
  });
});
