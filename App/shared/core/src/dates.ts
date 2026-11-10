import { BUSINESS_DAY_SEARCH_LIMIT, DAY_MS, DEFAULT_WORKDAYS, HOUR_MS, MINUTE_MS } from '@plan/config';
import { instantAt, wallAt, wallDate } from './timeZone.ts';
import type { DateExpr, DateField, DateOffset, Duration, StateMap, Timing } from './model.ts';

/** A resolved date. `dateOnly` = it stands for a whole day in local time. */
export interface ResolvedDate {
  date: Date;
  dateOnly: boolean;
  zone?: string;
}

/** "2026-11-27" or "2026-11-10T09:50[:ss]" (local time) or ISO with a zone */
export function parseLocal(input: string, zone?: string): ResolvedDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(input.trim());
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    const fields = [Number(y), Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0)] as const;
    const date = zone ? instantAt(wallDate(...fields), zone) : new Date(...fields);
    if (Number.isNaN(date.getTime())) return null;
    return { date, dateOnly: h === undefined, ...(zone ? { zone } : {}) };
  }
  const t = Date.parse(input);
  if (Number.isNaN(t)) return null;
  return { date: new Date(t), dateOnly: false, ...(zone ? { zone } : {}) };
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

export function addDays(d: Date, days: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + days);
  return r;
}

