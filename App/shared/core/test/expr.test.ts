import { describe, expect, it } from 'vitest';
import {
  addBusinessDays,
  createDateResolver,
  ExprError,
  formatReq,
  liftNegations,
  makeCalendar,
  parseDateString,
  parseDuration,
  parseReqString,
  toISODate,
  type ReqExpr,
} from '../src/index.ts';

const fmt = (e: ReqExpr | null) => formatReq(e);
const codeOf = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof ExprError ? e.code : String(e);
  }
};

describe('requirements', () => {
  it('precedence: «and» before «or»', () => {
    expect(fmt(parseReqString('A or B and C'))).toBe('A or B and C');
    expect(parseReqString('A or B and C')?.op).toBe('any');
    expect(fmt(parseReqString('(A or B) and C'))).toBe('(A or B) and C');
  });
  it('synonyms and commas (Spanish words are accepted too)', () => {
    expect(fmt(parseReqString('A, B & C and D'))).toBe('A and B and C and D');
    expect(fmt(parseReqString('A | B or C || D'))).toBe('A or B or C or D');
    expect(fmt(parseReqString('A y B o C'))).toBe('A and B or C');
  });
  it('decision options, with spaces and quotes', () => {
    expect(parseReqString('N3="U. Chile"')).toEqual({ op: 'atom', atom: { id: 'N3', option: 'U. Chile', label: null, strong: false } });
    expect(fmt(parseReqString('S10 or S9="No"'))).toBe('S10 or S9=«No»');
    expect(parseReqString('S11=«Yes or no» and X')?.op).toBe('all');
  });
  it('preserves nested conjunctions, alternatives and negations through parsing and rendering', () => {
    const original = parseReqString('(A or B) and C and not (D or E)');
    expect(parseReqString(fmt(original))).toEqual(original);
    const lifted = liftNegations(original);
    expect(fmt(lifted.req)).toBe('(A or B) and C');
    expect(fmt(lifted.block)).toBe('D or E');
    expect(lifted.dropped).toBe(0);
    expect(liftNegations(parseReqString('C and (A or not B)')).dropped).toBe(1);
  });
  it('none', () => {
    expect(parseReqString('none')).toBeNull();
    expect(parseReqString('  ')).toBeNull();
  });
  it('errors carry a code and a position', () => {
    expect(codeOf(() => parseReqString('A and'))).toBe('unexpected-end');
    expect(codeOf(() => parseReqString('(A or B'))).toBe('unclosed-paren');
    expect(codeOf(() => parseReqString('A B'))).toBe('trailing-text');
    try {
      parseReqString('A and $');
    } catch (e) {
      expect((e as ExprError).offset).toBe(6);
    }
  });
});

describe('dates', () => {
  const cal = makeCalendar([1, 2, 3, 4, 5], ['2026-12-08', '2026-12-25']);
  it('absolute formats', () => {
    expect(parseDateString('2026-11-04 11:30').type).toBe('calc');
    expect(parseDateString('04/11/2026 11:30')).toMatchObject({ base: { type: 'abs', iso: '2026-11-04T11:30', dateOnly: false } });
    expect(codeOf(() => parseDateString('2026-02-30'))).toBe('invalid-date');
    expect(codeOf(() => parseDateString('2026-11-04 25:00'))).toBe('invalid-time');
    expect(codeOf(() => parseDateString('2026-11-04T10:00Z'))).toBe('timezone');
  });
  it('relative dates and units', () => {
    expect(parseDateString('C2 + 8 bd')).toMatchObject({ base: { type: 'ref', id: 'C2', field: 'date' }, offsets: [{ n: 8, unit: 'bd' }] });
    expect(parseDateString('B2.value - 10d')).toMatchObject({ base: { field: 'value' }, offsets: [{ n: -10, unit: 'd' }] });
    expect(parseDateString('S6.done + 4 weeks')).toMatchObject({ base: { field: 'done' }, offsets: [{ n: 4, unit: 'w' }] });
    expect(parseDateString('C2.not_before - 1h')).toMatchObject({ base: { field: 'notBefore' }, offsets: [{ n: -1, unit: 'h' }] });
    expect(parseDateString('today + 1 mo').type).toBe('calc');
    expect(codeOf(() => parseDateString('C2 + 3 moons'))).toBe('unknown-unit');
    expect(codeOf(() => parseDateString('C2 3d'))).toBe('expected-sign');
    expect(codeOf(() => parseDateString('tomorrow'))).toBe('relative-word');
  });
  it('business days skip weekends and holidays', () => {
    const d = addBusinessDays(new Date(2026, 10, 4), 8, cal); // Wed 04/11 + 8
    expect(toISODate(d)).toBe('2026-11-16');
    const x = addBusinessDays(new Date(2026, 11, 4), 3, cal); // Fri 04/12 + 3 (skips the 8th)
    expect(toISODate(x)).toBe('2026-12-10');
    expect(toISODate(addBusinessDays(new Date(2026, 10, 16), -8, cal))).toBe('2026-11-04');
  });
  it('resolves chained references', () => {
    const timing = (date: string | null) => ({
      date: date ? parseDateString(date) : null,
      dateEnd: null,
      notBefore: null,
      due: null,
      hard: null,
      auto: null,
      expectFrom: null,
      expectTo: null,
      validity: null,
      duration: null,
    });
    const nodes = { C2: { timing: timing('2026-11-04 11:30') }, C1: { timing: timing('C2 - 1h') }, C7: { timing: timing('C2 + 3 months') } };
    const r = createDateResolver({ nodes, start: '2026-11-03', workdays: [1, 2, 3, 4, 5], holidays: [] }, {}, new Date());
    expect(r.field('C1', 'date')?.date.getHours()).toBe(10);
    expect(r.field('C1', 'date')?.date.getMinutes()).toBe(30);
    expect(toISODate(r.field('C7', 'date')!.date)).toBe('2027-02-04');
  });
  it('«A | B» is the first of those dates that exists', () => {
    const timing = (date: string | null) => ({
      date: date ? parseDateString(date) : null,
      dateEnd: null,
      notBefore: null,
      due: null,
      hard: null,
      auto: null,
      expectFrom: null,
      expectTo: null,
      validity: null,
      duration: null,
    });
    expect(parseDateString('WAIT.auto | SEND.done + 3 w').type).toBe('first');
    expect(codeOf(() => parseDateString('SEND |'))).toBe('empty');
    const nodes = { SEND: { timing: timing('2026-11-10') }, WAIT: { timing: timing(null) }, NEXT: { timing: timing('WAIT | SEND + 2 d') } };
    const r = createDateResolver({ nodes, start: '2026-11-03', workdays: [1, 2, 3, 4, 5], holidays: [] }, {}, new Date());
    expect(toISODate(r.field('NEXT', 'date')!.date)).toBe('2026-11-12');
  });
  it('durations', () => {
    expect(parseDuration('3 months').offsets).toEqual([{ n: 3, unit: 'mo' }]);
    expect(parseDuration('1 month and 15 days').offsets).toEqual([
      { n: 1, unit: 'mo' },
      { n: 15, unit: 'd' },
    ]);
    expect(codeOf(() => parseDuration('- 3 days'))).toBe('negative-duration');
  });
});
