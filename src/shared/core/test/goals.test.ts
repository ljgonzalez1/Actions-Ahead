import { describe, expect, it } from 'vitest';
import {
  closeGoalPeriod,
  convertLocalToInstant,
  evaluateCountGoal,
  evaluateGoalPeriod,
  findGoalPeriod,
  getZoneOffsetMs,
  listGoalPeriods,
  readLocalDateTime,
  readRecurrence,
  recordOccurrenceResult,
  validateCountGoal,
  type CountGoalRule,
  type OccurrenceResults,
  type OpportunityOutcome,
  type RecurrenceRule,
} from '../src/recurrence/index.ts';

const SCL = 'America/Santiago';
const MAD = 'Europe/Madrid';
const HOUR = 3_600_000;

const at = (text: string, zone = SCL): Date => {
  const r = readLocalDateTime(text);
  if (!r) throw new Error(text);
  return convertLocalToInstant(r.local, zone);
};

function seriesOf(raw: Record<string, unknown>, zone = SCL): { rule: RecurrenceRule; goal: CountGoalRule } {
  const r = readRecurrence(raw, { defaultZone: zone });
  expect(r.problems).toEqual([]);
  if (!r.rule || !r.goal) throw new Error('no rule or goal');
  return { rule: r.rule, goal: r.goal };
}

const opp = (outcomes: OpportunityOutcome[]) => outcomes.map((outcome, i) => ({ key: `d${i + 1}`, outcome }));

/** Walk 30 minutes every day, 5 of 7 days per week (Monday 2026-11-02 is the first day) */
const WALK = { every: '1 d', from: '2026-11-02 07:00', zone: SCL, goal: { successes: 5, of: 7, period: '1 w' } };

function mark(results: OccurrenceResults, days: string[], status: 'done' | 'failed' | 'cancelled'): OccurrenceResults {
  let r = results;
  for (const d of days) r = recordOccurrenceResult(r, `${d}T07:00`, { status, at: at(`${d} 21:00`).toISOString() }).results;
  return r;
}

describe('goals of n successes in m opportunities (AP2_MATH_CUENTAS)', () => {
  it('5 of 7: four successes and one pending are still viable; four with every opportunity closed are not', () => {
    expect(evaluateCountGoal({ n: 5, m: 7, opportunities: opp(['success', 'success', 'success', 'success', 'failure', 'failure', 'pending']) })).toMatchObject({ successes: 4, pending: 1, missing: 1, status: 'viable' });
    expect(evaluateCountGoal({ n: 5, m: 7, opportunities: opp(['success', 'success', 'success', 'success', 'failure', 'failure', 'failure']) })).toMatchObject({ successes: 4, pending: 0, status: 'impossible' });
  });

  it('one lost day keeps it viable, three make it impossible, five successes achieve it', () => {
    expect(evaluateCountGoal({ n: 5, m: 7, opportunities: opp(['failure']) })).toMatchObject({ failures: 1, pending: 6, status: 'viable' });
    expect(evaluateCountGoal({ n: 5, m: 7, opportunities: opp(['failure', 'failure']) }).status).toBe('viable');
    expect(evaluateCountGoal({ n: 5, m: 7, opportunities: opp(['failure', 'failure', 'failure']) })).toMatchObject({ pending: 4, status: 'impossible' });
    expect(evaluateCountGoal({ n: 5, m: 7, opportunities: opp(['success', 'success', 'success', 'success', 'success']) })).toMatchObject({ successes: 5, missing: 0, status: 'achieved' });
  });

  it('counts every opportunity once and leaves cancelled ones out', () => {
    const r = evaluateCountGoal({
      n: 2,
      m: null,
      opportunities: [
        { key: 'a', outcome: 'success' },
        { key: 'a', outcome: 'success' },
        { key: 'b', outcome: 'cancelled' },
        { key: 'c', outcome: 'pending' },
      ],
    });
    expect(r).toMatchObject({ successes: 1, pending: 1, m: 2, status: 'viable', duplicates: ['a'] });
  });

  it('validates 1 ≤ n ≤ m with integers', () => {
    expect(validateCountGoal(5, 7)).toBeNull();
    expect(validateCountGoal(7, 7)).toBeNull();
    expect(validateCountGoal(1, null)).toBeNull();
    for (const [n, m] of [
      [0, 7],
      [8, 7],
      [2.5, 7],
      [5, 6.5],
      ['5', 7],
      [-1, null],
    ] as const)
      expect(validateCountGoal(n, m)?.code).toBe('goal-invalid');
  });
});

