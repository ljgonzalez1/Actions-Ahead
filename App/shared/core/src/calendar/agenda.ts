import { classifyEvent, type EventStatus } from '../engine/eventStatus.ts';
import { DAY_MS, type CalendarGroup } from '@plan/config';
import { addDays, displayDate, endOfDay, resolvedEndMs, resolvedStartMs, startOfDay, toISODate } from '../dates.ts';
import type { CompiledPlan, PlanNode } from '../model.ts';
import type { Evaluation, NodeEval, NodeStatus } from '../engine/evaluate.ts';
import type { TimelineEntry, TimelineEntryKind } from '../engine/timeline.ts';

/**
 * Calendar: the dates of the plan in a month grid (in the style of a Gantt chart): ranges are
 * bars across the days; single dates go in the cell of their day. Small screens use the list by
 * days (`agendaDays`) or the week strip (`agendaWeek`).
 */

const DAYS_PER_WEEK = 7;
/** A month grid never needs more than 6 rows of weeks */
const MAX_WEEKS = 6;
/** With fewer weeks the grid is complete when the next row starts in another month */
const MIN_WEEKS = 5;

export interface AgendaEvent {
  key: string;
  node: string | null;
  lane: string | null;
  /** Lines the step is shared with (their colors are shown too) */
  shared: string[];
  label: string;
  kind: TimelineEntryKind;
  start: Date;
  /** Last day (inclusive) */
  end: Date;
  allDay: boolean;
  status: NodeStatus | null;
  /** Has requirements (depends on other steps) */
  hasDeps: boolean;
  /** Pending requirements */
  waitingOn: string[];
  upcoming: boolean;
  risky: boolean;
  impossible: boolean;
  /** Active blocking controller summaries, navigable through the event detail. */
  blockInfo: string[];
  /** Group of the visibility filters (null: no state of its own, always shown) */
  group: CalendarGroup | null;
  eventStatus?: EventStatus;
}

