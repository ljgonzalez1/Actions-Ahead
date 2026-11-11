import { DAY_MS, MINUTE_MS, SECOND_MS } from '@plan/config';

/**
 * Time-zone arithmetic for recurrences (AP2_REC_MODELO) with nothing but `Intl.DateTimeFormat`:
 * no dependency and no use of the process time zone, so the browser, the API and the workers
 * produce the same instants whatever zone the machine runs in.
 *
 * A `LocalDateTime` is a wall-clock reading in some IANA zone («2026-11-02 07:00 in
 * America/Santiago»). Converting it to an instant follows a fixed DST policy, the one of RFC 5545
 * and of Temporal's `disambiguation: 'compatible'`:
 *   · a local time that does not exist (inside a spring-forward gap) is shifted FORWARD by the
 *     length of the gap (00:30 on a night that jumps from 00:00 to 01:00 becomes 01:30);
 *   · a local time that happens twice (inside a fall-back overlap) is the EARLIER instant (the one
 *     with the offset in force before the change).
 * Calendar arithmetic on local dates (adding days or months, weekdays) is done on the wall-clock
 * fields only, so «every day at 07:00» stays at 07:00 local across DST changes.
 */

export interface LocalDateTime {
  year: number;
  /** 1 … 12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second?: number;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
const pad4 = (n: number): string => String(n).padStart(4, '0');

const formatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', era: 'short' });
    formatters.set(zone, f);
  }
  return f;
}

/** The zone is a valid IANA name (or «UTC») known by this runtime */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone.trim() || zone.length > 64) return false;
  try {
    getFormatter(zone);
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock reading of an instant in a zone */
export function convertInstantToLocal(date: Date, zone: string): LocalDateTime {
  const parts = getFormatter(zone).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const era = parts.find((p) => p.type === 'era')?.value ?? 'AD';
  const year = era === 'BC' || era === 'B' ? 1 - get('year') : get('year');
  return { year, month: get('month'), day: get('day'), hour: get('hour') % 24, minute: get('minute'), second: get('second') };
}

/** The wall-clock fields read as if they were UTC (a pure number to do arithmetic on local readings) */
export function getLocalEpochMs(local: LocalDateTime): number {
  const d = new Date(0);
  d.setUTCFullYear(local.year, local.month - 1, local.day);
  d.setUTCHours(local.hour, local.minute, local.second ?? 0, 0);
  return d.getTime();
}

/** Inverse of getLocalEpochMs */
export function readLocalEpochMs(ms: number): LocalDateTime {
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
}

/** Offset of the zone at an instant, in ms (local − UTC), to the second */
export function getZoneOffsetMs(instantMs: number, zone: string): number {
  const whole = Math.floor(instantMs / SECOND_MS) * SECOND_MS;
  return getLocalEpochMs(convertInstantToLocal(new Date(whole), zone)) - whole;
}

/**
 * Instant of a wall-clock reading in a zone, with the DST policy of the module comment:
 * a time inside a gap moves forward by the gap; a repeated time takes the earlier instant.
 */
export function convertLocalToInstant(local: LocalDateTime, zone: string): Date {
  const wall = getLocalEpochMs(local);
  // Offsets far enough on both sides of a possible change (zones change at most once in a day)
  const before = getZoneOffsetMs(wall - DAY_MS, zone);
  const after = getZoneOffsetMs(wall + DAY_MS, zone);
  const candidates = [wall - before, wall - after].filter((t, i, all) => all.indexOf(t) === i && getZoneOffsetMs(t, zone) === wall - t);
  if (candidates.length) return new Date(Math.min(...candidates));
  // Inside a gap: the offset in force before the change gives the reading shifted forward by the gap
  return new Date(wall - before);
}

/** Whether a local reading exists exactly once, twice (overlap) or never (gap) in the zone */
export function describeLocalTime(local: LocalDateTime, zone: string): 'unique' | 'repeated' | 'skipped' {
  const wall = getLocalEpochMs(local);
  const offsets = new Set([getZoneOffsetMs(wall - DAY_MS, zone), getZoneOffsetMs(wall + DAY_MS, zone)]);
  const valid = [...offsets].filter((o) => getZoneOffsetMs(wall - o, zone) === o);
  return valid.length === 0 ? 'skipped' : valid.length === 1 ? 'unique' : 'repeated';
}

/** Reads «YYYY-MM-DD», «YYYY-MM-DD HH:mm» or «YYYY-MM-DDTHH:mm» (seconds allowed, ignored when 0) */
export function readLocalDateTime(text: unknown): { local: LocalDateTime; dateOnly: boolean } | null {
  if (typeof text !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const local: LocalDateTime = { year: Number(y), month: Number(mo), day: Number(d), hour: Number(h ?? 0), minute: Number(mi ?? 0), second: Number(s ?? 0) };
  if (local.month < 1 || local.month > 12 || local.day < 1 || local.day > getDaysInMonth(local.year, local.month)) return null;
  if (local.hour > 23 || local.minute > 59 || (local.second ?? 0) > 59) return null;
  return { local, dateOnly: h === undefined };
}

/** Canonical text of a local reading: «YYYY-MM-DD» (dateOnly) or «YYYY-MM-DDTHH:mm» */
export function formatLocalDateTime(local: LocalDateTime, dateOnly = false): string {
  const date = `${pad4(local.year)}-${pad2(local.month)}-${pad2(local.day)}`;
  return dateOnly ? date : `${date}T${pad2(local.hour)}:${pad2(local.minute)}`;
}

/** Local date («YYYY-MM-DD») of an instant in a zone */
export function getLocalDateKey(date: Date, zone: string): string {
  return formatLocalDateTime(convertInstantToLocal(date, zone), true);
}

/* ───────────── Local calendar arithmetic (wall-clock fields only) ───────────── */

export function getDaysInMonth(year: number, month: number): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month, 0);
  return d.getUTCDate();
}

