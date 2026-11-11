import { describeLocalTime, getLocalEpochMs, readLocalDateTime, readLocalEpochMs } from '@plan/core';

/**
 * AP2_SLIDER_VISTA, AP2_SLIDER_EDITAR, AP2_SLIDER_SINCRONIZAR: the model of the date and time
 * sliders, apart from any component (the tests drive it directly).
 *
 *  · Values are WALL-CLOCK readings, as the plan writes them («2026-11-10 17:30»): whole days for
 *    dates without a time, minutes for dates with a time. Arithmetic is done on the wall clock (a
 *    day is a day even when the clock changes), so a scale never jumps at DST; a reading that does
 *    not exist (the gap of a clock change) or exists twice (the repeated hour) is told apart with
 *    the zone (`describeWall`). A date without a time never gets one.
 *  · One canonical value per end; the text of the exact field is a draft of its own. Typing changes
 *    the value only when the text is valid (an invalid text stays on screen with its error); moving
 *    the slider writes the canonical text. Each change goes one way, so there is no loop, and a
 *    value the slider cannot represent exactly (17:32 on a 5-minute step) is kept as typed: the
 *    thumb shows the nearest position, the value is not rounded.
 *  · A window «17:30 ± 1 h» is the range 16:30–18:30 around its anchor, never a duration.
 *  · The ends cannot cross: the moving end stops at the other one and the reason is given.
 */

export type Granularity = 'day' | 'minute';

/** A wall-clock reading: days (since 1970-01-01) or minutes (since 1970-01-01 00:00), of the wall clock */
export interface WallValue {
  unit: Granularity;
  n: number;
}

const MINUTES_PER_DAY = 1440;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

/** Reads «YYYY-MM-DD» (a day) or «YYYY-MM-DD HH:mm» / «…THH:mm» (a minute); null when invalid */
export function readWall(text: string): WallValue | null {
  const r = readLocalDateTime(text.trim());
  if (!r) return null;
  const ms = getLocalEpochMs({ ...r.local, second: 0 });
  return r.dateOnly ? { unit: 'day', n: Math.round(ms / MS_PER_DAY) } : { unit: 'minute', n: Math.round(ms / MS_PER_MINUTE) };
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** The canonical text of a reading, as the plan writes it */
export function writeWall(v: WallValue): string {
  const l = readLocalEpochMs(v.unit === 'day' ? v.n * MS_PER_DAY : v.n * MS_PER_MINUTE);
  const day = `${String(l.year).padStart(4, '0')}-${pad(l.month)}-${pad(l.day)}`;
  return v.unit === 'day' ? day : `${day} ${pad(l.hour)}:${pad(l.minute)}`;
}

/** A Date whose LOCAL fields are the reading (to format it with the user's 12/24 h preference) */
export function wallToLocalDate(v: WallValue): Date {
  const l = readLocalEpochMs(v.unit === 'day' ? v.n * MS_PER_DAY : v.n * MS_PER_MINUTE);
  return new Date(l.year, l.month - 1, l.day, v.unit === 'day' ? 0 : l.hour, v.unit === 'day' ? 0 : l.minute);
}

/** Whether a reading exists once, twice (the repeated hour) or never (the gap) in a zone */
export function describeWall(v: WallValue, zone: string): 'unique' | 'repeated' | 'skipped' {
  if (v.unit === 'day') return 'unique';
  return describeLocalTime(readLocalEpochMs(v.n * MS_PER_MINUTE), zone);
}

export interface Scale {
  unit: Granularity;
  min: number;
  max: number;
  /** Units per step of the keyboard and the drag */
  step: number;
  /** Units per «big» step (Page Up / Page Down) */
  bigStep: number;
}

/** Steps of a minute scale by the span it shows (finer for short spans) */
function minuteStep(span: number): number {
  if (span <= 6 * 60) return 5;
  if (span <= 2 * MINUTES_PER_DAY) return 15;
  if (span <= 14 * MINUTES_PER_DAY) return 60;
  return MINUTES_PER_DAY;
}

/**
 * The scale that shows these readings with some room around them: at least a day for minutes (the
 * day of the first reading, midnight to midnight, so a range that crosses midnight shows both days)
 * and at least a week for days. The scale only follows VALID values.
 */
export function buildScale(unit: Granularity, values: readonly number[]): Scale {
  const list = values.filter((x) => Number.isFinite(x));
  if (unit === 'day') {
    const lo = list.length ? Math.min(...list) : Math.floor(Date.now() / MS_PER_DAY);
    const hi = list.length ? Math.max(...list) : lo;
    const pad = Math.max(3, Math.ceil((hi - lo) * 0.25));
    return { unit, min: lo - pad, max: Math.max(hi + pad, lo - pad + 7), step: 1, bigStep: 7 };
  }
  const lo = list.length ? Math.min(...list) : Math.floor(Date.now() / MS_PER_MINUTE);
  const hi = list.length ? Math.max(...list) : lo;
  const dayStart = Math.floor(lo / MINUTES_PER_DAY) * MINUTES_PER_DAY;
  const dayEnd = Math.ceil((hi + 1) / MINUTES_PER_DAY) * MINUTES_PER_DAY;
  const span = dayEnd - dayStart;
  const step = minuteStep(Math.max(hi - lo, 1) * 2);
  return { unit, min: dayStart, max: dayEnd, step, bigStep: span > MINUTES_PER_DAY ? MINUTES_PER_DAY : 60 };
}

/** Position of a value on the track, 0 … 1 (outside values stay at the ends) */
export function positionOf(s: Scale, n: number): number {
  if (s.max <= s.min) return 0;
  return Math.min(1, Math.max(0, (n - s.min) / (s.max - s.min)));
}

/** The value at a position of the track, on the grid of the scale */
export function valueAt(s: Scale, p: number): number {
  const raw = s.min + Math.min(1, Math.max(0, p)) * (s.max - s.min);
  return Math.min(s.max, Math.max(s.min, s.min + Math.round((raw - s.min) / s.step) * s.step));
}

/** Keyboard (WAI-ARIA slider): one step or a big step from the exact value, landing on the grid */
export function stepFrom(s: Scale, n: number, dir: 1 | -1, big = false): number {
  const size = big ? s.bigStep : s.step;
  const onGrid = (n - s.min) % size === 0;
  const next = onGrid ? n + dir * size : dir > 0 ? s.min + Math.ceil((n - s.min) / size) * size : s.min + Math.floor((n - s.min) / size) * size;
  return Math.min(s.max, Math.max(s.min, next));
}

/** The keys of the WAI-ARIA slider pattern → the new value (null: not a slider key) */
export function valueForKey(s: Scale, n: number, key: string): number | null {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return stepFrom(s, n, 1);
    case 'ArrowLeft':
    case 'ArrowDown':
      return stepFrom(s, n, -1);
    case 'PageUp':
      return stepFrom(s, n, 1, true);
    case 'PageDown':
      return stepFrom(s, n, -1, true);
    case 'Home':
      return s.min;
    case 'End':
      return s.max;
    default:
      return null;
  }
}

