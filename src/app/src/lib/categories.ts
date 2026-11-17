import { EVENT_CATEGORIES, type EventCategory } from '@plan/config';
import { describeControllerActivity, endOfDay, type CompiledPlan, type Evaluation } from '@plan/core';
import type { IconName } from './icons.ts';

/**
 * Presentation of core's single classification (owner's request «Events and diagram»): the same icon,
 * CSS class (`cat-<category>`, coloured by the `--cat-<category>` tokens of styles/views.css) and
 * name in the board, the calendar, the Steps panel, the legend, the filters and the diagram. The
 * category itself always comes from `classifyNode` / `classifyOccurrence` — never from a view.
 */

export const CATEGORY_ICON: Readonly<Record<EventCategory, IconName>> = {
  done: 'checkCircle',
  failed: 'dangerous',
  cancelled: 'cancel',
  off_route: 'route',
  time_conflict: 'warning',
  doing: 'play',
  waiting: 'hourglass',
  todo: 'radio',
};

export const categoryClass = (c: EventCategory | null | undefined): string => (c ? `cat-${c}` : '');

export const isEventCategory = (v: unknown): v is EventCategory => typeof v === 'string' && (EVENT_CATEGORIES as readonly string[]).includes(v);

/** A list of categories from anything (stored preferences): known ones, once, in the classification order */
export function sanitizeCategories(raw: unknown): EventCategory[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set(raw.filter(isEventCategory));
  return EVENT_CATEGORIES.filter((c) => set.has(c));
}

export function toggleCategory(hidden: readonly EventCategory[], c: EventCategory): EventCategory[] {
  const next = new Set(hidden);
  if (next.has(c)) next.delete(c);
  else next.add(c);
  return EVENT_CATEGORIES.filter((x) => next.has(x));
}

/* ───────────── REQ_BLOCKING_UI (views part): what blocks a step, and what a blocking event blocks ───────────── */

export type BlockKind = 'event' | 'exclusive' | 'manual' | 'condition' | 'requirements' | 'discarded' | 'not-before';

export interface BlockInfo {
  kind: BlockKind;
  /** Steps (keys) behind it: the blocking events, the occupant of the XOR group */
  controllers: string[];
  /** When it is known to end (null: unknown, «until the event ends») */
  until: Date | null;
  /** Requirements that would still be pending once the block ends (keys) */
  remaining: string[];
  /** The reason written in the plan (a manual block's text, a blocking event's reason) */
  reason: string | null;
}

/**
 * Why a step cannot be done now, told apart as the spec asks: a blocking event (which one, until
 * when, what would remain), an occupied XOR group, a manual block, a condition, a pending
 * requirement, a discarded option, a «not before». Null when nothing holds it (or it is terminal).
 * Derived from the evaluation, so it updates by itself when another client ends or cancels the event.
 */
export function describeBlock(_plan: CompiledPlan, ev: Evaluation, id: string): BlockInfo | null {
  const ne = ev.nodes[id];
  if (!ne || ne.done || ne.status === 'failed' || ne.status === 'cancelled' || ne.status === 'info') return null;
  if (ne.excludedBy === 'discard') return { kind: 'discarded', controllers: [], until: null, remaining: [], reason: null };
  if (ne.status === 'excluded') return null;
  const br = ne.blockReason;
  if (br?.kind === 'event' || ne.blockedBy.length) {
    const sources = ne.blockedBy.length ? ne.blockedBy : br?.kind === 'event' ? br.sources.map((controller) => ({ controller, reason: br.reason, until: br.until })) : [];
    // Several events block until the last one ends; one of them without a known end: unknown
    const ends = sources.map((x) => x.until);
    const until = ends.length && ends.every((d): d is Date => d instanceof Date) ? new Date(Math.max(...ends.map((d) => d.getTime()))) : null;
    return { kind: 'event', controllers: [...new Set(sources.map((x) => x.controller))], until, remaining: ne.waitingOn, reason: sources.find((x) => x.reason)?.reason ?? null };
  }
  if (br?.kind === 'exclusive') {
    const occ = br.occupant ? ev.nodes[br.occupant] : undefined;
    const end = occ?.timing.end ?? null;
    return { kind: 'exclusive', controllers: br.occupant ? [br.occupant] : [], until: end ? (end.dateOnly ? endOfDay(end.date) : end.date) : null, remaining: ne.waitingOn, reason: null };
  }
  if (br?.kind === 'manual') return { kind: 'manual', controllers: [], until: null, remaining: ne.waitingOn, reason: br.text || null };
  if (br?.kind === 'condition') return { kind: 'condition', controllers: [], until: null, remaining: ne.waitingOn, reason: null };
  if (ne.waitingOn.length) return { kind: 'requirements', controllers: [], until: null, remaining: ne.waitingOn, reason: null };
  if (ne.timing.notYet && ne.timing.notBefore) return { kind: 'not-before', controllers: [], until: ne.timing.notBefore.date, remaining: [], reason: null };
  return null;
}

/** A blocking event that is active now: the lines and steps it holds (names), and until when */
export function describeBlocking(plan: CompiledPlan, ev: Evaluation, id: string): { lines: string[]; steps: string[]; until: Date | null } | null {
  const node = plan.nodes[id];
  const ne = ev.nodes[id];
  if (!node?.blocks || !ne) return null;
  const a = describeControllerActivity(node, ne, ev.now);
  if (!a.active) return null;
  const lines: string[] = [];
  const steps: string[] = [];
  for (const t of node.blocks.targets) {
    if (t.kind === 'line') lines.push(plan.lanes.find((l) => l.id === t.id)?.name ?? t.id);
    else steps.push(plan.nodes[t.id]?.title ?? t.id);
  }
  return { lines, steps, until: a.until };
}
