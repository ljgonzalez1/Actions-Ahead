import { ANALYSIS_MAX_CONSTRAINTS } from '@plan/config';
import { endOfDay, startOfDay, type DateResolver, type ResolvedDate } from '../dates.ts';
import type { CompiledPlan, ReqExpr } from '../model.ts';
import type { NodeEval } from './evaluate.ts';

/**
 * Schedule analysis (computed by the app; never written to the document):
 *
 *  · Impossible: a step with a future fixed date (or hard deadline) whose requirement cannot be
 *    ready in time according to the known dates. The step and the chain of edges explaining it
 *    are marked. When a route avoiding the conflict is chosen (the others become excluded), the
 *    mark goes away.
 *  · Risk: a wait with an uncertain window («the answer arrives between the 1st and the 20th»)
 *    whose late arrival would make something later impossible (a fixed date, a hard deadline or
 *    an option that expires). The wait, what it affects and the edges between them are marked.
 */

export interface RiskInfo {
  /** Arrival window */
  from: string;
  to: string;
  /** When completed after this, what it affects is lost */
  until: string;
  affects: string[];
}

export interface ImpossibleInfo {
  /** «date»: a fixed date that cannot be reached · «deadline»: a hard deadline that cannot be met */
  kind: 'date' | 'deadline';
  /** Earliest moment it could be ready (according to its requirements) */
  earliest: string;
  /** The limit that is not reached */
  limit: string;
  /** Requirement delaying it (when known) */
  cause: string | null;
}

export interface ScheduleAnalysis {
  risks: Record<string, RiskInfo>;
  impossible: Record<string, ImpossibleInfo>;
  riskEdges: number[];
  impossibleEdges: number[];
}

interface Span {
  lo: number;
  hi: number;
}

interface Constraint {
  t: number;
  node: string;
}


function span(d: ResolvedDate | null): Span | null {
  if (!d) return null;
  return d.dateOnly ? { lo: startOfDay(d.date).getTime(), hi: endOfDay(d.date).getTime() } : { lo: d.date.getTime(), hi: d.date.getTime() };
}

const iso = (ms: number): string => new Date(ms).toISOString();