export type RangeEnd = 'start' | 'end';
export type RangeStop = 'cross' | 'min-limit' | 'max-limit' | null;

export interface RangeMove {
  start: number;
  end: number;
  /** Why the moving end stopped before where it was asked to go */
  stopped: RangeStop;
}

/**
 * Moves one end of a range (two thumbs): it never crosses the other end (it stops on it) nor goes
 * past the hard limits given (`min`, `max`). An end of `null` (a range without an end yet) never stops it.
 */
export function moveRangeEnd(range: { start: number; end: number | null }, which: RangeEnd, to: number, limits: { min?: number | null; max?: number | null } = {}): RangeMove {
  let v = to;
  let stopped: RangeStop = null;
  if (limits.min !== null && limits.min !== undefined && v < limits.min) {
    v = limits.min;
    stopped = 'min-limit';
  }
  if (limits.max !== null && limits.max !== undefined && v > limits.max) {
    v = limits.max;
    stopped = 'max-limit';
  }
  const end = range.end ?? range.start;
  if (which === 'start') {
    if (range.end !== null && v > end) return { start: end, end, stopped: 'cross' };
    return { start: v, end, stopped };
  }
  if (v < range.start) return { start: range.start, end: range.start, stopped: 'cross' };
  return { start: range.start, end: v, stopped };
}

/** A window around an anchor: 17:30 ± 60 min = 16:30 – 18:30 (the same unit as the anchor) */
export function windowAround(anchor: number, margin: number): { from: number; to: number } {
  const m = Math.max(0, Math.round(margin));
  return { from: anchor - m, to: anchor + m };
}

/** The margin of a symmetric window around its anchor (null when it is not symmetric) */
export function marginOf(anchor: number, from: number | null, to: number | null): number | null {
  if (from === null || to === null) return null;
  const a = anchor - from;
  const b = to - anchor;
  return a === b && a >= 0 ? a : null;
}

/* ───────────── The exact fields, kept in sync with the thumbs ───────────── */

export interface EndDraft {
  /** What the person typed (kept while it is invalid) */
  text: string;
  /** The last valid value (the one the slider and the save use) */
  value: WallValue | null;
  error: 'invalid' | 'granularity' | null;
}

export const endFromValue = (value: WallValue | null): EndDraft => ({ text: value ? writeWall(value) : '', value, error: null });

/**
 * The text of an exact field changed: the value follows only when the text is a valid reading of
 * the same granularity (a date without a time stays without one); otherwise the text stays with its
 * error and the last valid value is kept for the slider and the save.
 */
export function typeEnd(prev: EndDraft, text: string, unit: Granularity): EndDraft {
  if (!text.trim()) return { text, value: null, error: null };
  const v = readWall(text);
  if (!v) return { ...prev, text, error: 'invalid' };
  if (v.unit !== unit) return { ...prev, text, error: 'granularity' };
  return { text, value: v, error: null };
}

/** The thumb moved: the field shows the canonical text of the new value */
export function slideEnd(n: number, unit: Granularity): EndDraft {
  return endFromValue({ unit, n });
}
