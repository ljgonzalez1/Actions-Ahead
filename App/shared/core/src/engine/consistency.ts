import { createDateResolver, endOfDay, startOfDay, type ResolvedDate } from '../dates.ts';
import type { ReqExpr } from '../model.ts';
import type { Issue, IssueCode, IssueParams } from '../issues.ts';
import type { CompiledPlan, SourcePath } from '../model.ts';

/**
 * Logical and time contradictions, using the dates that do not depend on progress (static).
 *  · error   → contradictory dates: a range ending before it starts, a step scheduled after its
 *              own deadline or before its own «not_before», a step scheduled before a requirement
 *              can possibly be done… An upload or an edit with any of these is rejected.
 *  · warning → deadlines that may not be met (they are allowed: plans change).
 */

const pad = (n: number) => String(n).padStart(2, '0');

/** ISO text of a resolved date (YYYY-MM-DD or YYYY-MM-DD HH:MM): the interface formats it per locale */
export const isoOf = (r: ResolvedDate): string => {
  const d = r.date;
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return r.dateOnly ? day : `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** First instant of a date (a whole day starts at 00:00) */
const lo = (r: ResolvedDate): number => (r.dateOnly ? startOfDay(r.date) : r.date).getTime();
/** Last instant of a date (a whole day ends at 23:59:59.999) */
const hi = (r: ResolvedDate): number => (r.dateOnly ? endOfDay(r.date) : r.date).getTime();

function sub(path: SourcePath | null, ...more: Array<string | number>): SourcePath | undefined {
  return path ? [...path, ...more] : undefined;
}

interface Ready {
  /** Earliest instant the step can be completed (−∞ = unknown / any time) */
  t: number;
  /** Step that imposes it, and its date */
  by: string | null;
  at: ResolvedDate | null;
}

const NONE: Ready = { t: Number.NEGATIVE_INFINITY, by: null, at: null };

export function checkConsistency(plan: CompiledPlan, now: Date = new Date()): Issue[] {
  const issues: Issue[] = [];
  const dates = createDateResolver(plan, {}, now);
  const push = (severity: 'error' | 'warning', code: IssueCode, params: IssueParams, nodeId: string | undefined, path?: SourcePath) =>
    issues.push({ severity, code, params, nodeId, path });

  /* Earliest completion of every step (in dependency order) */
  const ready = new Map<string, Ready>();
  const reqReady = (e: ReqExpr | null): Ready => {
    if (!e) return NONE;
    switch (e.op) {
      case 'atom':
        return ready.get(e.atom.id) ?? NONE;
      case 'not':
        return NONE;
      case 'all':
        return e.items.map(reqReady).reduce((a, b) => (b.t > a.t ? b : a), NONE);
      case 'any': {
        const items = e.items.map(reqReady);
        return items.some((r) => r.t === Number.NEGATIVE_INFINITY) ? NONE : items.reduce((a, b) => (b.t < a.t ? b : a));
      }
    }
  };
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n) continue;
    const own = [dates.resolve(n.timing.date), dates.resolve(n.timing.notBefore)].filter((d): d is ResolvedDate => !!d);
    const best = own.reduce<ResolvedDate | null>((a, b) => (!a || lo(b) > lo(a) ? b : a), null);
    const fromReq = reqReady(n.req);
    ready.set(id, best && lo(best) >= fromReq.t ? { t: lo(best), by: id, at: best } : fromReq);
  }

  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n) continue;
    const t = n.timing;
    const date = dates.resolve(t.date);
    const end = dates.resolve(t.dateEnd);
    const notBefore = dates.resolve(t.notBefore);
    const due = dates.resolve(t.due);
    const deadline = dates.resolve(t.hard);
    const auto = dates.resolve(t.auto);
    const expFrom = dates.resolve(t.expectFrom);
    const expTo = dates.resolve(t.expectTo);

    if (date && end && hi(end) < lo(date)) push('error', 'range-reversed', { step: id, field: 'date', from: isoOf(date), to: isoOf(end) }, id, sub(n.src, 'date'));
    if (date && deadline && lo(date) > hi(deadline)) push('error', 'date-after-deadline', { step: id, date: isoOf(date), deadline: isoOf(deadline) }, id, sub(n.src, 'date'));
    if (date && notBefore && hi(date) < lo(notBefore)) push('error', 'date-before-not-before', { step: id, date: isoOf(date), notBefore: isoOf(notBefore) }, id, sub(n.src, 'date'));
    if (notBefore && deadline && lo(notBefore) > hi(deadline)) push('error', 'window-impossible', { step: id, notBefore: isoOf(notBefore), deadline: isoOf(deadline) }, id, sub(n.src, 'not_before'));
    if (due && deadline && lo(due) > hi(deadline)) push('warning', 'due-after-deadline', { step: id, due: isoOf(due), deadline: isoOf(deadline) }, id, sub(n.src, 'due'));
    if (auto && deadline && lo(auto) > hi(deadline)) push('warning', 'deadline-unreachable', { step: id, deadline: isoOf(deadline), ref: id, ready: isoOf(auto) }, id, sub(n.src, 'auto_complete'));
    if (expFrom && expTo && hi(expTo) < lo(expFrom)) push('error', 'expected-reversed', { step: id, from: isoOf(expFrom), to: isoOf(expTo) }, id, sub(n.src, 'expected'));
    if (n.input) {
      const min = dates.resolve(n.input.min);
      const max = dates.resolve(n.input.max);
      if (min && max && lo(min) > hi(max)) push('error', 'input-range-reversed', { step: id, min: isoOf(min), max: isoOf(max) }, id, sub(n.src, 'input'));
    }

    // Requirements vs dates
    const before = reqReady(n.req);
    if (before.by && before.at) {
      const ref = before.at;
      if (date && before.t > hi(date)) push('error', 'date-before-requirement', { step: id, date: isoOf(date), ref: before.by, refDate: isoOf(ref) }, id, sub(n.src, 'date'));
      if (deadline && before.t > hi(deadline)) push('warning', 'deadline-unreachable', { step: id, deadline: isoOf(deadline), ref: before.by, ready: isoOf(ref) }, id, sub(n.src, 'deadline'));
    }

    // Declared state
    const dcl = n.declared;
    if (dcl) {
      if (dcl.choice !== undefined && dcl.choice !== null && n.kind === 'decision' && !(plan.decisions[id] ?? []).some((o) => o.label === dcl.choice))
        push('error', 'state-invalid', { step: id, value: dcl.choice }, id, sub(n.src, 'state'));
      if (dcl.checked && !n.checkable) push('error', 'state-invalid', { step: id, value: 'done' }, id, sub(n.src, 'state'));
      if (dcl.value !== undefined && dcl.value !== null && !n.input) push('warning', 'state-invalid', { step: id, value: dcl.value }, id, sub(n.src, 'state'));
    }
  }

  // Time-window controllers and resource leases use half-open intervals.
  // Simultaneous scheduled XOR occupations are rejected before importing a plan.
  const groupWindows = new Map<string, Array<{ id: string; from: number; until: number }>>();
  for (const id of plan.topo) {
    const node = plan.nodes[id];
    if (!node) continue;
    const windows = [node.blocks, node.xor].filter((value): value is NonNullable<typeof node.blocks> | NonNullable<typeof node.xor> => !!value && value.when === 'window');
    for (const rule of windows) {
      const from = dates.resolve(rule.from);
      const until = dates.resolve(rule.until);
      if (!from || !until) continue; // Dynamic references are evaluated when they become available.
      if (lo(from) >= lo(until)) push('error', 'range-reversed', { step: id, field: rule === node.xor ? 'xor' : 'blocks', from: isoOf(from), to: isoOf(until) }, id, sub(node.src, rule === node.xor ? 'xor' : 'blocks'));
      if (rule === node.xor && lo(from) < lo(until)) {
        const group = node.xor!.group;
        const items = groupWindows.get(group) ?? [];
        for (const previous of items) if (lo(from) < previous.until && previous.from < lo(until))
          push('error', 'state-invalid', { step: id, value: `Overlapping XOR window ${group} with ${previous.id}` }, id, sub(node.src, 'xor'));
        items.push({ id, from: lo(from), until: lo(until) });
        groupWindows.set(group, items);
      }
    }
  }

  for (const tl of plan.timeline) {
    const a = dates.resolve(tl.date);
    const b = dates.resolve(tl.until);
    if (a && b && hi(b) < lo(a)) push('error', 'range-reversed', { step: tl.label, field: 'timeline', from: isoOf(a), to: isoOf(b) }, undefined, tl.src ?? undefined);
  }
  return issues;
}