export function analyzeSchedule(plan: CompiledPlan, nodes: Record<string, NodeEval>, dates: DateResolver, now: Date): ScheduleAnalysis {
  const nowMs = now.getTime();
  const alive = (id: string): boolean => {
    const s = nodes[id]?.status;
    return s === 'available' || s === 'locked' || s === 'blocked';
  };
  const isDone = (id: string): boolean => !!nodes[id]?.done;
  const reqEdge = (from: string, to: string): number | null => {
    for (const ei of plan.inEdges[to] ?? []) {
      const e = plan.edges[ei];
      if (e && e.from === from && (e.kind === 'flow' || e.kind === 'strong')) return ei;
    }
    return null;
  };

  /* ── Forward: the earliest each step can be ready ── */
  const ec = new Map<string, number>();
  const ecMax = new Map<string, number>();
  const binding = new Map<string, number | null>();
  const impossible: Record<string, ImpossibleInfo> = {};

  type Est = { lo: number; hi: number; edge: number | null; from: string | null };
  const startOf = (e: ReqExpr | null, to: string): Est | null => {
    if (!e) return null;
    if (e.op === 'atom') {
      const a = e.atom.id;
      if (!isDone(a) && !alive(a)) return null;
      const lo = ec.get(a);
      if (lo === undefined) return null;
      return { lo, hi: ecMax.get(a) ?? lo, edge: reqEdge(a, to), from: a };
    }
    if (e.op === 'not') return null;
    const parts = e.items.map((x) => startOf(x, to)).filter((x): x is Est => !!x);
    if (!parts.length) return null;
    if (e.op === 'all') return parts.reduce((m, p) => (p.lo > m.lo ? { ...p, hi: Math.max(m.hi, p.hi) } : { ...m, hi: Math.max(m.hi, p.hi) }));
    return parts.reduce((m, p) => (p.lo < m.lo ? { ...p, hi: Math.min(m.hi, p.hi) } : { ...m, hi: Math.min(m.hi, p.hi) }));
  };

  for (const id of plan.topo) {
    const n = plan.nodes[id];
    const ne = nodes[id];
    if (!n || !ne || n.kind === 'note') continue;
    if (ne.done) {
      const d = ne.record.doneAt ? Date.parse(ne.record.doneAt) : nowMs;
      const t = Number.isFinite(d) ? d : nowMs;
      ec.set(id, t);
      ecMax.set(id, t);
      continue;
    }
    if (!alive(id)) continue;
    const req = startOf(n.req, id);
    let lo = Math.max(req?.lo ?? nowMs, nowMs);
    let hi = Math.max(req?.hi ?? nowMs, nowMs);
    binding.set(id, req && req.lo > nowMs ? req.edge : null);
    const t = ne.timing;
    const nb = span(t.notBefore);
    if (nb) {
      lo = Math.max(lo, nb.lo);
      hi = Math.max(hi, nb.lo);
    }
    const sched = span(t.scheduled);
    if (sched) {
      // An event with a future fixed date: its requirements must be ready before it
      if (sched.hi >= nowMs && req && req.lo > sched.hi)
        impossible[id] = { kind: 'date', earliest: iso(req.lo), limit: iso(sched.hi), cause: req.from };
      lo = Math.max(lo, sched.lo);
      hi = Math.max(hi, sched.lo);
    }
    const end = span(t.end);
    if (end) {
      lo = Math.max(lo, end.lo);
      hi = Math.max(hi, end.lo);
    }
    const auto = span(t.autoAt);
    if (auto) {
      lo = Math.max(lo, auto.lo);
      hi = Math.max(hi, auto.lo);
    }
    const exFrom = span(t.expectFrom);
    const exTo = span(t.expectTo);
    if (exFrom) lo = Math.max(lo, exFrom.lo);
    if (exTo) hi = Math.max(hi, exTo.hi);
    hi = Math.max(hi, lo);
    const hard = span(t.hard);
    if (hard && hard.hi >= nowMs && lo > hard.hi && !impossible[id])
      impossible[id] = { kind: 'deadline', earliest: iso(lo), limit: iso(hard.hi), cause: req && req.lo > hard.hi ? req.from : null };
    ec.set(id, lo);
    ecMax.set(id, hi);
  }

  /* ── Backward: until when each step can be completed without losing anything later ── */
  const constraints = new Map<string, Constraint[]>();
  const optionLimit = (decision: string, option: string | null): number | null => {
    if (option === null) return null;
    const o = plan.decisions[decision]?.find((x) => x.label === option);
    const d = o?.hard ? span(dates.resolve(o.hard)) : null;
    return d ? d.hi : null;
  };
  const merge = (list: Constraint[]): Constraint[] => {
    const best = new Map<string, number>();
    for (const c of list) if (c.t >= nowMs && (best.get(c.node) ?? Number.POSITIVE_INFINITY) > c.t) best.set(c.node, c.t);
    return [...best]
      .map(([node, t]) => ({ node, t }))
      .sort((a, b) => a.t - b.t)
      .slice(0, ANALYSIS_MAX_CONSTRAINTS);
  };
  for (const id of [...plan.topo].reverse()) {
    const ne = nodes[id];
    if (!ne || !alive(id)) continue;
    const list: Constraint[] = [];
    const hard = span(ne.timing.hard);
    if (hard) list.push({ t: hard.hi, node: id });
    for (const ei of plan.out[id] ?? []) {
      const e = plan.edges[ei];
      if (!e || e.back || e.implicit || (e.kind !== 'flow' && e.kind !== 'strong')) continue;
      const y = e.to;
      const ye = nodes[y];
      if (!ye || !alive(y)) continue;
      const sched = span(ye.timing.scheduled);
      if (sched) list.push({ t: ye.timing.scheduled?.dateOnly ? sched.hi : sched.lo, node: y });
      const opt = optionLimit(id, e.option);
      if (opt !== null) list.push({ t: opt, node: y });
      list.push(...(constraints.get(y) ?? []));
    }
    constraints.set(id, merge(list));
  }

  /* ── Risk: uncertain windows that may make something impossible ── */
  const risks: Record<string, RiskInfo> = {};
  for (const id of plan.topo) {
    const ne = nodes[id];
    if (!ne || !alive(id)) continue;
    const a = span(ne.timing.expectFrom);
    const b = span(ne.timing.expectTo);
    if (!a || !b || b.hi <= a.lo || b.hi < nowMs) continue;
    const from = Math.max(a.lo, nowMs);
    const affected = (constraints.get(id) ?? []).filter((c) => c.node !== id && c.t >= from && c.t < b.hi);
    if (!affected.length) continue;
    risks[id] = { from: iso(a.lo), to: iso(b.hi), until: iso(Math.min(...affected.map((c) => c.t))), affects: [...new Set(affected.map((c) => c.node))] };
  }

  /* ── Marked edges ── */
  const forward = new Map<string, string[]>();
  const backward = new Map<string, string[]>();
  for (const e of plan.edges) {
    if (e.back || e.implicit || (e.kind !== 'flow' && e.kind !== 'strong')) continue;
    forward.set(e.from, [...(forward.get(e.from) ?? []), e.to]);
    backward.set(e.to, [...(backward.get(e.to) ?? []), e.from]);
  }
  const reach = (start: string[], graph: Map<string, string[]>): Set<string> => {
    const seen = new Set(start);
    const q = [...start];
    while (q.length) {
      const x = q.pop() as string;
      for (const y of graph.get(x) ?? [])
        if (!seen.has(y)) {
          seen.add(y);
          q.push(y);
        }
    }
    return seen;
  };
  const riskEdges = new Set<number>();
  for (const [id, info] of Object.entries(risks)) {
    const down = reach([id], forward);
    const up = reach(info.affects, backward);
    for (const e of plan.edges) if (!e.back && !e.implicit && down.has(e.from) && down.has(e.to) && up.has(e.from) && up.has(e.to)) riskEdges.add(e.index);
  }
  const impossibleEdges = new Set<number>();
  for (const id of Object.keys(impossible)) {
    let cur: string | null = id;
    // The chain follows requirements backwards, so it cannot be longer than the number of steps
    for (let guard = 0; cur && guard < plan.topo.length; guard++) {
      const ei: number | null | undefined = binding.get(cur);
      if (ei === null || ei === undefined) break;
      impossibleEdges.add(ei);
      cur = plan.edges[ei]?.from ?? null;
    }
  }

  return { risks, impossible, riskEdges: [...riskEdges], impossibleEdges: [...impossibleEdges] };
}
