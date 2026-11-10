import { DAY_MS, HOUR_MS, MINUTE_MS } from '@plan/config';
import { daysUntil, displayDate, type ResolvedDate } from '@plan/core';
import { fmt, t } from '../i18n/index.ts';

/** Dates and times in the current language */

const TWO_DAYS_H = 48;

/** «20 Nov» or «20 Nov, 09:50» (compact: diagram chips, lists) */
export function short(d: ResolvedDate | null | undefined): string {
  if (!d) return '';
  const f = fmt();
  const date = displayDate(d);
  return d.dateOnly ? f.date(date) : `${f.date(date)}, ${f.time(date)}`;
}

/** «Wed 20 Nov 2026, 09:50» */
export function full(d: ResolvedDate | Date): string {
  const f = fmt();
  const date = d instanceof Date ? d : displayDate(d);
  return d instanceof Date || d.dateOnly ? f.day(date) : `${f.day(date)}, ${f.time(date)}`;
}

/** First letter in upper case («noviembre de 2026» → «Noviembre de 2026») */
export const cap = (s: string): string => (s ? s.charAt(0).toLocaleUpperCase(fmt().tag) + s.slice(1) : s);

export const monthName = (year: number, month: number): string => cap(fmt().month(year, month));
export const time = (d: Date): string => fmt().time(d);

export function dayTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : fmt().dateTime(new Date(ms));
}

/** «today», «tomorrow», «in 3 days», «2 days ago» */
export function relDays(d: ResolvedDate, now: Date): string {
  return fmt().relative(daysUntil(d, now) * DAY_MS);
}

export function relTime(iso: string, now: Date): string {
  return fmt().relative(Date.parse(iso) - now.getTime());
}

/** «in 5 h», «in 2 d» (risks and failures) */
export function untilShort(target: Date, now: Date): string {
  const m = t().chips;
  const ms = target.getTime() - now.getTime();
  if (ms <= 0) return m.now;
  if (ms < HOUR_MS) return m.inMinutes({ n: Math.max(1, Math.round(ms / MINUTE_MS)) });
  if (ms < TWO_DAYS_H * HOUR_MS) return m.inHours({ n: Math.round(ms / HOUR_MS) });
  return m.inDays({ n: Math.round(ms / DAY_MS) });
}

const PERCENT = 100;
export const pct = (done: number, total: number): number => (total ? Math.round((done / total) * PERCENT) : 0);

/** Local «YYYY-MM-DDTHH:MM» (inputs of type datetime-local) */
export function isoLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
