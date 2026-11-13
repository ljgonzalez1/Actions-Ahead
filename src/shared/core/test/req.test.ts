import { describe, expect, it } from 'vitest';
import { formatReq, parseReqLenient, parseReqString } from '../src/expr/req.ts';

describe('requirement syntax (REQ_PARTIAL_MODEL, REQ_MONEY_MODEL)', () => {
  it('reads partial thresholds in units and percent, and the available measure of money', () => {
    expect(parseReqString('SAVINGS>=60%')).toEqual({ op: 'atom', atom: { id: 'SAVINGS', option: null, label: null, strong: false, min: { amount: 60, percent: true } } });
    expect(parseReqString('RUNNING >= 40.5')).toEqual({ op: 'atom', atom: { id: 'RUNNING', option: null, label: null, strong: false, min: { amount: 40.5, percent: false } } });
    expect(parseReqString('PAYMENT.available')).toEqual({ op: 'atom', atom: { id: 'PAYMENT', option: null, label: null, strong: false, measure: 'available' } });
    const e = parseReqString('A and (SAVINGS>=50% or PAYMENT.available)');
    expect(formatReq(e)).toBe('A and (SAVINGS>=50% or PAYMENT.available)');
  });

  it('round-trips through the canonical text and rejects a threshold without a number', () => {
    for (const t of ['X>=10', 'X>=10%', 'X.available and Z', 'DEC=«Yes» or Z>=1.5']) expect(formatReq(parseReqString(t))).toBe(t);
    expect(() => parseReqString('X>=')).toThrow();
    expect(parseReqLenient('X>=abc')).toMatchObject({ fixed: 'X and abc', error: { code: 'invalid-threshold' } });
    // a key that only starts with «available» is still a key joined in lenient mode
    expect(parseReqLenient('A.availableX').expr).not.toBeNull();
  });
});