export interface AgendaBar {
  event: AgendaEvent;
  /** Column (0 = first day of the week) and number of days it takes in the week */
  col: number;
  span: number;
  row: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

export interface AgendaDay {
  date: Date;
  iso: string;
  inMonth: boolean;
  today: boolean;
  events: AgendaEvent[];
}

export interface AgendaWeek {
  days: AgendaDay[];
  bars: AgendaBar[];
  barRows: number;
}

export interface AgendaMonth {
  year: number;
  month: number;
  weeks: AgendaWeek[];
}

const dayIndex = (d: Date): number => Math.round(startOfDay(d).getTime() / DAY_MS);

/** Kinds of dates that are due on their day: once it ends, a step still pending is overdue there */
const DUE_KINDS: ReadonlySet<TimelineEntryKind> = new Set(['task', 'soft-deadline', 'deadline', 'expected']);

/**
 * The group of an event for the visibility filters of the calendar, from the real states of the
 * plan; the first that applies wins, so every event is in exactly one:
 *   done → cancelled (its line, or what it led to) → failed (its deadline or its date passed, or a
 *   requirement failed) → blocked for good (another option of a decision was chosen, or nothing
 *   after it can happen any more: it will not be done) → overdue (the date of the event passed,
 *   or the step is overdue or late, by the clock and time zone of the device) → in progress (a
 *   range that started and has not ended) → pending (available, waiting for requirements that may
 *   still be met, or blocked by hand: all of these can still happen).
 * Context dates of the plan and notes have no state: null (always shown).
 */
export function eventGroup(e: { kind: TimelineEntryKind; start: Date; end: Date; allDay: boolean; bounds?: [number, number] }, node: PlanNode | undefined, ne: NodeEval | undefined, now: Date): CalendarGroup | null {
  if (!node || !ne || node.kind === 'note' || ne.status === 'info') return null;
  if (ne.done) return 'done';
  if (ne.status === 'cancelled' || ne.excludedBy === 'cancel') return 'cancelled';
  if (ne.status === 'failed') return 'failed';
  if (ne.status === 'excluded') return 'blocked';
  if (ne.record.phase === 'doing' && ne.status === 'available') return 'active';
  const t = now.getTime();
  const last = e.bounds?.[1] ?? (e.allDay ? endOfDay(e.end) : e.end).getTime();
  if ((DUE_KINDS.has(e.kind) && last < t) || ne.timing.overdue || ne.timing.late) return 'overdue';
  const first = e.bounds?.[0] ?? (e.allDay ? startOfDay(e.start) : e.start).getTime();
  if (last > first && first <= t && t <= last && (e.allDay ? dayIndex(e.end) > dayIndex(e.start) : true)) return 'active';
  return 'pending';
}

function toEvents(entries: TimelineEntry[], plan: CompiledPlan, ev: Evaluation): AgendaEvent[] {
  return entries.map((e) => {
    const node = e.node ? plan.nodes[e.node] : undefined;
    const ne = e.node ? ev.nodes[e.node] : undefined;
    const until = e.until && resolvedStartMs(e.until) > resolvedStartMs(e.date) ? e.until : e.date;
    const start = displayDate(e.date);
    const end = displayDate(until);
    const group = eventGroup({ kind: e.kind, start, end, allDay: e.date.dateOnly, bounds: [resolvedStartMs(e.date), resolvedEndMs(until)] }, node, ne, ev.now);
    return {
      key: e.key,
      node: e.node,
      lane: node?.lane ?? null,
      shared: node?.shared ?? [],
      label: e.label,
      kind: e.kind,
      start,
      end,
      allDay: e.date.dateOnly,
      status: ne?.status ?? null,
      hasDeps: !!node?.req,
      waitingOn: ne?.waitingOn ?? [],
      upcoming: !!ne?.timing.upcoming,
      risky: !!ne?.risk || (ne?.atRiskBy.length ?? 0) > 0,
      impossible: !!ne?.impossible,
      blockInfo: (ne?.blockedBy ?? []).map((source) => source.kind === 'event' ? `${plan.nodes[source.controller]?.title ?? source.controller}${source.reason ? ` · ${source.reason}` : ''}` : `XOR ${source.group ?? ''}: ${plan.nodes[source.controller]?.title ?? source.controller}`),
      group,
      ...(ne && node?.kind !== 'note' ? { eventStatus: classifyEvent(ne) } : {}),
    };
  });
}

const shownEvents = (entries: TimelineEntry[], plan: CompiledPlan, ev: Evaluation, keep?: EventFilter): AgendaEvent[] => {
  const all = toEvents(entries, plan, ev);
  return keep ? all.filter(keep) : all;
};

/** Events of the calendar with their group (to count them, or to offer only the filters that have some) */
export function agendaEvents(entries: TimelineEntry[], plan: CompiledPlan, ev: Evaluation): AgendaEvent[] {
  return toEvents(entries, plan, ev);
}

/** First day of the week that contains `d` (weekStart: 0 = Sunday, 1 = Monday) */
export function startOfWeek(d: Date, weekStart: number): Date {
  const offset = (d.getDay() - weekStart + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  return addDays(startOfDay(d), -offset);
}

/** One week of days with bars for the ranges */
function buildWeek(first: Date, events: AgendaEvent[], today: number, month: number | null): AgendaWeek {
  const days: AgendaDay[] = [];
  for (let i = 0; i < DAYS_PER_WEEK; i++) {
    const d = addDays(first, i);
    days.push({ date: d, iso: toISODate(d), inMonth: month === null || d.getMonth() === month, today: dayIndex(d) === today, events: [] });
  }
  const w0 = dayIndex(first);
  const wLast = w0 + DAYS_PER_WEEK - 1;
  const bars: AgendaBar[] = [];
  const rowsEnd: number[] = [];
  for (const e of events) {
    const s = dayIndex(e.start);
    const t = dayIndex(e.end);
    if (t < w0 || s > wLast) continue;
    if (t > s) {
      const col = Math.max(0, s - w0);
      const last = Math.min(DAYS_PER_WEEK - 1, t - w0);
      let row = rowsEnd.findIndex((end) => end < col);
      if (row < 0) {
        row = rowsEnd.length;
        rowsEnd.push(last);
      } else rowsEnd[row] = last;
      bars.push({ event: e, col, span: last - col + 1, row, continuesBefore: s < w0, continuesAfter: t > wLast });
    } else days[s - w0]?.events.push(e);
  }
  return { days, bars, barRows: rowsEnd.length };
}

/** A whole month (weeks starting on `weekStart`) with bars for the ranges */
/** Which events are shown (the visibility filters of the calendar); every one when absent */
export type EventFilter = (e: AgendaEvent) => boolean;

export function agendaMonth(year: number, month: number, entries: TimelineEntry[], plan: CompiledPlan, ev: Evaluation, weekStart: number, keep?: EventFilter): AgendaMonth {
  const events = shownEvents(entries, plan, ev, keep);
  let cursor = startOfWeek(new Date(year, month, 1), weekStart);
  const today = dayIndex(ev.now);
  const weeks: AgendaWeek[] = [];
  for (let w = 0; w < MAX_WEEKS; w++) {
    weeks.push(buildWeek(cursor, events, today, month));
    cursor = addDays(cursor, DAYS_PER_WEEK);
    if (weeks.length >= MIN_WEEKS && cursor.getMonth() !== month) break;
  }
  return { year, month, weeks };
}

/** One week (the mobile week strip) */
export function agendaWeek(day: Date, entries: TimelineEntry[], plan: CompiledPlan, ev: Evaluation, weekStart: number, keep?: EventFilter): AgendaWeek {
  return buildWeek(startOfWeek(day, weekStart), shownEvents(entries, plan, ev, keep), dayIndex(ev.now), null);
}

export interface AgendaListDay {
  iso: string;
  date: Date;
  today: boolean;
  events: AgendaEvent[];
}

/** List by days (small screens): ranges appear on every day they cover */
export function agendaDays(from: Date, days: number, entries: TimelineEntry[], plan: CompiledPlan, ev: Evaluation, keep?: EventFilter): AgendaListDay[] {
  const events = shownEvents(entries, plan, ev, keep);
  const out: AgendaListDay[] = [];
  const today = dayIndex(ev.now);
  for (let i = 0; i < days; i++) {
    const d = addDays(startOfDay(from), i);
    const k = dayIndex(d);
    const list = events.filter((e) => dayIndex(e.start) <= k && dayIndex(e.end) >= k);
    if (list.length) out.push({ iso: toISODate(d), date: d, today: k === today, events: list });
  }
  return out;
}
