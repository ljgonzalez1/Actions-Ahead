import { RECURRENCE_LIMITS } from '@plan/config';
import type { ResolvedDate } from '../dates.ts';
import type { CompiledPlan, ReqExpr } from '../model.ts';
import { expandOccurrences } from '../recurrence/series.ts';
import type { Evaluation } from '../engine/evaluate.ts';
import type { TimelineEntry } from '../engine/timeline.ts';

/**
 * Calendar data of v0.8.1 (no interface here).
 *
 * buildOccurrenceEntries (AP2_REC_CALENDARIO): the occurrences of every recurring step whose
 * EFFECTIVE start is in the half-open interval [from, to), computed in the zone of each series with
 * its exceptions applied before filtering (an occurrence moved into the interval from another month
 * appears, one moved out does not, a cancelled one is left out). One entry per occurrence, keyed
 * «<step>@<original local start>». Pure: it does not depend on the month of the server nor on
 * whether events exist, and works for months far in the future and across years.
 *
 * buildRealSummary (AP2_CALENDARIO_REAL, AP2_CALENDARIO_CONVERGENCIA): the «Real summary» mode of
 * the calendar: what is confirmed and still to do on the current route. Excluded: done, cancelled,
 * failed and off-route steps, and the steps that only exist as a possibility (a branch of a
 * decision not chosen yet). Included: the alternatives chosen in single and multiple decisions.
 * A destination common to every open alternative of a decision (A → {B, C, D} → E) is confirmed:
 * E is kept with its own date, and a synthetic «Decide for E» entry stands for the decision: dated
 * with the decision's own date when it has one, otherwise listed apart as an undated pending action
 * (never a fictitious time). Synthetic entries are deduplicated by decision uid + destination uid.
 */

/** confirmed: will happen on the current route · possible: only on a branch not chosen yet · out: will not be done (or is done) */
export type Commitment = 'confirmed' | 'possible' | 'out';

export interface RouteCommitment {
  level: Commitment;
  /** A confirmed destination that still waits for this decision to be made (the convergence case) */
  awaits: string | null;
}

interface Level {
  level: Commitment;
  /** Open options it depends on: decision → options */
  via: Map<string, Set<string>>;
  awaits: string | null;
}

const OUT: Level = { level: 'out', via: new Map(), awaits: null };
const CONFIRMED = (): Level => ({ level: 'confirmed', via: new Map(), awaits: null });

function unionVia(levels: readonly Level[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const l of levels) for (const [d, opts] of l.via) out.set(d, new Set([...(out.get(d) ?? []), ...opts]));
  return out;
}

/** Commitment of every step on the current route */
export function computeRouteCommitment(plan: CompiledPlan, ev: Evaluation): Record<string, RouteCommitment> {
  const memo = new Map<string, Level>();
  const ofStep = (id: string): Level => {
    const known = memo.get(id);
    if (known) return known;
    memo.set(id, OUT); // a cycle (never in a compiled plan) counts as out
    const ne = ev.nodes[id];
    const n = plan.nodes[id];
    let r: Level;
    if (!ne || !n) r = OUT;
    else if (ne.status === 'excluded' || ne.status === 'cancelled' || ne.status === 'failed') r = OUT;
    else r = n.req ? ofReq(n.req) : CONFIRMED();
    memo.set(id, r);
    return r;
  };
  /** The steps a requirement depends on are «confirmed» once done */
  const ofAtomStep = (id: string): Level => {
    const ne = ev.nodes[id];
    if (!ne) return OUT;
    if (ne.done) return CONFIRMED();
    return ofStep(id);
  };
  const ofReq = (e: ReqExpr): Level => {
    if (e.op === 'atom') {
      const a = e.atom;
      if (a.option === null) return ofAtomStep(a.id);
      const d = ev.decisions[a.id];
      const de = ev.nodes[a.id];
      if (!d || !de || de.status === 'excluded' || de.status === 'cancelled' || de.status === 'failed') return OUT;
      if (d.chosen.includes(a.option)) return ofAtomStep(a.id).level === 'out' ? OUT : { ...CONFIRMED(), via: new Map() };
      if (d.discarded.includes(a.option) || d.closed || (d.selection === 'single' && d.chosen.length)) return OUT;
      // Open option: only a possibility, through this decision
      const up = ofStep(a.id);
      if (up.level === 'out') return OUT;
      const via = unionVia([up]);
      via.set(a.id, new Set([...(via.get(a.id) ?? []), a.option]));
      return { level: 'possible', via, awaits: null };
    }
    if (e.op === 'not') return CONFIRMED();
    const parts = e.items.map(ofReq);
    if (e.op === 'all') {
      if (parts.some((p) => p.level === 'out')) return OUT;
      if (parts.some((p) => p.level === 'possible')) return { level: 'possible', via: unionVia(parts), awaits: null };
      return { level: 'confirmed', via: new Map(), awaits: parts.find((p) => p.awaits)?.awaits ?? null };
    }
    // any
    const confirmed = parts.find((p) => p.level === 'confirmed');
    if (confirmed) return { ...confirmed, via: new Map() };
    const possible = parts.filter((p) => p.level === 'possible');
    if (!possible.length) return OUT;
    // Convergence: the alternatives cover every open option of one decision → confirmed, awaiting it
    for (const [dec] of unionVia(possible)) {
      const d = ev.decisions[dec];
      if (!d) continue;
      const covered = new Set<string>();
      let onlyThis = true;
      for (const p of possible) {
        const opts = p.via.get(dec);
        if (!opts || p.via.size !== 1) {
          onlyThis = false;
          continue;
        }
        for (const o of opts) covered.add(o);
      }
      const open = d.pending;
      if (open.length && open.every((o) => covered.has(o)) && (onlyThis || possible.every((p) => p.via.has(dec)))) return { level: 'confirmed', via: new Map(), awaits: dec };
    }
    return { level: 'possible', via: unionVia(possible), awaits: null };
  };
  const out: Record<string, RouteCommitment> = {};
  for (const id of plan.topo) {
    const l = ofStep(id);
    const ne = ev.nodes[id];
    out[id] = { level: ne?.done ? 'out' : l.level, awaits: l.awaits };
  }
  return out;
}

