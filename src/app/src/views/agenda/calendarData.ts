import type { EventCategory } from '@plan/config';
import {
  buildOccurrenceEntries,
  buildRealSummary,
  buildTimeline,
  classifyNode,
  classifyOccurrence,
  endOfDay,
  isEventHighlighted,
  type AgendaEvent,
  type CompiledPlan,
  type DecisionEntry,
  type Evaluation,
  type PlanNode,
  type TimelineEntry,
} from '@plan/core';

/**
 * What the calendar shows for an interval (AP2_REC_CALENDARIO, AP2_CALENDARIO_REAL,
 * AP2_CALENDARIO_CONVERGENCIA, AP2_PRIORIDAD_DESTACAR): the dates of the plan, the occurrences of
 * every series in [from, to) (exceptions applied: a moved occurrence appears once, on its new date),
 * and, in «Resumido real», only what is confirmed and still to do on the current route plus one
 * «Decidir para E» per decision and common destination (dated with the decision's own date, or listed
 * apart as a pending action with no invented time). Each event gets core's category (its own result
 * for an occurrence) and core's highlight. Pure: the same with or without connection (it reads the
 * plan on the screen, the cached copy offline) and whatever month the server is in.
 */

export type CalendarSummary = 'full' | 'real';

/** Key of a synthetic «Decidir para E» event (core: decide:<decision uid>:<destination uid>) */
export const isDecisionKey = (key: string): boolean => key.startsWith('decide:');

export interface CalendarData {
  /** Entries of the interval (the timeline of the plan is not bounded: the views place what they show) */
  entries: TimelineEntry[];
  /** «Decidir para E» without a date (Resumido real): pending actions, never at a fictitious time */
  undated: DecisionEntry[];
  /** Category of every entry by key (null: a context date with no state) */
  category: ReadonlyMap<string, EventCategory | null>;
  /** Entry keys highlighted by priority now */
  highlighted: ReadonlySet<string>;
  /** «Decidir para E» entries by key */
  decisions: ReadonlyMap<string, DecisionEntry>;
}

export interface CalendarDataInput {
  plan: CompiledPlan;
  ev: Evaluation;
  from: Date;
  to: Date;
  summary: CalendarSummary;
  /** The open tab: whether a step is shown (app/plan.ts inOpenTab) */
  inTab?: (node: PlanNode) => boolean;
  /** «Decidir para {title}» in the language of the interface */
  decideLabel: (title: string) => string;
}

const TERMINAL: ReadonlySet<EventCategory> = new Set(['done', 'failed', 'cancelled', 'off_route']);

export function buildCalendarData(input: CalendarDataInput): CalendarData {
  const { plan, ev, from, to, summary, inTab } = input;
  const shown = (e: TimelineEntry) => !e.node || !inTab || inTab(plan.nodes[e.node] as PlanNode);
  // A series is drawn through its occurrences (its own first date would be a duplicate)
  const timeline = buildTimeline(plan, ev).filter((e) => shown(e) && !(e.node && plan.nodes[e.node]?.recurrence && e.field === 'date'));
  const occurrences = buildOccurrenceEntries(plan, ev, from, to).filter(shown);
  let entries: TimelineEntry[] = [...timeline, ...occurrences];
  let undated: DecisionEntry[] = [];
  const decisions = new Map<string, DecisionEntry>();
  if (summary === 'real') {
    const real = buildRealSummary(plan, ev, entries);
    // Done occurrences of a series still on the route are not «still to do»
    entries = real.entries.filter((e) => !(e.occurrence && e.node && TERMINAL.has(classifyOccurrence(plan, ev, e.node, ev.nodes[e.node]?.record.occurrences?.[e.occurrence]) ?? 'todo')));
    for (const d of real.decisions) {
      if (!d.date) continue;
      decisions.set(d.key, d);
      entries.push({ key: d.key, date: d.date, until: null, label: input.decideLabel(d.label), node: d.decision, kind: 'task', field: null, src: null });
    }
    undated = real.undated.filter((d) => !inTab || inTab(plan.nodes[d.decision] as PlanNode));
    for (const d of undated) decisions.set(d.key, d);
    entries.sort((a, b) => a.date.date.getTime() - b.date.date.getTime() || a.key.localeCompare(b.key));
  }
  const category = new Map<string, EventCategory | null>();
  const highlighted = new Set<string>();
  for (const e of entries) {
    if (!e.node) {
      category.set(e.key, null);
      continue;
    }
    const ne = ev.nodes[e.node];
    const c = e.occurrence ? classifyOccurrence(plan, ev, e.node, ne?.record.occurrences?.[e.occurrence]) : isDecisionKey(e.key) ? 'todo' : classifyNode(plan, ev, e.node);
    category.set(e.key, c);
    if (!ne || c === null) continue;
    const start = e.date.date;
    const endRef = e.until ?? e.date;
    const end = endRef.dateOnly ? endOfDay(endRef.date) : endRef.date;
    if (isEventHighlighted({ start: e.date.dateOnly ? new Date(start.getFullYear(), start.getMonth(), start.getDate()) : start, end, priority: ne.priority, terminal: TERMINAL.has(c) }, ev.now)) highlighted.add(e.key);
  }
  return { entries, undated, category, highlighted, decisions };
}

/** Counts of the events of an interval by category (what each filter chip would show) */
export function countCategories(events: readonly AgendaEvent[], category: ReadonlyMap<string, EventCategory | null>): Partial<Record<EventCategory, number>> {
  const out: Partial<Record<EventCategory, number>> = {};
  for (const e of events) {
    const c = category.get(e.key);
    if (c) out[c] = (out[c] ?? 0) + 1;
  }
  return out;
}

/** The step an event belongs to, its uid and its occurrence (to open it in the diagram) */
export function eventTarget(plan: CompiledPlan, key: string, node: string | null, decisions: ReadonlyMap<string, DecisionEntry>): { uid: string; occurrence: string | null } | null {
  const d = decisions.get(key);
  const id = d ? d.decision : node;
  const n = id ? plan.nodes[id] : undefined;
  if (!n) return null;
  const at = key.indexOf('@');
  return { uid: n.uid, occurrence: !d && at > 0 ? key.slice(at + 1) : null };
}