export function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Display an all-day date on its civil day even when the viewer is in a different zone. */
export function displayDate(value: ResolvedDate): Date {
  if (!value.dateOnly || !value.zone) return value.date;
  const wall = wallAt(value.date, value.zone);
  return new Date(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
}

export const resolvedStartMs = (value: ResolvedDate): number =>
  (value.dateOnly && !value.zone ? startOfDay(value.date) : value.date).getTime();

export function resolvedEndMs(value: ResolvedDate): number {
  if (!value.dateOnly) return value.date.getTime();
  if (!value.zone) return endOfDay(value.date).getTime();
  const wall = wallAt(value.date, value.zone);
  const next = wallDate(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + 1);
  return instantAt(next, value.zone).getTime() - 1;
}

export function isPast(value: ResolvedDate, now: Date): boolean {
  return now.getTime() > resolvedEndMs(value);
}

export function hasArrived(value: ResolvedDate, now: Date): boolean {
  return now.getTime() >= resolvedStartMs(value);
}

export function daysUntil(value: ResolvedDate, now: Date): number {
  if (!value.zone) return Math.round((startOfDay(value.date).getTime() - startOfDay(now).getTime()) / DAY_MS);
  const day = (d: Date) => Math.floor(wallAt(d, value.zone!).getTime() / DAY_MS);
  return day(value.date) - day(now);
}

/** Compares two resolved dates (a whole day = its start) */
export function compareResolved(a: ResolvedDate, b: ResolvedDate): number {
  return a.date.getTime() - b.date.getTime();
}

/** ISO weekday: 1 = Monday … 7 = Sunday */
export function isoWeekday(d: Date): number {
  return ((d.getDay() + 6) % 7) + 1;
}

/* ───────────── Calendar ───────────── */

export interface Calendar {
  workdays: ReadonlySet<number>;
  holidays: ReadonlySet<string>;
}

export function makeCalendar(workdays: readonly number[], holidays: readonly string[]): Calendar {
  return { workdays: new Set(workdays.length ? workdays : DEFAULT_WORKDAYS), holidays: new Set(holidays) };
}

export function isBusinessDay(d: Date, cal: Calendar): boolean {
  return cal.workdays.has(isoWeekday(d)) && !cal.holidays.has(toISODate(d));
}

export function addBusinessDays(d: Date, n: number, cal: Calendar): Date {
  const step = n < 0 ? -1 : 1;
  let left = Math.abs(n);
  let cur = new Date(d);
  let guard = 0;
  while (left > 0 && guard++ < BUSINESS_DAY_SEARCH_LIMIT) {
    cur = addDays(cur, step);
    if (isBusinessDay(cur, cal)) left--;
  }
  return cur;
}

function applyCalendarOffset(r: ResolvedDate & { zone: string }, o: DateOffset, cal: Calendar): ResolvedDate {
  const wall = wallAt(r.date, r.zone);
  if (o.unit === 'mo' || o.unit === 'y') {
    const day = wall.getUTCDate();
    wall.setUTCDate(1);
    wall.setUTCMonth(wall.getUTCMonth() + o.n * (o.unit === 'y' ? 12 : 1));
    const last = wallDate(wall.getUTCFullYear(), wall.getUTCMonth() + 1, 0).getUTCDate();
    wall.setUTCDate(Math.min(day, last));
  } else if (o.unit === 'bd') {
    const step = o.n < 0 ? -1 : 1;
    let left = Math.abs(o.n);
    for (let days = 0; left > 0 && days < BUSINESS_DAY_SEARCH_LIMIT; days++) {
      wall.setUTCDate(wall.getUTCDate() + step);
      if (cal.workdays.has(((wall.getUTCDay() + 6) % 7) + 1) && !cal.holidays.has(wall.toISOString().slice(0, 10))) left--;
    }
  } else {
    wall.setUTCDate(wall.getUTCDate() + o.n * (o.unit === 'w' ? 7 : 1));
  }
  return { ...r, date: instantAt(wall, r.zone) };
}

export function applyOffset(r: ResolvedDate, o: DateOffset, cal: Calendar): ResolvedDate {
  const d = new Date(r.date);
  if (r.zone && o.unit !== 'min' && o.unit !== 'h') return applyCalendarOffset({ ...r, zone: r.zone }, o, cal);
  switch (o.unit) {
    case 'min':
      return { ...r, date: new Date(d.getTime() + o.n * MINUTE_MS), dateOnly: false };
    case 'h':
      return { ...r, date: new Date(d.getTime() + o.n * HOUR_MS), dateOnly: false };
    case 'd':
      return { date: addDays(d, o.n), dateOnly: r.dateOnly };
    case 'bd':
      return { date: addBusinessDays(d, o.n, cal), dateOnly: r.dateOnly };
    case 'w':
      return { date: addDays(d, o.n * 7), dateOnly: r.dateOnly };
    case 'mo': {
      const day = d.getDate();
      const t = new Date(d);
      t.setDate(1);
      t.setMonth(t.getMonth() + o.n);
      const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
      t.setDate(Math.min(day, last));
      return { date: t, dateOnly: r.dateOnly };
    }
    case 'y': {
      const t = new Date(d);
      t.setFullYear(t.getFullYear() + o.n);
      return { date: t, dateOnly: r.dateOnly };
    }
  }
}

export function addDuration(r: ResolvedDate, dur: Duration, cal: Calendar): ResolvedDate {
  return dur.offsets.reduce((acc, o) => applyOffset(acc, o, cal), r);
}

function wholeDay(value: ResolvedDate): ResolvedDate {
  if (!value.zone) return { date: startOfDay(value.date), dateOnly: true };
  const wall = wallAt(value.date, value.zone);
  const midnight = wallDate(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
  return { ...value, date: instantAt(midnight, value.zone), dateOnly: true };
}

/* ───────────── Resolving expressions ───────────── */

export interface DatePlanView {
  nodes: Readonly<Record<string, { timing: Timing } | undefined>>;
  start: string | null;
  timezone?: string;
  workdays: readonly number[];
  holidays: readonly string[];
}

export interface DateResolver {
  resolve(e: DateExpr | null | undefined): ResolvedDate | null;
  field(id: string, field: DateField): ResolvedDate | null;
  /**
   * The evaluation found that a step completed by itself at `at` (a wait whose time came with its
   * requirements met): its «done» date from now on. Before that, an automatic step has no done date.
   */
  setDone(id: string, at: ResolvedDate): void;
  calendar: Calendar;
}

/**
 * Creates a date resolver for a state and an instant.
 * Empty `state` = static resolution (no entered values nor completion dates).
 */
export function createDateResolver(plan: DatePlanView, state: StateMap, now: Date, opts: { evaluated?: boolean } = {}): DateResolver {
  const calendar = makeCalendar(plan.workdays, plan.holidays);
  const memo = new Map<string, ResolvedDate | null>();
  /** Done dates of steps that completed by themselves (set by the evaluation) */
  const autoDone = new Map<string, ResolvedDate>();
  const stack = new Set<string>();
  const start = plan.start ? parseLocal(plan.start, plan.timezone) : null;

  const field = (id: string, f: DateField): ResolvedDate | null => {
    const key = `${id}.${f}`;
    if (memo.has(key)) return memo.get(key) ?? null;
    if (stack.has(key)) return null; // a cycle: the validator reports it
    stack.add(key);
    let out: ResolvedDate | null = null;
    const rec = state[id];
    const t = plan.nodes[id]?.timing;
    switch (f) {
      case 'value':
        out = rec?.value ? parseLocal(rec.value, plan.timezone) : null;
        break;
      case 'done': {
        if (rec?.phase === 'cancelled' || rec?.phase === 'failed' || rec?.timerPaused) break;
        out = rec?.doneAt ? parseLocal(rec.doneAt, plan.timezone) : (autoDone.get(id) ?? null);
        // Without an evaluation (static checks), a step with «auto_complete» is taken as done on that
        // date once it arrived. In an evaluation only the steps that really completed by themselves
        // have it (APP_ESPERAS_AUTO: never one whose requirements are not met).
        if (!out && t?.auto && !opts.evaluated) {
          const a = resolve(t.auto);
          out = a && hasArrived(a, now) ? a : null;
        }
        break;
      }
      case 'date':
        out = resolve(t?.date);
        break;
      case 'end': {
        // End of the range; without a range: date + duration; without either: the date
        out = resolve(t?.dateEnd);
        if (!out) {
          const d = resolve(t?.date);
          out = d && t?.duration ? addDuration(d, t.duration, calendar) : d;
        }
        break;
      }
      case 'notBefore':
        out = resolve(t?.notBefore);
        break;
      case 'due':
        out = resolve(t?.due);
        break;
      case 'deadline':
        out = resolve(t?.hard);
        break;
      case 'auto':
        out = resolve(t?.auto);
        break;
    }
    stack.delete(key);
    memo.set(key, out);
    return out;
  };

  const resolve = (e: DateExpr | null | undefined): ResolvedDate | null => {
    if (!e) return null;
    if (e.type === 'first') {
      for (const item of e.items) {
        const r = resolve(item);
        if (r) return r;
      }
      return null;
    }
    const zone = e.zone ?? plan.timezone;
    let base: ResolvedDate | null;
    switch (e.base.type) {
      case 'abs':
        base = parseLocal(e.base.iso, zone);
        break;
      case 'today':
        base = wholeDay({ date: now, dateOnly: false, zone });
        break;
      case 'start':
        base = start;
        break;
      case 'ref':
        base = field(e.base.id, e.base.field);
        break;
    }
    if (!base) return null;
    if (zone && zone !== base.zone) {
      base = base.dateOnly ? parseLocal(toISODate(displayDate(base)), zone) : { ...base, zone };
      if (!base) return null;
    }
    // Counting days, weeks or months from ANOTHER step's date gives a whole day (no time):
    // «C2 + 8 bd» is a day, not «that day at 11:30». To keep the time, add hours («C2 + 24 h»).
    // An absolute date with a time keeps it («2026-11-28 10:00 + 7 d»).
    if (e.base.type === 'ref' && !base.dateOnly && e.offsets.length && e.offsets.every((o) => o.unit !== 'h' && o.unit !== 'min')) {
      base = wholeDay(base);
    }
    for (const offset of e.offsets) {
      base = applyOffset(base, offset, calendar);
      if (!Number.isFinite(base.date.getTime())) return null;
    }
    return base;
  };

  const setDone = (id: string, at: ResolvedDate): void => {
    autoDone.set(id, at);
    memo.set(`${id}.done`, at);
  };

  return { resolve, field, setDone, calendar };
}
