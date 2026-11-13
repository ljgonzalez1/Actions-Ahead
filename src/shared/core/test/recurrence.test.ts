import { RECURRENCE_LIMITS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import {
  buildOccurrenceKey,
  convertInstantToLocal,
  convertLocalToInstant,
  countRuleOccurrences,
  countSuccessesByLocalDay,
  describeLocalTime,
  expandOccurrences,
  findOccurrenceIndex,
  formatLocalDateTime,
  getLocalDateKey,
  getLocalEpochMs,
  readLocalEpochMs,
  getZoneOffsetMs,
  isValidTimeZone,
  listOccurrenceKeys,
  readDurationMinutes,
  readLocalDateTime,
  readRecurrence,
  recordOccurrenceResult,
  resolveOccurrence,
  summarizeOccurrences,
  type OccurrenceResults,
  type RecurrenceRule,
} from '../src/recurrence/index.ts';

const SCL = 'America/Santiago';
const MAD = 'Europe/Madrid';

/** Reads a rule that must be valid */
function ruleOf(raw: Record<string, unknown>, defaultZone = SCL): RecurrenceRule {
  const r = readRecurrence(raw, { defaultZone });
  expect(r.problems.filter((p) => p.severity === 'error')).toEqual([]);
  if (!r.rule) throw new Error('no rule');
  return r.rule;
}

const local = (text: string) => {
  const r = readLocalDateTime(text);
  if (!r) throw new Error(text);
  return r.local;
};
const at = (text: string, zone: string) => convertLocalToInstant(local(text), zone);
const localText = (d: Date, zone: string) => formatLocalDateTime(convertInstantToLocal(d, zone));
const keysIn = (rule: RecurrenceRule, from: string, to: string, opts: { includeCancelled?: boolean } = {}) => expandOccurrences(rule, at(from, rule.zone), at(to, rule.zone), opts).occurrences;

/** First instant of the year where the offset of the zone changes in the given direction (found with Intl, not hardcoded) */
function findChange(zone: string, year: number, direction: 'forward' | 'back'): Date {
  let prev = getZoneOffsetMs(Date.UTC(year, 0, 1), zone);
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 15 * 60_000) {
    const o = getZoneOffsetMs(t, zone);
    if (o !== prev && (direction === 'forward' ? o > prev : o < prev)) return new Date(t);
    prev = o;
  }
  throw new Error(`no change in ${zone}`);
}

