import { RECURRENCE_LIMITS } from '@plan/config';
import { getOccurrenceResult, type OccurrenceResults } from './results.ts';
import { expandOccurrences, getEarliestStart, isFiniteRule, listRuleOccurrences, type Occurrence, type RecurrenceRule, type RecurrenceUnit } from './series.ts';
import { addLocalDays, addLocalMonths, convertInstantToLocal, convertLocalToInstant, countLocalDaysBetween, countLocalMonthsBetween, formatLocalDateTime, getLocalDateKey, getLocalMidnight, getLocalWeekStart, type LocalDateTime } from './zone.ts';

/**
 * Goals «n successes in m opportunities» (AP2_MATH_CUENTAS) and their periods (AP2_MATH_CADUCIDAD).
 *
 *   · every opportunity has a key and counts once (a duplicated key is ignored and reported);
 *   · a cancelled opportunity is not an opportunity (the person or the rule took it away);
 *   · achieved: successes ≥ n · impossible: successes + pending < n · otherwise viable.
 *
 * A recurring goal restarts every period [start, end) computed in the zone of the series: days
 * from the local date of the start, weeks from Monday 00:00, months from the 1st, years from
 * January 1st (so a week across a DST change is still Monday 00:00 → next Monday 00:00 local, 167
 * or 169 hours long). An occurrence belongs to the period that contains its EFFECTIVE start. The
 * daily quota applies: one opportunity (and at most one success) per local date. An occurrence
 * without a result is pending until its local day ends; then it is lost (a failure) unless a later
 * correction records it. When the period closes, its result is recorded apart from the results of
 * the single occurrences.
 */

export interface GoalPeriodRule {
  n: number;
  unit: RecurrenceUnit;
}

export interface CountGoalRule {
  /** n: successes needed */
  successes: number;
  /** m: opportunities (null = every opportunity of the period, or of the whole series) */
  of: number | null;
  /** Period the goal restarts with (null = the whole series, which must be finite) */
  period: GoalPeriodRule | null;
}

export type OpportunityOutcome = 'success' | 'failure' | 'pending' | 'cancelled';

export interface CountGoalInput {
  n: number;
  /** Opportunities in total (null = the listed ones); unlisted opportunities count as pending */
  m: number | null;
  opportunities: ReadonlyArray<{ key: string; outcome: OpportunityOutcome }>;
}

export type CountGoalStatus = 'achieved' | 'viable' | 'impossible';

export interface CountGoalEvaluation {
  n: number;
  /** Opportunities that count (m, or the listed ones that were not cancelled) */
  m: number;
  successes: number;
  failures: number;
  pending: number;
  /** Opportunities still open (= pending) */
  remaining: number;
  /** Successes still missing: max(0, n − successes) */
  missing: number;
  status: CountGoalStatus;
  /** Keys listed more than once (only the first one counted) */
  duplicates: string[];
}

export type GoalProblem = { code: 'goal-invalid'; params: { n: string; m: string; max: number } };

/** n and m must be integers with 1 ≤ n ≤ m (m optional) and at most RECURRENCE_LIMITS.goalMax */
export function validateCountGoal(n: unknown, m: unknown): GoalProblem | null {
  const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= RECURRENCE_LIMITS.goalMax;
  const ok = isCount(n) && (m === null || m === undefined || (isCount(m) && n <= m));
  return ok ? null : { code: 'goal-invalid', params: { n: String(n), m: m === null || m === undefined ? '' : String(m), max: RECURRENCE_LIMITS.goalMax } };
}

/** Pure evaluation of a goal «n of m» over keyed opportunities */
export function evaluateCountGoal(input: CountGoalInput): CountGoalEvaluation {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  let successes = 0;
  let failures = 0;
  let listedPending = 0;
  for (const o of input.opportunities) {
    if (seen.has(o.key)) {
      if (!duplicates.includes(o.key)) duplicates.push(o.key);
      continue;
    }
    seen.add(o.key);
    if (o.outcome === 'success') successes++;
    else if (o.outcome === 'failure') failures++;
    else if (o.outcome === 'pending') listedPending++;
  }
  const m = input.m ?? successes + failures + listedPending;
  const pending = input.m === null ? listedPending : Math.max(0, input.m - successes - failures);
  const status: CountGoalStatus = successes >= input.n ? 'achieved' : successes + pending < input.n ? 'impossible' : 'viable';
  return { n: input.n, m, successes, failures, pending, remaining: pending, missing: Math.max(0, input.n - successes), status, duplicates };
}