/** Same time of day, `days` local days later (or earlier) */
export function addLocalDays(local: LocalDateTime, days: number): LocalDateTime {
  const r = readLocalEpochMs(getLocalEpochMs(local) + days * DAY_MS);
  return { ...r, hour: local.hour, minute: local.minute, second: local.second ?? 0 };
}

/** Same day of the month `months` later, clamped to the last day of the target month (Jan 31 + 1 mo = Feb 28/29) */
export function addLocalMonths(local: LocalDateTime, months: number): LocalDateTime {
  const index = local.year * 12 + (local.month - 1) + months;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return { ...local, year, month, day: Math.min(local.day, getDaysInMonth(year, month)) };
}

/** ISO weekday of a local date: 1 = Monday … 7 = Sunday */
export function getIsoWeekday(local: LocalDateTime): number {
  const dow = new Date(getLocalEpochMs({ ...local, hour: 0, minute: 0, second: 0 })).getUTCDay();
  return ((dow + 6) % 7) + 1;
}

/** Whole local days from `a` to `b` (dates only; negative when b is before a) */
export function countLocalDaysBetween(a: LocalDateTime, b: LocalDateTime): number {
  const da = getLocalEpochMs({ ...a, hour: 0, minute: 0, second: 0 });
  const db = getLocalEpochMs({ ...b, hour: 0, minute: 0, second: 0 });
  return Math.round((db - da) / DAY_MS);
}

/** The local date at 00:00 */
export function getLocalMidnight(local: LocalDateTime): LocalDateTime {
  return { year: local.year, month: local.month, day: local.day, hour: 0, minute: 0, second: 0 };
}

/** Monday 00:00 of the ISO week of a local date */
export function getLocalWeekStart(local: LocalDateTime): LocalDateTime {
  return addLocalDays(getLocalMidnight(local), 1 - getIsoWeekday(local));
}

/** Months from the month of `a` to the month of `b` */
export function countLocalMonthsBetween(a: LocalDateTime, b: LocalDateTime): number {
  return (b.year - a.year) * 12 + (b.month - a.month);
}

/** Compares two local readings (negative: a before b) */
export function compareLocal(a: LocalDateTime, b: LocalDateTime): number {
  return getLocalEpochMs(a) - getLocalEpochMs(b);
}

/** Minutes as ms (helper for durations) */
export const minutesToMs = (minutes: number): number => minutes * MINUTE_MS;