describe('periods of a recurring goal (AP2_MATH_CADUCIDAD)', () => {
  const { rule, goal } = seriesOf(WALK);
  const week = (text: string) => {
    const p = findGoalPeriod(rule, goal, at(text));
    if (!p) throw new Error('no period');
    return p;
  };

  it('weeks are [Monday 00:00, next Monday 00:00) in the zone of the series', () => {
    const periods = listGoalPeriods(rule, goal, at('2026-11-01 00:00'), at('2026-12-01 00:00'));
    expect(periods.map((p) => p.key)).toEqual(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
    expect(periods[0]?.start.toISOString()).toBe(at('2026-11-02 00:00').toISOString());
    expect(periods[0]?.end.toISOString()).toBe(at('2026-11-09 00:00').toISOString());
    const monthly = seriesOf({ ...WALK, goal: { successes: 20, period: '1 mo' } });
    expect(listGoalPeriods(monthly.rule, monthly.goal, at('2026-11-15 00:00'), at('2027-01-15 00:00')).map((p) => p.key)).toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);
  });

  it('one lost day keeps the week viable; three lost days make it impossible; five successes achieve it', () => {
    const p = week('2026-11-04 12:00');
    // Mon and Tue done, Wed not marked (its day ended): lost; Thursday at noon
    let results = mark({}, ['2026-11-02', '2026-11-03'], 'done');
    expect(evaluateGoalPeriod(rule, goal, results, p, at('2026-11-05 12:00'))).toMatchObject({ successes: 2, failures: 1, pending: 4, status: 'viable', closed: false });
    expect(evaluateGoalPeriod(rule, goal, {}, p, at('2026-11-05 12:00'))).toMatchObject({ successes: 0, failures: 3, pending: 4, status: 'impossible' });
    results = mark(results, ['2026-11-04', '2026-11-05', '2026-11-06'], 'done');
    expect(evaluateGoalPeriod(rule, goal, results, p, at('2026-11-06 22:00'))).toMatchObject({ successes: 5, status: 'achieved' });
  });

  it('four successes and Sunday pending are viable; when the week closes it failed', () => {
    const p = week('2026-11-02 08:00');
    let results = mark({}, ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'], 'done');
    results = mark(results, ['2026-11-06', '2026-11-07'], 'failed');
    expect(evaluateGoalPeriod(rule, goal, results, p, at('2026-11-08 12:00'))).toMatchObject({ successes: 4, failures: 2, pending: 1, status: 'viable' });
    // Just before the end the period is still open; exactly at the end it closes
    expect(closeGoalPeriod(rule, goal, results, p, new Date(p.end.getTime() - 1))).toBeNull();
    expect(closeGoalPeriod(rule, goal, results, p, p.end)).toEqual({ periodKey: '2026-11-02', status: 'failed', successes: 4, opportunities: 7, closedAt: p.end.toISOString() });
    const done = mark(results, ['2026-11-08'], 'done');
    expect(closeGoalPeriod(rule, goal, done, p, p.end)).toMatchObject({ status: 'achieved', successes: 5 });
  });

  it('an occurrence moved to just before the end belongs to the week; moved to exactly the end, to the next one', () => {
    const before = seriesOf({ ...WALK, exceptions: [{ original: '2026-11-08 07:00', moved_to: '2026-11-08 23:59' }] });
    const atEnd = seriesOf({ ...WALK, exceptions: [{ original: '2026-11-08 07:00', moved_to: '2026-11-09 00:00' }] });
    const p = week('2026-11-03 10:00');
    const late = evaluateGoalPeriod(before.rule, before.goal, mark({}, ['2026-11-08'], 'done'), p, at('2026-11-09 00:00'));
    expect(late.days.map((d) => d.day)).toContain('2026-11-08');
    expect(late).toMatchObject({ successes: 1, m: 7 });
    const moved = evaluateGoalPeriod(atEnd.rule, atEnd.goal, mark({}, ['2026-11-08'], 'done'), p, at('2026-11-09 00:00'));
    expect(moved.days.map((d) => d.day)).not.toContain('2026-11-08');
    expect(moved).toMatchObject({ successes: 0, m: 6 });
    const next = findGoalPeriod(atEnd.rule, atEnd.goal, at('2026-11-09 00:00'));
    expect(next?.key).toBe('2026-11-09');
    const second = evaluateGoalPeriod(atEnd.rule, atEnd.goal, mark({}, ['2026-11-08'], 'done'), next ?? p, at('2026-11-09 12:00'));
    // On Monday the 9th two occurrences fall on the same day: one opportunity, one success
    expect(second.days[0]).toMatchObject({ day: '2026-11-09', outcome: 'success', keys: ['2026-11-08T07:00', '2026-11-09T07:00'] });
    expect(second.successes).toBe(1);
  });

  it('a week across a DST change is still Monday 00:00 → Monday 00:00 local (167 or 169 hours)', () => {
    for (const [zone, year] of [
      [SCL, 2026],
      [MAD, 2026],
    ] as const) {
      const s = seriesOf({ every: '1 d', from: `${year}-01-05 07:00`, zone, goal: { successes: 5, of: 7, period: '1 w' } }, zone);
      const lengths = listGoalPeriods(s.rule, s.goal, at(`${year}-01-05 00:00`, zone), at(`${year + 1}-01-01 00:00`, zone)).map((p) => (p.end.getTime() - p.start.getTime()) / HOUR);
      expect(lengths.filter((h) => h === 167)).toHaveLength(1);
      expect(lengths.filter((h) => h === 169)).toHaveLength(1);
      expect(lengths.every((h) => h === 167 || h === 168 || h === 169)).toBe(true);
      // The short week really contains a change of the offset (checked with Intl)
      const shortWeek = listGoalPeriods(s.rule, s.goal, at(`${year}-01-05 00:00`, zone), at(`${year + 1}-01-01 00:00`, zone)).find((p) => (p.end.getTime() - p.start.getTime()) / HOUR === 167);
      expect(shortWeek && getZoneOffsetMs(shortWeek.end.getTime(), zone) - getZoneOffsetMs(shortWeek.start.getTime(), zone)).toBe(HOUR);
      // Every day of that week is still one opportunity at 07:00 local
      if (shortWeek) expect(evaluateGoalPeriod(s.rule, s.goal, {}, shortWeek, shortWeek.start).days).toHaveLength(7);
    }
  });

  it('a historical correction updates the same record and the result of the week', () => {
    const p = week('2026-11-02 08:00');
    let results = mark({}, ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'], 'done');
    results = mark(results, ['2026-11-06', '2026-11-07', '2026-11-08'], 'failed');
    expect(closeGoalPeriod(rule, goal, results, p, p.end)?.status).toBe('failed');
    const corrected = recordOccurrenceResult(results, '2026-11-06T07:00', { status: 'done', at: at('2026-11-06 20:00').toISOString() });
    expect(Object.keys(corrected.results)).toHaveLength(7);
    expect(closeGoalPeriod(rule, goal, corrected.results, p, at('2026-11-20 10:00'))).toMatchObject({ status: 'achieved', successes: 5 });
  });

  it('a duplicated result of an occurrence counts once; cancelled occurrences are not opportunities', () => {
    const p = week('2026-11-02 08:00');
    let results = mark({}, ['2026-11-02'], 'done');
    results = mark(results, ['2026-11-02'], 'done');
    results = mark(results, ['2026-11-03'], 'cancelled');
    const e = evaluateGoalPeriod(rule, goal, results, p, at('2026-11-03 22:00'));
    expect(e).toMatchObject({ successes: 1, m: 6, pending: 5 });
    const cancelledRule = seriesOf({ ...WALK, exceptions: [{ original: '2026-11-04 07:00', cancelled: true }] });
    expect(evaluateGoalPeriod(cancelledRule.rule, cancelledRule.goal, {}, p, at('2026-11-02 08:00'))).toMatchObject({ m: 6, pending: 6 });
  });

  it('a goal over a whole finite series has one period', () => {
    const s = seriesOf({ every: '1 d', from: '2026-11-02 07:00', count: 7, zone: SCL, goal: { successes: 5 } });
    const periods = listGoalPeriods(s.rule, s.goal, at('2026-01-01 00:00'), at('2027-01-01 00:00'));
    expect(periods.map((p) => p.key)).toEqual(['series']);
    const only = periods[0];
    if (!only) throw new Error('no period');
    const results = mark({}, ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'], 'done');
    expect(evaluateGoalPeriod(s.rule, s.goal, results, only, at('2026-11-06 22:00'))).toMatchObject({ successes: 5, m: 7, status: 'achieved' });
    expect(only.end.toISOString()).toBe(at('2026-11-09 00:00').toISOString());
    expect(closeGoalPeriod(s.rule, s.goal, results, only, at('2026-11-08 23:59'))).toBeNull();
    expect(closeGoalPeriod(s.rule, s.goal, results, only, at('2026-11-09 00:00'))).toMatchObject({ periodKey: 'series', status: 'achieved', opportunities: 7 });
    // Four successes: once the last day ended, the goal failed (the unmarked days were lost)
    const four = mark({}, ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'], 'done');
    expect(evaluateGoalPeriod(s.rule, s.goal, four, only, at('2026-11-07 12:00'))).toMatchObject({ failures: 1, pending: 2, status: 'viable' });
    expect(closeGoalPeriod(s.rule, s.goal, four, only, at('2026-11-09 00:00'))).toMatchObject({ status: 'failed', successes: 4 });
  });
});
