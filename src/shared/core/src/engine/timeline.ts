import type { ResolvedDate } from '../dates.ts';
import type { CompiledPlan, DateExpr, PlanNode, TimelineKind } from '../model.ts';
import type { Evaluation } from './evaluate.ts';

/**
 * Dates of the plan: derived from the dates of every step (date, not_before, due, deadline,
 * auto_complete, expected answer) + the context dates of the root «timeline».
 * Used by the «Dates» list and the calendar.
 */

export type TimelineField = 'date' | 'notBefore' | 'due' | 'deadline' | 'auto' | 'expected';
export type TimelineEntryKind = TimelineKind | 'from';

export interface TimelineEntry {
  key: string;
  date: ResolvedDate;
  until: ResolvedDate | null;
  label: string;
  node: string | null;
  kind: TimelineEntryKind;
  /** Field of the step it comes from (null = context date) */
  field: TimelineField | null;
  /** Original expression (e.g. «MEETING - 1 h»), to explain where the date comes from */
  src: string | null;
  /** v0.8.3: occurrence key of a recurring step (its original local start), AP2_REC_CALENDARIO */
  occurrence?: string;
}

export function buildTimeline(plan: CompiledPlan, ev: Evaluation, opts: { includeArchived?: boolean } = {}): TimelineEntry[] {
  const R = ev.dates;
  const out: TimelineEntry[] = [];
  const push = (n: PlanNode, f: TimelineField, kind: TimelineEntryKind, e: DateExpr | null, until: ResolvedDate | null = null): void => {
    if (!e) return;
    const d = R.resolve(e);
    if (!d) return;
    out.push({ key: `${n.id}.${f}`, date: d, until, label: n.title, node: n.id, kind, field: f, src: e.src });
  };

  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n || n.kind === 'start') continue;
    // Hidden only when every line of the step (its own and the shared ones) is archived
    if (!opts.includeArchived && [n.lane, ...n.shared].every((l) => ev.lanes[l]?.archived)) continue;
    const t = n.timing;
    if (t.date) {
      const until = R.resolve(t.dateEnd) ?? (ev.nodes[id]?.timing.end && t.duration ? (ev.nodes[id]?.timing.end ?? null) : null);
      push(n, 'date', n.kind === 'note' ? 'horizon' : 'task', t.date, until);
    }
    push(n, 'notBefore', 'from', t.notBefore);
    push(n, 'due', 'soft-deadline', t.due);
    push(n, 'deadline', 'deadline', t.hard);
    push(n, 'auto', 'expected', t.auto);
    if (t.expectFrom || t.expectTo) {
      const a = t.expectFrom ?? t.expectTo;
      push(n, 'expected', 'expected', a, t.expectFrom && t.expectTo ? R.resolve(t.expectTo) : null);
    }
  }

  plan.timeline.forEach((tl, i) => {
    const d = R.resolve(tl.date);
    if (!d) return;
    out.push({ key: `tl${i}`, date: d, until: R.resolve(tl.until), label: tl.label, node: tl.node, kind: tl.kind, field: null, src: tl.date.src });
  });

  return out.sort((a, b) => a.date.date.getTime() - b.date.date.getTime() || a.key.localeCompare(b.key));
}