describe('zone arithmetic (REQ_RECURRENCE_MODEL)', () => {
  it('reads local date-times strictly', () => {
    expect(readLocalDateTime('2026-11-02 07:00')).toEqual({ local: { year: 2026, month: 11, day: 2, hour: 7, minute: 0, second: 0 }, dateOnly: false });
    expect(readLocalDateTime('2026-11-02T07:00')?.dateOnly).toBe(false);
    expect(readLocalDateTime('2026-11-02')?.dateOnly).toBe(true);
    for (const bad of ['2026-02-30', '2026-13-01', '2026-11-02 24:00', '02/11/2026', '', 'tomorrow']) expect(readLocalDateTime(bad)).toBeNull();
    expect(readLocalDateTime('2028-02-29')).not.toBeNull();
    expect(readLocalDateTime('2027-02-29')).toBeNull();
  });

  it('validates IANA zones', () => {
    expect(isValidTimeZone('America/Santiago')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Marte/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });

  it('a skipped local time moves forward by the gap; a repeated one takes the earlier instant', () => {
    for (const zone of [SCL, MAD]) {
      const forward = findChange(zone, 2026, 'forward');
      const back = findChange(zone, 2026, 'back');
      const gap = getZoneOffsetMs(forward.getTime(), zone) - getZoneOffsetMs(forward.getTime() - 1, zone);
      expect(gap).toBe(60 * 60_000);
      // The wall clock just before the change + 30 min falls in the gap
      const gapLocal = readLocalEpochMs(getLocalEpochMs(convertInstantToLocal(new Date(forward.getTime() - 60_000), zone)) + 60_000 + 30 * 60_000);
      expect(describeLocalTime(gapLocal, zone)).toBe('skipped');
      // Shifted forward by the gap: 30 min after the change
      expect(convertLocalToInstant(gapLocal, zone).getTime()).toBe(forward.getTime() + 30 * 60_000);
      // Fall back: the hour before the change happens twice
      const repeated = convertInstantToLocal(new Date(back.getTime() - 30 * 60_000), zone);
      expect(describeLocalTime(repeated, zone)).toBe('repeated');
      expect(convertLocalToInstant(repeated, zone).getTime()).toBe(back.getTime() - 30 * 60_000);
      // Ordinary times are unique and round-trip
      const plain = local('2026-07-15 12:34');
      expect(describeLocalTime(plain, zone)).toBe('unique');
      expect(formatLocalDateTime(convertInstantToLocal(convertLocalToInstant(plain, zone), zone))).toBe('2026-07-15T12:34');
    }
  });

  it('does not depend on the time zone of the process', () => {
    expect(at('2026-11-02 07:00', SCL).toISOString()).toBe('2026-11-02T10:00:00.000Z');
    expect(at('2026-07-02 07:00', SCL).toISOString()).toBe('2026-07-02T11:00:00.000Z');
    expect(at('2026-07-02 07:00', MAD).toISOString()).toBe('2026-07-02T05:00:00.000Z');
    expect(getLocalDateKey(new Date('2026-11-03T02:30:00Z'), SCL)).toBe('2026-11-02');
    expect(getLocalDateKey(new Date('2026-11-03T02:30:00Z'), 'Asia/Tokyo')).toBe('2026-11-03');
  });
});

describe('series and occurrences (REQ_RECURRENCE_MODEL)', () => {
  it('a weekly series keeps 07:00 local across a DST change, with a moved and a cancelled exception', () => {
    const change = findChange(SCL, 2026, 'forward');
    const changeDay = getLocalDateKey(change, SCL);
    const rule = ruleOf({
      every: '1 w',
      from: '2026-08-24 07:00',
      count: 6,
      zone: SCL,
      exceptions: [
        { original: '2026-09-07 07:00', moved_to: '2026-09-08 08:30' },
        { original: '2026-09-14 07:00', cancelled: true },
      ],
    });
    const occ = keysIn(rule, '2026-08-01 00:00', '2026-12-01 00:00');
    expect(occ.map((o) => o.key)).toEqual(['2026-08-24T07:00', '2026-08-31T07:00', '2026-09-07T07:00', '2026-09-21T07:00', '2026-09-28T07:00']);
    expect(occ.map((o) => o.startLocal)).toEqual(['2026-08-24T07:00', '2026-08-31T07:00', '2026-09-08T08:30', '2026-09-21T07:00', '2026-09-28T07:00']);
    for (const o of occ.filter((x) => !x.moved)) expect(localText(o.start, SCL)).toBe(o.key);
    // The offset really changed in between (07:00 is 11:00Z before and 10:00Z after)
    expect(changeDay > '2026-08-31' && changeDay < '2026-09-21').toBe(true);
    expect(occ[0]?.start.toISOString()).toBe('2026-08-24T11:00:00.000Z');
    expect(occ[3]?.start.toISOString()).toBe('2026-09-21T10:00:00.000Z');
    expect(occ[2]?.moved).toBe(true);
    const withCancelled = keysIn(rule, '2026-08-01 00:00', '2026-12-01 00:00', { includeCancelled: true });
    expect(withCancelled.find((o) => o.key === '2026-09-14T07:00')).toMatchObject({ cancelled: true });
    // Reopening the plan (reading again) gives the same occurrences
    const again = ruleOf({
      every: '1 w',
      from: '2026-08-24 07:00',
      count: 6,
      zone: SCL,
      exceptions: [
        { original: '2026-09-07 07:00', moved_to: '2026-09-08 08:30' },
        { original: '2026-09-14 07:00', cancelled: true },
      ],
    });
    expect(keysIn(again, '2026-08-01 00:00', '2026-12-01 00:00')).toEqual(occ);
  });

  it('weekdays of a weekly rule, count and until (inclusive)', () => {
    const rule = ruleOf({ every: '1 w', on: ['mon', 'wed', 'fri'], from: '2026-11-04 18:00', count: 5, zone: SCL });
    expect(listOccurrenceKeys(rule).keys).toEqual(['2026-11-04T18:00', '2026-11-06T18:00', '2026-11-09T18:00', '2026-11-11T18:00', '2026-11-13T18:00']);
    expect(countRuleOccurrences(rule)).toBe(5);
    const biweekly = ruleOf({ every: '2 w', on: [1, 4], from: '2026-11-02 09:00', until: '2026-11-30', zone: SCL });
    expect(listOccurrenceKeys(biweekly).keys).toEqual(['2026-11-02T09:00', '2026-11-05T09:00', '2026-11-16T09:00', '2026-11-19T09:00', '2026-11-30T09:00']);
    const untilTime = ruleOf({ every: '1 d', from: '2026-11-02 09:00', until: '2026-11-04 09:00', zone: SCL });
    expect(listOccurrenceKeys(untilTime).keys).toEqual(['2026-11-02T09:00', '2026-11-03T09:00', '2026-11-04T09:00']);
    expect(findOccurrenceIndex(rule, '2026-11-09T18:00')).toBe(2);
    expect(findOccurrenceIndex(rule, '2026-11-10T18:00')).toBeNull();
    expect(findOccurrenceIndex(rule, '2026-11-09T18:30')).toBeNull();
    expect(findOccurrenceIndex(rule, '2026-11-16T18:00')).toBeNull();
    expect(findOccurrenceIndex(rule, '2026-11-02T18:00')).toBeNull();
  });

  it('monthly series clamp the day and cross the year boundary (REQ_RECURRENCE_CALENDAR)', () => {
    const rule = ruleOf({ every: '1 mo', from: '2026-10-31 10:00', zone: MAD });
    const occ = keysIn(rule, '2026-12-01 00:00', '2027-04-01 00:00');
    expect(occ.map((o) => o.key)).toEqual(['2026-12-31T10:00', '2027-01-31T10:00', '2027-02-28T10:00', '2027-03-31T10:00']);
    const yearly = ruleOf({ every: '1 y', from: '2028-02-29', zone: MAD });
    expect(listOccurrenceKeys({ ...yearly, count: 3 }).keys).toEqual(['2028-02-29', '2029-02-28', '2030-02-28']);
  });

  it('all-day occurrences start at local midnight and end at the next one (even on a day without midnight)', () => {
    const rule = ruleOf({ every: '1 d', from: '2026-09-05', count: 3, zone: SCL });
    const occ = keysIn(rule, '2026-09-01', '2026-09-30');
    expect(occ.map((o) => o.key)).toEqual(['2026-09-05', '2026-09-06', '2026-09-07']);
    expect(occ.every((o) => o.allDay)).toBe(true);
    for (const o of occ) expect(getLocalDateKey(o.start, SCL)).toBe(o.key);
    // Each one ends where the next one starts
    expect(occ[0]?.end?.getTime()).toBe(occ[1]?.start.getTime());
    expect(occ[1]?.end?.getTime()).toBe(occ[2]?.start.getTime());
    const timed = ruleOf({ every: '1 d', from: '2026-11-02 07:00', duration: '1 h 30 min', zone: SCL });
    const first = keysIn(timed, '2026-11-02', '2026-11-03')[0];
    expect(first && first.end && (first.end.getTime() - first.start.getTime()) / 60_000).toBe(90);
  });

  it('a query uses the half-open interval [from, to) of the EFFECTIVE start; moved occurrences appear once, only on their new date (REQ_RECURRENCE_CALENDAR)', () => {
    const rule = ruleOf({
      every: '1 w',
      from: '2026-10-05 07:00',
      zone: SCL,
      exceptions: [
        { original: '2026-10-26 07:00', moved_to: '2026-11-03 07:00' },
        { original: '2026-11-30 07:00', moved_to: '2026-12-01 07:00' },
      ],
    });
    const november = keysIn(rule, '2026-11-01 00:00', '2026-12-01 00:00');
    expect(november.map((o) => [o.key, o.startLocal])).toEqual([
      ['2026-11-02T07:00', '2026-11-02T07:00'],
      ['2026-10-26T07:00', '2026-11-03T07:00'],
      ['2026-11-09T07:00', '2026-11-09T07:00'],
      ['2026-11-16T07:00', '2026-11-16T07:00'],
      ['2026-11-23T07:00', '2026-11-23T07:00'],
    ]);
    const october = keysIn(rule, '2026-10-01 00:00', '2026-11-01 00:00');
    expect(october.map((o) => o.key)).toEqual(['2026-10-05T07:00', '2026-10-12T07:00', '2026-10-19T07:00']);
    const december = keysIn(rule, '2026-12-01 00:00', '2027-01-01 00:00');
    expect(december.map((o) => o.startLocal)).toEqual(['2026-12-01T07:00', '2026-12-07T07:00', '2026-12-14T07:00', '2026-12-21T07:00', '2026-12-28T07:00']);
    // Exactly at the end of the interval: not included; exactly at the start: included
    expect(expandOccurrences(rule, at('2026-11-09 07:00', SCL), at('2026-11-16 07:00', SCL)).occurrences.map((o) => o.key)).toEqual(['2026-11-09T07:00']);
    // An empty or reversed interval
    expect(expandOccurrences(rule, at('2026-11-09 07:00', SCL), at('2026-11-09 07:00', SCL)).occurrences).toEqual([]);
  });

  it('months far in the future and across the year boundary, independent of today (REQ_RECURRENCE_CALENDAR)', () => {
    const rule = ruleOf({ every: '1 d', from: '2026-11-02 07:00', zone: SCL });
    const t0 = Date.now();
    const march2040 = keysIn(rule, '2040-03-01 00:00', '2040-04-01 00:00');
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(march2040).toHaveLength(31);
    expect(march2040[0]?.key).toBe('2040-03-01T07:00');
    expect(march2040.at(-1)?.key).toBe('2040-03-31T07:00');
    const newYear = keysIn(rule, '2030-12-30 00:00', '2031-01-03 00:00');
    expect(newYear.map((o) => o.key)).toEqual(['2030-12-30T07:00', '2030-12-31T07:00', '2031-01-01T07:00', '2031-01-02T07:00']);
    // A month without occurrences can be queried too (the series has not started yet)
    expect(keysIn(rule, '2026-01-01 00:00', '2026-02-01 00:00')).toEqual([]);
    const weekly = ruleOf({ every: '1 w', on: ['tue', 'sat'], from: '2026-11-03 20:00', zone: MAD });
    const far = keysIn(weekly, '2045-01-01 00:00', '2045-02-01 00:00');
    expect(far.map((o) => o.key)).toEqual(['2045-01-03T20:00', '2045-01-07T20:00', '2045-01-10T20:00', '2045-01-14T20:00', '2045-01-17T20:00', '2045-01-21T20:00', '2045-01-24T20:00', '2045-01-28T20:00', '2045-01-31T20:00']);
  });

  it('a query is bounded and says when it was truncated', () => {
    const rule = ruleOf({ every: '1 d', from: '2026-01-01', zone: 'UTC' });
    const r = expandOccurrences(rule, at('2026-01-01', 'UTC'), at('2100-01-01', 'UTC'), { limit: 10 });
    expect(r.occurrences).toHaveLength(10);
    expect(r.truncated).toBe(true);
    expect(RECURRENCE_LIMITS.occurrencesPerQuery).toBeGreaterThan(10);
  });

  it('builds global occurrence keys', () => {
    expect(buildOccurrenceKey('U'.repeat(64), '2026-11-02T07:00')).toBe(`${'U'.repeat(64)}@2026-11-02T07:00`);
  });
});

describe('reading «recurrence» (REQ_RECURRENCE_MODEL)', () => {
  const codes = (raw: unknown, defaultZone = SCL) => readRecurrence(raw, { defaultZone }).problems.map((p) => `${p.severity}:${p.code}`);

  it('reads a complete rule with the plan zone as default', () => {
    const r = readRecurrence(
      { every: '1 w', on: ['mon', 3], from: '2026-11-02 07:00', until: '2026-12-31', duration: '45 min', exceptions: [{ original: '2026-11-04 07:00', cancelled: true }], goal: { successes: 2, of: 2, period: '1 w' } },
      { defaultZone: MAD },
    );
    expect(r.problems).toEqual([]);
    expect(r.rule).toMatchObject({ zone: MAD, allDay: false, every: { n: 1, unit: 'w' }, weekdays: [1, 3], durationMinutes: 45, count: null });
    expect(r.rule?.until?.toISOString()).toBe(new Date(at('2027-01-01 00:00', MAD).getTime() - 1).toISOString());
    expect(r.rule?.exceptions).toEqual([{ original: '2026-11-04T07:00', movedTo: null, movedAllDay: false, cancelled: true }]);
    expect(r.goal).toEqual({ successes: 2, of: 2, period: { n: 1, unit: 'w' } });
  });

  it('reports invalid values and keeps no rule on errors', () => {
    expect(codes('every day')).toEqual(['error:recurrence-invalid']);
    expect(codes({ from: '2026-11-02' })).toEqual(['error:recurrence-invalid']);
    expect(codes({ every: '1 d' })).toEqual(['error:recurrence-invalid']);
    expect(codes({ every: '1 h', from: '2026-11-02' })).toEqual(['error:recurrence-every-invalid']);
    expect(codes({ every: '0 d', from: '2026-11-02' })).toEqual(['error:recurrence-every-invalid']);
    expect(codes({ every: '1 d', from: 'tomorrow' })).toEqual(['error:recurrence-from-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', zone: 'Chile/Marte' })).toEqual(['error:recurrence-zone-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', until: '2026-11-01' })).toEqual(['error:recurrence-until-before-start']);
    expect(codes({ every: '1 d', from: '2026-11-02', until: 'nunca' })).toEqual(['error:recurrence-until-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', count: 0 })).toEqual(['error:recurrence-count-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', count: 2.5 })).toEqual(['error:recurrence-count-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', duration: '1 mo' })).toEqual(['error:recurrence-duration-invalid']);
    expect(codes({ every: '1 w', from: '2026-11-02', on: ['funday'] })).toEqual(['error:recurrence-weekday-invalid']);
    expect(readRecurrence({ every: '1 d', from: '2026-11-02', zone: 'Chile/Marte' }, { defaultZone: SCL }).rule).toBeNull();
  });

  it('ignores and reports exceptions that are not occurrences of the rule, duplicated or malformed', () => {
    const r = readRecurrence(
      {
        every: '1 w',
        from: '2026-11-02 07:00',
        exceptions: [
          { original: '2026-11-03 07:00', cancelled: true },
          { original: '2026-11-09 08:00', cancelled: true },
          { original: '2026-11-09', cancelled: true },
          { original: '2026-11-16 07:00', cancelled: true },
          { original: '2026-11-16 07:00', moved_to: '2026-11-17 07:00' },
          { original: '2026-11-23 07:00' },
          { original: '2026-11-23 07:00', cancelled: true, moved_to: '2026-11-24 07:00' },
          'texto',
        ],
      },
      { defaultZone: SCL },
    );
    expect(r.problems.map((p) => `${p.code}@${p.path.join('.')}`)).toEqual([
      'recurrence-exception-unknown@exceptions.0.original',
      'recurrence-exception-unknown@exceptions.1.original',
      'recurrence-exception-unknown@exceptions.2.original',
      'recurrence-exception-duplicate@exceptions.4.original',
      'recurrence-exception-invalid@exceptions.5',
      'recurrence-exception-invalid@exceptions.6',
      'recurrence-exception-invalid@exceptions.7',
    ]);
    expect(r.problems.every((p) => p.severity === 'warning')).toBe(true);
    expect(r.rule?.exceptions.map((e) => e.original)).toEqual(['2026-11-16T07:00']);
  });

  it('«on» is only for weekly series', () => {
    expect(codes({ every: '1 d', from: '2026-11-02', on: ['mon'] })).toEqual(['warning:recurrence-on-ignored']);
  });

  it('validates the goal «n of m» (REQ_MATH_ACCOUNTS)', () => {
    expect(codes({ every: '1 d', from: '2026-11-02', goal: { successes: 8, of: 7, period: '1 w' } })).toEqual(['error:goal-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', goal: { successes: 0, period: '1 w' } })).toEqual(['error:goal-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', goal: { successes: 2.5, period: '1 w' } })).toEqual(['error:goal-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', goal: { successes: 5, of: 7, period: 'semana' } })).toEqual(['error:goal-period-invalid']);
    expect(codes({ every: '1 d', from: '2026-11-02', goal: { successes: 5 } })).toEqual(['error:goal-needs-finite']);
    expect(codes({ every: '1 d', from: '2026-11-02', count: 7, goal: { successes: 5, of: 8 } })).toEqual(['error:goal-invalid']);
    const ok = readRecurrence({ every: '1 d', from: '2026-11-02', count: 7, goal: { successes: 5 } }, { defaultZone: SCL });
    expect(ok.goal).toEqual({ successes: 5, of: null, period: null });
    // An invalid goal leaves the rule usable but the goal out
    const bad = readRecurrence({ every: '1 d', from: '2026-11-02', goal: { successes: 9, of: 7, period: '1 w' } }, { defaultZone: SCL });
    expect(bad.goal).toBeNull();
  });

  it('reads durations', () => {
    expect(readDurationMinutes('45 min')).toBe(45);
    expect(readDurationMinutes('2 h')).toBe(120);
    expect(readDurationMinutes('1 d')).toBe(1440);
    expect(readDurationMinutes('1 h 30 min')).toBe(90);
    expect(readDurationMinutes('0 min')).toBeNull();
    expect(readDurationMinutes('one hour')).toBeNull();
  });
});

