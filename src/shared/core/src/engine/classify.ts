import { BLOCKED_LONG_MS, type EventCategory } from '@plan/config';
import { endOfDay, startOfDay, type ResolvedDate } from '../dates.ts';
import type { CompiledPlan, ReqExpr } from '../model.ts';
import type { Evaluation, NodeEval } from './evaluate.ts';

/**
 * Classification of every event and node into exactly ONE category (owner's request «Eventos y
 * diagrama»), the same in the diagram, the board, the calendar, the lists and the Steps panel.
 * The first rule that applies wins (precedence = the order of EVENT_CATEGORIES):
 *
 *   done          → Hechos: completed (checked, chosen, automatic, a forced «done»)
 *   failed        → Fallidos: its deadline passed, nobody marked it in time, it was marked as failed,
 *                   a retry ran out of attempts, a goal became impossible, or a requirement failed
 *   cancelled     → Cancelados: cancelled by the person, or its line was cancelled (or it depends
 *                   only on cancelled steps)
 *   off_route     → Fuera de ruta: a branch not taken, a discarded option, or nothing after it can
 *                   happen any more
 *   time_conflict → Conflicto temporal: its dates cannot fit (impossible window) or its XOR group
 *                   has overlapping windows without a legitimate occupant
 *   doing         → Haciendo: started and not finished
 *   waiting       → En espera: it cannot be done now: requirements pending, a block (manual,
 *                   condition, blocking event, occupied XOR group), a «not before» that has not
 *                   arrived, or a wait for a third party that has not completed
 *   todo          → Sin hacer: available now
 * Notes and the implicit start have no progress: null.
 */
export function classifyNode(plan: CompiledPlan, ev: Evaluation, nodeId: string): EventCategory | null {
  const n = plan.nodes[nodeId];
  const ne = ev.nodes[nodeId];
  if (!n || !ne || n.kind === 'note' || n.kind === 'start' || ne.status === 'info') return null;
  if (ne.done) return 'done';
  if (ne.status === 'failed') return 'failed';
  if (ne.status === 'cancelled' || ne.excludedBy === 'cancel') return 'cancelled';
  if (ne.status === 'excluded') return 'off_route';
  if (ne.impossible || (ne.exclusive && ne.exclusive.conflict.includes(nodeId))) return 'time_conflict';
  if (ne.doing) return 'doing';
  if (ne.status === 'available' && !ne.timing.notYet && n.kind !== 'wait') return 'todo';
  return 'waiting';
}

/** Category of an occurrence of a recurring step (its own result first, then the node's availability) */
export function classifyOccurrence(plan: CompiledPlan, ev: Evaluation, nodeId: string, result: { status: string } | undefined): EventCategory | null {
  const base = classifyNode(plan, ev, nodeId);
  if (base === null) return null;
  switch (result?.status) {
    case 'done':
      return 'done';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'doing':
      return 'doing';
    default:
      return base === 'done' ? 'todo' : base;
  }
}

const startMs = (d: ResolvedDate): number => (d.dateOnly ? startOfDay(d.date) : d.date).getTime();
const endMs = (d: ResolvedDate): number => (d.dateOnly ? endOfDay(d.date) : d.date).getTime();

/**
 * Earliest instant at which a step can become available, as far as the plan knows (a lower bound):
 *   · a «not before» that has not arrived → its start;
 *   · active blocking events with a known end → that end (unknown end: now);
 *   · an occupied XOR group → the end of the occupant's window when known;
 *   · pending requirements: «all» → the latest of its parts, «any» → the earliest; a pending step
 *     contributes its own earliest availability, and a wait its completion time when it is known.
 * Anything unknown counts as «now» (it could become available at any moment). Memoized by step.
 */
export function estimateEarliestAvailability(plan: CompiledPlan, ev: Evaluation, nodeId: string): number {
  const now = ev.now.getTime();
  const memo = new Map<string, number>();
  const stack = new Set<string>();
  const ofNode = (id: string): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (stack.has(id)) return now;
    stack.add(id);
    const ne = ev.nodes[id];
    const n = plan.nodes[id];
    let at = now;
    if (ne && n && !ne.done) {
      if (ne.timing.notYet && ne.timing.notBefore) at = Math.max(at, startMs(ne.timing.notBefore));
      if (ne.blockReason?.kind === 'event' && ne.blockReason.until) at = Math.max(at, ne.blockReason.until.getTime());
      if (ne.blockReason?.kind === 'exclusive' && ne.blockReason.occupant) {
        const occ = ev.nodes[ne.blockReason.occupant];
        const end = occ?.timing.end ?? occ?.timing.scheduled;
        if (end) at = Math.max(at, endMs(end));
      }
      if (n.req) at = Math.max(at, ofReq(n.req));
    }
    stack.delete(id);
    memo.set(id, at);
    return at;
  };
  /** When a requirement could be met at the earliest */
  const doneBy = (id: string): number => {
    const ne = ev.nodes[id];
    if (!ne || ne.done) return now;
    const ready = ofNode(id);
    const auto = ne.timing.autoAt ?? (plan.nodes[id]?.kind === 'wait' ? ne.timing.scheduled : null);
    return auto ? Math.max(ready, startMs(auto)) : ready;
  };
  const ofReq = (e: ReqExpr): number => {
    if (e.op === 'atom') return doneBy(e.atom.id);
    if (e.op === 'not') return now;
    const parts = e.items.map(ofReq);
    return e.op === 'all' ? Math.max(now, ...parts) : Math.min(...parts);
  };
  return ofNode(nodeId);
}

/**
 * «Blocked for more than three days» (owner's request): the step is not actionable now and the
 * plan knows it cannot become available within `limitMs` (default BLOCKED_LONG_MS = 72 h). The Steps
 * panel leaves these out of its actions; once the step is available, marking it is enabled again
 * (the predicate turns false).
 */
export function isBlockedBeyond(plan: CompiledPlan, ev: Evaluation, nodeId: string, limitMs: number = BLOCKED_LONG_MS): boolean {
  const category = classifyNode(plan, ev, nodeId);
  if (category !== 'waiting') return false;
  return estimateEarliestAvailability(plan, ev, nodeId) > ev.now.getTime() + limitMs;
}

/** The node of an evaluation, for callers that only have the evaluation */
export function getNodeEval(ev: Evaluation, nodeId: string): NodeEval | null {
  return ev.nodes[nodeId] ?? null;
}
