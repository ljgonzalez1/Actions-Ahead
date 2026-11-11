import { CALENDAR_NAV, CALENDAR_UI } from '@plan/config';
import { addDays, startOfDay, startOfWeek, toISODate } from '@plan/core';

/**
 * Date arithmetic of the calendar (section 4, AP2_REC_CALENDARIO, AP2_CALENDARIO_NODO): pure and in
 * the calendar of the device (local days), never in milliseconds of a fixed day length, so it holds
 * across months, years and daylight-saving changes, and never depends on the month of the server.
 *
 * The calendar can show any month — the past and as far in the future as a date goes — whether it has
 * events or not; the intervals it asks the plan for are half-open [from, to).
 */

export type CalendarView = 'month' | 'week' | 'list';

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH = /^(\d{4})-(\d{2})$/;
/** Years a date field can name (the input of a date in a browser goes up to 9999) */
const YEAR_MIN = 1900;
const YEAR_MAX = 9999;
const DAYS_PER_WEEK = 7;
/** A month grid shows at most six weeks */
const GRID_WEEKS = 6;
const MINUTES_PER_DAY = 1440;
const MINUTES_PER_HOUR = 60;

/** «YYYY-MM-DD» → the local day (null: not a real date, e.g. 2026-02-30) */
export function parseIsoDay(value: string): Date | null {
  const m = ISO_DAY.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  if (y < YEAR_MIN || y > YEAR_MAX) return null;
  const date = new Date(y, mo, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo || date.getDate() !== d) return null;
  return date;
}

/** «YYYY-MM» or «YYYY-MM-DD» (what the jump controls give) → the day to show; null when invalid */
export function parseJump(value: string): Date | null {
  const v = value.trim();
  const month = ISO_MONTH.exec(v);
  if (month) {
    const y = Number(month[1]);
    const mo = Number(month[2]) - 1;
    if (y < YEAR_MIN || y > YEAR_MAX || mo < 0 || mo > 11) return null;
    return new Date(y, mo, 1);
  }
  return parseIsoDay(v);
}

/** «YYYY-MM» of a day (the value of a month input) */
export const toIsoMonth = (d: Date): string => `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}`;

/** The first day of the month `n` months after the one of `d` (December + 1 = January of the next year) */
export function shiftMonth(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

/** The same day `n` months later, clamped to the length of that month (31 Jan + 1 → 28/29 Feb) */
export function shiftMonthKeepDay(d: Date, n: number): Date {
  const first = shiftMonth(d, n);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last));
}

/** Where «previous» / «next» go from `cursor` in a view */
export function stepCursor(view: CalendarView, cursor: Date, dir: -1 | 1): Date {
  if (view === 'month') return shiftMonth(cursor, dir);
  if (view === 'week') return addDays(startOfDay(cursor), dir * DAYS_PER_WEEK);
  return addDays(startOfDay(cursor), dir * CALENDAR_UI.listDays);
}

/** Days shown before the cursor in the list view */
export const LIST_BEFORE_DAYS = 7;

/**
 * The interval [from, to) a view shows for a cursor: the six weeks of the month grid (from the first
 * day of the week that contains the 1st), the seven days of the week, or the days of the list.
 */
export function visibleRange(view: CalendarView, cursor: Date, weekStart: number): { from: Date; to: Date } {
  if (view === 'month') {
    const from = startOfWeek(new Date(cursor.getFullYear(), cursor.getMonth(), 1), weekStart);
    return { from, to: addDays(from, GRID_WEEKS * DAYS_PER_WEEK) };
  }
  if (view === 'week') {
    const from = startOfWeek(cursor, weekStart);
    return { from, to: addDays(from, DAYS_PER_WEEK) };
  }
  const from = addDays(startOfDay(cursor), -LIST_BEFORE_DAYS);
  return { from, to: addDays(from, CALENDAR_UI.listDays) };
}

/** The interval worked out ahead: the visible one plus the neighbouring months (a quick «next» is instant) */
export function prefetchRange(view: CalendarView, cursor: Date, weekStart: number): { from: Date; to: Date } {
  const r = visibleRange(view, cursor, weekStart);
  const n = CALENDAR_NAV.prefetchMonths;
  return { from: shiftMonth(r.from, -n), to: shiftMonth(r.to, n + 1) };
}

/** The local days of [from, to) as «YYYY-MM-DD» (23 or 25 h days of a DST change are one day each) */
export function daysOf(from: Date, to: Date): string[] {
  const out: string[] = [];
  for (let d = startOfDay(from); d.getTime() < to.getTime(); d = addDays(d, 1)) out.push(toISODate(d));
  return out;
}

/* ───────────── «Crear evento»: what a cell or an hour slot proposes ───────────── */

export interface SlotProposal {
  /** Local day of the start */
  date: string;
  /** «HH:MM» of the start (null: an all-day event) */
  time: string | null;
  /** Minutes (null: all day) */
  durationMin: number | null;
  /** Local day of the end (another day when the slot crosses midnight) */
  endDate: string;
  endTime: string | null;
}

const hhmm = (minutes: number): string => `${String(Math.floor(minutes / MINUTES_PER_HOUR)).padStart(2, '0')}:${String(minutes % MINUTES_PER_HOUR).padStart(2, '0')}`;

/** A day of the month view: an all-day event on that local day */
export function proposeDay(iso: string): SlotProposal | null {
  if (!parseIsoDay(iso)) return null;
  return { date: iso, time: null, durationMin: null, endDate: iso, endTime: null };
}

/**
 * An hour slot of the week view (`startMin` minutes after midnight, `durationMin` long): the end may
 * fall on the next day (23:00 + 90 min → 00:30 of the next day). Wall-clock times are kept as they
 * are written (a time skipped by a DST change is resolved by the plan's rule, never here).
 */
export function proposeSlot(iso: string, startMin: number, durationMin: number = CALENDAR_NAV.slotMinutes): SlotProposal | null {
  const day = parseIsoDay(iso);
  if (!day || !Number.isInteger(startMin) || startMin < 0 || startMin >= MINUTES_PER_DAY || !Number.isInteger(durationMin) || durationMin <= 0) return null;
  const endTotal = startMin + durationMin;
  const endDay = addDays(day, Math.floor(endTotal / MINUTES_PER_DAY));
  return { date: iso, time: hhmm(startMin), durationMin, endDate: toISODate(endDay), endTime: hhmm(endTotal % MINUTES_PER_DAY) };
}

/** «HH:MM» → minutes after midnight (null when invalid) */
export function parseTime(value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * MINUTES_PER_HOUR + mi : null;
}

/** The zone the device writes local times in (shown in the form; step dates are local to the device) */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
