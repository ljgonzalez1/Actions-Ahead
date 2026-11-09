import { BUSINESS_DAY_SEARCH_LIMIT, DAY_MS, DEFAULT_WORKDAYS, HOUR_MS, MINUTE_MS } from '@plan/config';
import type { DateExpr, DateField, DateOffset, Duration, StateMap, Timing } from './model.ts';

/** A resolved date. `dateOnly` = it stands for a whole day in local time. */
export interface ResolvedDate {
  date: Date;
  dateOnly: boolean;
}

/** "2026-11-27" or "2026-11-10T09:50[:ss]" (local time) or ISO with a zone */
export function parseLocal(input: string): ResolvedDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(input.trim());
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0));
    if (Number.isNaN(date.getTime())) return null;
    return { date, dateOnly: h === undefined };
  }
  const t = Date.parse(input);
  if (Number.isNaN(t)) return null;
  return { date: new Date(t), dateOnly: false };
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

/** Has it passed? (whole days expire when the day ends) */
export function isPast(d: ResolvedDate, now: Date): boolean {
  return now.getTime() > (d.dateOnly ? endOfDay(d.date) : d.date).getTime();
}

/** Has it arrived? (whole days arrive when the day starts) */
export function hasArrived(d: ResolvedDate, now: Date): boolean {
  return now.getTime() >= (d.dateOnly ? startOfDay(d.date) : d.date).getTime();
}

/** Calendar days until the date (negative = past) */
export function daysUntil(d: ResolvedDate, now: Date): number {
  return Math.round((startOfDay(d.date).getTime() - startOfDay(now).getTime()) / DAY_MS);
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

export function applyOffset(r: ResolvedDate, o: DateOffset, cal: Calendar): ResolvedDate {
  const d = new Date(r.date);
  switch (o.unit) {
    case 'min':
      return { date: new Date(d.getTime() + o.n * MINUTE_MS), dateOnly: false };
    case 'h':
      return { date: new Date(d.getTime() + o.n * HOUR_MS), dateOnly: false };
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

/* ───────────── Resolving expressions ───────────── */

export interface DatePlanView {
  nodes: Readonly<Record<string, { timing: Timing } | undefined>>;
  start: string | null;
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
  const start = plan.start ? parseLocal(plan.start) : null;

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
        out = rec?.value ? parseLocal(rec.value) : null;
        break;
      case 'done': {
        out = rec?.doneAt ? parseLocal(rec.doneAt) : (autoDone.get(id) ?? null);
        // Without an evaluation (static checks), a step with «auto_complete» is taken as done on that
        // date once it arrived. In an evaluation only the steps that really completed by themselves
        // have it (APP_ESPERAS_AUTO: never one whose requirements are not met).
        if (!out && t?.auto && !opts.evaluated) {
          const a = resolve(t.auto);
          out = a && now.getTime() >= (a.dateOnly ? startOfDay(a.date) : a.date).getTime() ? a : null;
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
    let base: ResolvedDate | null;
    switch (e.base.type) {
      case 'abs':
        base = parseLocal(e.base.iso);
        break;
      case 'today':
        base = { date: startOfDay(now), dateOnly: true };
        break;
      case 'start':
        base = start;
        break;
      case 'ref':
        base = field(e.base.id, e.base.field);
        break;
    }
    if (!base) return null;
    // Counting days, weeks or months from ANOTHER step's date gives a whole day (no time):
    // «C2 + 8 bd» is a day, not «that day at 11:30». To keep the time, add hours («C2 + 24 h»).
    // An absolute date with a time keeps it («2026-11-28 10:00 + 7 d»).
    if (e.base.type === 'ref' && !base.dateOnly && e.offsets.length && e.offsets.every((o) => o.unit !== 'h' && o.unit !== 'min')) {
      base = { date: startOfDay(base.date), dateOnly: true };
    }
    return e.offsets.reduce((acc, o) => applyOffset(acc, o, calendar), base);
  };

  const setDone = (id: string, at: ResolvedDate): void => {
    autoDone.set(id, at);
    memo.set(`${id}.done`, at);
  };

  return { resolve, field, setDone, calendar };
}
