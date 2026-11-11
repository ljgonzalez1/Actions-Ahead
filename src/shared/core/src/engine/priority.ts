import { DEFAULT_PRIORITY, HOUR_MS, PRIORITY_HIGHLIGHT_HOURS, type Priority } from '@plan/config';
import { endOfDay, startOfDay, type ResolvedDate } from '../dates.ts';
import type { CompiledPlan } from '../model.ts';
import type { NodeEval } from './evaluate.ts';

/**
 * Priorities (AP2_PRIORIDAD_EDITAR) and the highlight of upcoming events (AP2_PRIORIDAD_DESTACAR).
 * One function for the effective priority and one predicate for the highlight, used by the diagram,
 * the board, the calendar and every list (the same rule everywhere).
 */

/** Effective priority of a step: its own, or the priority of its line (normal by default) */
export function resolveEffectivePriority(plan: CompiledPlan, nodeId: string): { priority: Priority; inherited: boolean } {
  const n = plan.nodes[nodeId];
  if (n?.priority) return { priority: n.priority, inherited: false };
  const lane = plan.lanes.find((l) => l.id === n?.lane);
  return { priority: lane?.priority ?? DEFAULT_PRIORITY, inherited: true };
}

/** Hours before the effective start at which the highlight starts, for a priority */
export function getHighlightWindowMs(priority: Priority): number {
  return PRIORITY_HIGHLIGHT_HOURS[priority] * HOUR_MS;
}

export interface HighlightInput {
  /** Effective start of the event (null: no date → never highlighted) */
  start: Date | null;
  /** Effective end (null = the start) */
  end?: Date | null;
  priority: Priority;
  /** Done, cancelled, failed or off the route: never highlighted */
  terminal: boolean;
}

/**
 * Is a pending event highlighted now? From `window(priority)` before its effective start —
 * INCLUSIVE at the exact instant the window starts (168 h before for very_high, 48 h high, 24 h
 * normal, 6 h low, elapsed time) — until its end (inclusive; an event without end ends at its
 * start). Terminal states are never highlighted. Independent of overdue rules, permissions and
 * reminders.
 */
export function isEventHighlighted(e: HighlightInput, now: Date): boolean {
  if (e.terminal || !e.start) return false;
  const from = e.start.getTime() - getHighlightWindowMs(e.priority);
  const until = Math.max(e.start.getTime(), e.end?.getTime() ?? e.start.getTime());
  const t = now.getTime();
  return t >= from && t <= until;
}

/** Effective start and end of a step for the highlight: its date (or range), else its soft or hard deadline */
export function getEffectiveInterval(ne: NodeEval): { start: Date | null; end: Date | null } {
  const t = ne.timing;
  const ref: ResolvedDate | null = t.scheduled ?? t.due ?? t.hard;
  if (!ref) return { start: null, end: null };
  const start = ref.dateOnly ? startOfDay(ref.date) : ref.date;
  const endRef = t.scheduled ? (t.end ?? t.scheduled) : ref;
  const end = endRef.dateOnly ? endOfDay(endRef.date) : endRef.date;
  return { start, end };
}

const TERMINAL = new Set(['done', 'cancelled', 'failed', 'excluded', 'info']);

/** The highlight of a step of an evaluation (the same predicate the calendar uses for its events) */
export function isStepHighlighted(ne: NodeEval, now: Date): boolean {
  const { start, end } = getEffectiveInterval(ne);
  return isEventHighlighted({ start, end, priority: ne.priority, terminal: ne.done || TERMINAL.has(ne.status) }, now);
}