/* ───────────── Periods ───────────── */

export interface GoalPeriod {
  /** Stable key: the local start date of the period («YYYY-MM-DD»), or «series» for a goal over the whole series */
  key: string;
  start: Date;
  /** Exclusive */
  end: Date;
  startLocal: string;
}

function getPeriodAnchor(rule: RecurrenceRule, period: GoalPeriodRule): LocalDateTime {
  const start = getLocalMidnight(rule.start);
  switch (period.unit) {
    case 'd':
      return start;
    case 'w':
      return getLocalWeekStart(start);
    case 'mo':
      return { ...start, day: 1 };
    case 'y':
      return { ...start, month: 1, day: 1 };
  }
}

function getPeriodLocal(anchor: LocalDateTime, period: GoalPeriodRule, k: number): LocalDateTime {
  switch (period.unit) {
    case 'd':
      return addLocalDays(anchor, k * period.n);
    case 'w':
      return addLocalDays(anchor, k * period.n * 7);
    case 'mo':
      return addLocalMonths(anchor, k * period.n);
    case 'y':
      return addLocalMonths(anchor, k * period.n * 12);
  }
}

function findPeriodIndex(anchor: LocalDateTime, period: GoalPeriodRule, local: LocalDateTime): number {
  switch (period.unit) {
    case 'd':
      return Math.floor(countLocalDaysBetween(anchor, local) / period.n);
    case 'w':
      return Math.floor(countLocalDaysBetween(anchor, local) / (7 * period.n));
    case 'mo':
      return Math.floor(countLocalMonthsBetween(anchor, local) / period.n);
    case 'y':
      return Math.floor(countLocalMonthsBetween(anchor, local) / (12 * period.n));
  }
}

function buildPeriod(rule: RecurrenceRule, anchor: LocalDateTime, period: GoalPeriodRule, k: number): GoalPeriod {
  const local = getPeriodLocal(anchor, period, k);
  const startLocal = formatLocalDateTime(local, true);
  return { key: startLocal, start: convertLocalToInstant(local, rule.zone), end: convertLocalToInstant(getPeriodLocal(anchor, period, k + 1), rule.zone), startLocal };
}

/** The period of a goal over the whole (finite) series, or null for an endless series */
export function getSeriesGoalPeriod(rule: RecurrenceRule): GoalPeriod | null {
  if (!isFiniteRule(rule)) return null;
  const all = listRuleOccurrences(rule, RECURRENCE_LIMITS.occurrencesPerQuery, { includeCancelled: true }).occurrences;
  const start = getEarliestStart(rule);
  // The goal closes when the local day of its last occurrence ends (its last opportunity is lost then)
  const end = all.reduce((max, o) => Math.max(max, getDayEnd(rule, o).getTime()), start.getTime() + 1);
  return { key: 'series', start, end: new Date(end), startLocal: formatLocalDateTime(convertInstantToLocal(start, rule.zone), rule.allDay) };
}

/** Periods of a goal that overlap [from, to), in order (a goal without period: the whole series) */
export function listGoalPeriods(rule: RecurrenceRule, goal: CountGoalRule, from: Date, to: Date): GoalPeriod[] {
  if (!goal.period) {
    const whole = getSeriesGoalPeriod(rule);
    return whole && whole.end.getTime() > from.getTime() && whole.start.getTime() < to.getTime() ? [whole] : [];
  }
  const anchor = getPeriodAnchor(rule, goal.period);
  const out: GoalPeriod[] = [];
  const first = Math.max(0, findPeriodIndex(anchor, goal.period, convertInstantToLocal(from, rule.zone)) - 1);
  for (let k = first; out.length < RECURRENCE_LIMITS.occurrencesPerQuery; k++) {
    const p = buildPeriod(rule, anchor, goal.period, k);
    if (p.start.getTime() >= to.getTime()) break;
    if (p.end.getTime() > from.getTime()) out.push(p);
  }
  return out;
}