export interface DecisionEntry {
  /** decide:<decision uid>:<destination uid> */
  key: string;
  decision: string;
  destination: string;
  /** The date of the decision when it has one (never a fictitious time) */
  date: ResolvedDate | null;
  /** Options still open */
  options: string[];
  label: string;
}

export interface RealSummary {
  /** Confirmed entries still to do (and the context dates of the plan) */
  entries: TimelineEntry[];
  /** «Decide for E» entries with a date */
  decisions: DecisionEntry[];
  /** «Decide for E» entries without a date: pending actions between A and E */
  undated: DecisionEntry[];
  commitment: Record<string, RouteCommitment>;
}

export function buildRealSummary(plan: CompiledPlan, ev: Evaluation, entries: readonly TimelineEntry[]): RealSummary {
  const commitment = computeRouteCommitment(plan, ev);
  const synthetic = new Map<string, DecisionEntry>();
  const decisionsWithEntries = new Set<string>();
  for (const id of plan.topo) {
    const c = commitment[id];
    if (!c || c.level !== 'confirmed' || !c.awaits) continue;
    const dec = plan.nodes[c.awaits];
    const dest = plan.nodes[id];
    if (!dec || !dest) continue;
    const key = `decide:${dec.uid}:${dest.uid}`;
    if (synthetic.has(key)) continue;
    decisionsWithEntries.add(dec.id);
    synthetic.set(key, { key, decision: dec.id, destination: id, date: ev.nodes[dec.id]?.timing.scheduled ?? null, options: ev.decisions[dec.id]?.pending ?? [], label: dest.title });
  }
  const kept = entries.filter((e) => {
    if (!e.node) return true;
    const c = commitment[e.node];
    if (!c || c.level !== 'confirmed') return false;
    // The decision is shown through its «Decide for …» entries
    return !decisionsWithEntries.has(e.node);
  });
  const all = [...synthetic.values()];
  return { entries: kept, decisions: all.filter((d) => d.date), undated: all.filter((d) => !d.date), commitment };
}

/** Occurrences of the recurring steps in [from, to) as calendar entries (AP2_REC_CALENDARIO) */
export function buildOccurrenceEntries(plan: CompiledPlan, ev: Evaluation, from: Date, to: Date, opts: { includeArchived?: boolean } = {}): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n?.recurrence) continue;
    if (!opts.includeArchived && [n.lane, ...n.shared].every((l) => ev.lanes[l]?.archived)) continue;
    const { occurrences } = expandOccurrences(n.recurrence, from, to, { limit: RECURRENCE_LIMITS.occurrencesPerQuery });
    for (const o of occurrences)
      out.push({
        key: `${id}@${o.key}`,
        date: { date: o.start, dateOnly: o.allDay },
        until: o.end ? { date: o.allDay ? new Date(o.end.getTime() - 1) : o.end, dateOnly: o.allDay } : null,
        label: n.title,
        node: id,
        kind: 'task',
        field: 'date',
        src: null,
        occurrence: o.key,
      });
  }
  return out.sort((a, b) => a.date.date.getTime() - b.date.date.getTime() || a.key.localeCompare(b.key));
}