describe('results of the occurrences (REQ_RECURRENCE_COMPLETION, REQ_LOOP_RECURRING)', () => {
  const rule = ruleOf({ every: '1 d', from: '2026-11-02 07:00', zone: SCL, exceptions: [{ original: '2026-11-04 07:00', moved_to: '2026-11-05 20:00' }] });

  it('one record per occurrence key: recording again updates it, undo sets it back to pending', () => {
    let results: OccurrenceResults = {};
    const a = recordOccurrenceResult(results, '2026-11-02T07:00', { status: 'done', at: '2026-11-02T10:30:00.000Z' });
    expect(a.ok && a.changed).toBe(true);
    results = a.results;
    const again = recordOccurrenceResult(results, '2026-11-02T07:00', { status: 'done', at: '2026-11-02T10:30:00.000Z' });
    expect(again.ok && !again.changed && again.results === results).toBe(true);
    const fixed = recordOccurrenceResult(results, '2026-11-02T07:00', { status: 'failed', at: '2026-11-02T23:00:00.000Z' });
    expect(fixed.ok && Object.keys(fixed.results)).toEqual(['2026-11-02T07:00']);
    const undo = recordOccurrenceResult(fixed.results, '2026-11-02T07:00', { status: 'pending', at: '2026-11-02T23:00:00.000Z' });
    expect(undo.results['2026-11-02T07:00']).toEqual({ status: 'pending', at: null });
    expect(recordOccurrenceResult(results, '__proto__', { status: 'done', at: null })).toMatchObject({ ok: false, code: 'occurrence-key-invalid' });
    expect(recordOccurrenceResult(results, '2026-11-02T07:00', { status: 'ok' as 'done', at: null })).toMatchObject({ ok: false, code: 'occurrence-status-invalid' });
  });

  it('two occurrences of the same node keep different results in the history (REQ_LOOP_RECURRING)', () => {
    let results: OccurrenceResults = {};
    results = recordOccurrenceResult(results, '2026-11-02T07:00', { status: 'done', at: '2026-11-02T10:10:00.000Z' }).results;
    results = recordOccurrenceResult(results, '2026-11-03T07:00', { status: 'cancelled', at: '2026-11-03T09:00:00.000Z' }).results;
    const s = summarizeOccurrences(rule, results, at('2026-11-03 12:00', SCL));
    expect(s).toMatchObject({ past: 2, done: 1, cancelled: 1, pending: 0 });
    expect(s.next?.key).toBe('2026-11-05T07:00');
    const later = summarizeOccurrences(rule, results, at('2026-11-06 08:00', SCL));
    // 2, 3, 5 (07:00), 6 (07:00) and the 4th moved to the 5th at 20:00
    expect(later).toMatchObject({ past: 5, done: 1, cancelled: 1, pending: 3 });
  });

  it('counts at most one success per local day of the series zone', () => {
    let results: OccurrenceResults = {};
    for (const key of ['2026-11-04T07:00', '2026-11-05T07:00', '2026-11-06T07:00', '2026-11-30T08:00']) results = recordOccurrenceResult(results, key, { status: 'done', at: '2026-11-07T00:00:00.000Z' }).results;
    const c = countSuccessesByLocalDay(rule, results);
    // The 4th was moved to the 5th: both on the same day count once; 2026-11-30T08:00 is not an occurrence
    expect(c.successes).toBe(2);
    expect(c.days).toEqual(['2026-11-05', '2026-11-06']);
    expect(c.ignored).toEqual(['2026-11-05T07:00', '2026-11-30T08:00']);
    expect(resolveOccurrence(rule, '2026-11-04T07:00')?.startLocal).toBe('2026-11-05T20:00');
  });
});
