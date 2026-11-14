import { DAY_MS, HOUR_MS, MINUTE_MS } from '@plan/config';
import type { ResolvedDate } from './dates.ts';
import type { NodeEval } from './engine/evaluate.ts';

/**
 * Countdowns of the steps (D:HH:MM) until their start and their end. All-day dates start at the
 * beginning of their day and end when it ends.
 */

export interface Countdown {
  days: number;
  hours: number;
  minutes: number;
  /** The moment already passed (the numbers are the time since then) */
  past: boolean;
}

export function countdown(target: Date, now: Date): Countdown {
  const diff = target.getTime() - now.getTime();
  const past = diff < 0;
  // Whole minutes, rounded up while counting down (0:00:01 left shows 0:00:01, not 0:00:00)
  const total = past ? Math.floor(-diff / MINUTE_MS) : Math.ceil(diff / MINUTE_MS);
  const days = Math.floor((total * MINUTE_MS) / DAY_MS);
  const hours = Math.floor(((total * MINUTE_MS) % DAY_MS) / HOUR_MS);
  const minutes = total % 60;
  return { days, hours, minutes, past };
}

/** «D:HH:MM» (days without padding) */
export function formatCountdown(c: Countdown): string {
  return `${c.days}:${String(c.hours).padStart(2, '0')}:${String(c.minutes).padStart(2, '0')}`;
}

const startOf = (d: ResolvedDate): Date => (d.dateOnly ? new Date(d.date.getFullYear(), d.date.getMonth(), d.date.getDate()) : d.date);
const endOf = (d: ResolvedDate): Date => (d.dateOnly ? new Date(d.date.getFullYear(), d.date.getMonth(), d.date.getDate() + 1) : d.date);

export interface StepTimers {
  /** When it starts (its date, or the start of its range) */
  start: Date | null;
  /** When it ends (end of the range, date + duration, or the end of an all-day date) */
  end: Date | null;
}

export function stepTimers(ne: NodeEval): StepTimers {
  const t = ne.timing;
  const start = t.scheduled ? startOf(t.scheduled) : null;
  const end = t.end ? endOf(t.end) : t.scheduled ? endOf(t.scheduled) : null;
  return { start, end };
}

/** The countdown worth showing on the station: until the start, or until the end once started */
export function nextTimer(ne: NodeEval, now: Date): { kind: 'start' | 'end'; countdown: Countdown } | null {
  if (ne.done || ne.status === 'excluded' || ne.status === 'cancelled' || ne.status === 'info') return null;
  const { start, end } = stepTimers(ne);
  if (start && start.getTime() > now.getTime()) return { kind: 'start', countdown: countdown(start, now) };
  if (end && end.getTime() > now.getTime()) return { kind: 'end', countdown: countdown(end, now) };
  return null;
}

/**
 * A step that failed for lack of time and can still be checked (with a confirmation): the date
 * the 48 hours count from (the latest of its start and end) or its hard deadline.
 */
export function lateCheck(ne: NodeEval): { reason: 'late' | 'deadline'; since: Date } | null {
  if (ne.status !== 'failed' || !ne.ready || (ne.failedBy !== 'late' && ne.failedBy !== 'deadline')) return null;
  const t = ne.timing;
  if (ne.failedBy === 'deadline' && t.hard) return { reason: 'deadline', since: endOf(t.hard) };
  const ref = t.end ?? t.scheduledEnd ?? t.scheduled;
  return ref ? { reason: 'late', since: endOf(ref) } : null;
}