/** The period of a goal that contains an instant (null before the series or for an endless series without period) */
export function findGoalPeriod(rule: RecurrenceRule, goal: CountGoalRule, at: Date): GoalPeriod | null {
  return listGoalPeriods(rule, goal, at, new Date(at.getTime() + 1))[0] ?? null;
}

export interface GoalPeriodDay {
  /** Local date of the opportunity */
  day: string;
  outcome: OpportunityOutcome;
  /** Occurrence keys of that day */
  keys: string[];
}

export interface GoalPeriodEvaluation extends CountGoalEvaluation {
  period: GoalPeriod;
  /** The period ended (its result is final) */
  closed: boolean;
  days: GoalPeriodDay[];
}

/** End of the local day of an occurrence (all-day: its end): until then an unmarked occurrence is pending */
function getDayEnd(rule: RecurrenceRule, o: Occurrence): Date {
  if (o.allDay && o.end) return o.end;
  return convertLocalToInstant(addLocalDays(getLocalMidnight(convertInstantToLocal(o.start, rule.zone)), 1), rule.zone);
}

const RANK: Readonly<Record<OpportunityOutcome, number>> = { success: 3, pending: 2, failure: 1, cancelled: 0 };

/**
 * Evaluates a goal in one period: the occurrences whose effective start is in [start, end), one
 * opportunity per local date (daily quota), with the results recorded so far.
 */
export function evaluateGoalPeriod(rule: RecurrenceRule, goal: CountGoalRule, results: OccurrenceResults, period: GoalPeriod, now: Date): GoalPeriodEvaluation {
  const occs = expandOccurrences(rule, period.start, period.end).occurrences;
  const byDay = new Map<string, GoalPeriodDay>();
  for (const o of occs) {
    const r = getOccurrenceResult(results, o.key);
    let outcome: OpportunityOutcome;
    if (r.status === 'done') outcome = 'success';
    else if (r.status === 'failed') outcome = 'failure';
    else if (r.status === 'cancelled') outcome = 'cancelled';
    else outcome = now.getTime() >= Math.min(getDayEnd(rule, o).getTime(), period.end.getTime()) ? 'failure' : 'pending';
    const day = getLocalDateKey(o.start, rule.zone);
    const prev = byDay.get(day);
    if (!prev) byDay.set(day, { day, outcome, keys: [o.key] });
    else {
      prev.keys.push(o.key);
      if (RANK[outcome] > RANK[prev.outcome]) prev.outcome = outcome;
    }
  }
  const days = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  const counted = days.filter((d) => d.outcome !== 'cancelled').length;
  const m = goal.of === null ? counted : Math.min(goal.of, counted);
  const evaluation = evaluateCountGoal({ n: goal.successes, m, opportunities: days.map((d) => ({ key: d.day, outcome: d.outcome })) });
  return { ...evaluation, period, closed: now.getTime() >= period.end.getTime(), days };
}

export interface GoalPeriodResult {
  periodKey: string;
  status: 'achieved' | 'failed';
  successes: number;
  opportunities: number;
  /** End of the period (ISO): when the result became final */
  closedAt: string;
}

/** The final result of a period, only once it ended (null while it is open) */
export function closeGoalPeriod(rule: RecurrenceRule, goal: CountGoalRule, results: OccurrenceResults, period: GoalPeriod, now: Date): GoalPeriodResult | null {
  if (now.getTime() < period.end.getTime()) return null;
  const e = evaluateGoalPeriod(rule, goal, results, period, now);
  return { periodKey: period.key, status: e.status === 'achieved' ? 'achieved' : 'failed', successes: e.successes, opportunities: e.m, closedAt: period.end.toISOString() };
}
