import { decimalUnits, fundBalances, metricCompletionAt, metricSummary, type MetricSummary } from '../metrics.ts';
import { FAIL_GRACE_HOURS, HOUR_MS, PRIORITY_WINDOW_HOURS, UPCOMING_HOURS } from '@plan/config';
import { addDuration, createDateResolver, daysUntil, hasArrived, isPast, resolvedEndMs, resolvedStartMs, type DateResolver, type ResolvedDate } from '../dates.ts';
import { EMPTY_RECORD, START_LANE, type ChecklistItem, type CompiledPlan, type LineStateMap, type NodeRecord, type ReqExpr, type StateMap } from '../model.ts';
import { checklistLeaves } from '../checklist.ts';
import { amountAvailability, quantityProgress, type QuantityProgress } from './quantities.ts';
import { gateReasons, type GateReason } from './gates.ts';
import { analyzeSchedule, type ImpossibleInfo, type RiskInfo } from './analysis.ts';
import { collectBlocking, type ActiveBlocker } from './blocking.ts';

export { FAIL_GRACE_HOURS, UPCOMING_HOURS };

/**
 * States of a step:
 *  done      → completed (checked, chosen, or automatic with its requirements met)
 *  available → unlocked: it can be done now
 *  locked    → waiting for requirements
 *  blocked   → blocked by hand or by a condition (blocked_if)
 *  failed    → it failed: its hard deadline passed, or 48 h passed since its date without
 *              checking it, or it depends on something that failed (it can no longer be met)
 *  cancelled → its line was cancelled (when it was not done)
 *  excluded  → a route not taken, or it depends on a cancelled line
 *  info      → note
 *
 * A done step never becomes failed nor cancelled.
 */
export type NodeStatus = 'done' | 'available' | 'locked' | 'blocked' | 'failed' | 'cancelled' | 'excluded' | 'info';

export type EdgeStatus = 'taken' | 'active' | 'pending' | 'suspended' | 'excluded' | 'failed' | 'link';

/** Visual mark of an edge (priority: roadblock > impossible > risk) */
export type EdgeMark = 'roadblock' | 'impossible' | 'risk';

/** Why a step is blocked: a manual block (with its reason, maybe empty) or its «blocked_if» */
export type BlockReason = { kind: 'manual'; text: string } | { kind: 'condition' } | ActiveBlocker;

export interface NodeTimingEval {
  scheduled: ResolvedDate | null;
  scheduledEnd: ResolvedDate | null;
  /** Effective end: end of the range, date + duration, or the date */
  end: ResolvedDate | null;
  notBefore: ResolvedDate | null;
  due: ResolvedDate | null;
  hard: ResolvedDate | null;
  autoAt: ResolvedDate | null;
  expectFrom: ResolvedDate | null;
  expectTo: ResolvedDate | null;
  /** End of the validity (when it was completed and has a validity) */
  validUntil: ResolvedDate | null;
  validityExpired: boolean;
  daysLeft: number | null;
  /** The soft deadline passed without completion */
  overdue: boolean;
  /** Its date passed without completion (still within the grace hours) */
  late: boolean;
  /** When it fails unless checked (date + grace hours, or the hard deadline) */
  failAt: Date | null;
  /** Cannot be done yet (future not_before) */
  notYet: boolean;
  /** Happens or expires within the next upcoming hours */
  upcoming: boolean;
}

export interface NodeEval {
  id: string;
  status: NodeStatus;
  done: boolean;
  ready: boolean;
  record: NodeRecord;
  choice: string | null;
  choices: string[];
  discarded: string[];
  /** Requirements not met yet (keys) */
  waitingOn: string[];
  softWaitingOn: string[];
  /** Manual or conditional block */
  blockReason: BlockReason | null;
  /** Every active controller; empty when no dynamic block is active. */
  blockedBy: ActiveBlocker[];
  excludedBy: 'route' | 'prune' | 'cancel' | null;
  failedBy: 'deadline' | 'late' | 'manual' | 'upstream' | 'downstream' | null;
  /** Root steps whose failure explains this failure */
  failRoots: string[];
  /** The user accepted the failure (of all its root steps) */
  failAcknowledged: boolean;
  /** Route affected by a failure not accepted yet: highlighted */
  roadblock: boolean;
  stale: boolean;
  needsInput: boolean;
  metrics: MetricSummary | null;
  /** Its checklist: items (without sub-items) done and in total; null without a checklist */
  checklist: { done: number; total: number } | null;
  timing: NodeTimingEval;
  risk: RiskInfo | null;
  /** Other steps that put this one at risk */
  atRiskBy: string[];
  impossible: ImpossibleInfo | null;
  quantity?: QuantityProgress;
  goal?: { successes: number; remaining: number; required: number; missing: number; closed: boolean };
  groupProgress?: { done: number; total: number };
}

export interface OptionEval {
  uid: string;
  discarded: boolean;
  label: string;
  exception: boolean;
  selected: boolean;
  discarded: boolean;
  disabled: boolean;
  expired: boolean;
  hard: ResolvedDate | null;
  note: string | null;
}

export type LaneStatus = 'active' | 'completed' | 'failed' | 'blocked' | 'cancelled';

export interface LaneEval {
  id: string;
  status: LaneStatus;
  archived: boolean;
  collapsed: boolean;
  cancelled: boolean;
  /** Can be archived: completed, cancelled or with nothing that can move forward */
  canArchive: boolean;
  hue: number;
  chroma: number;
  progress: { done: number; total: number; available: number };
  objective: string | null;
  completedAt: string | null;
  /** Has steps expiring or failing soon, or an affected route not accepted */
  attention: boolean;
}

export interface Evaluation {
  now: Date;
  nodes: Record<string, NodeEval>;
  edges: EdgeStatus[];
  edgeMarks: Record<number, EdgeMark>;
  options: Record<string, OptionEval[]>;
  lanes: Record<string, LaneEval>;
  available: string[];
  suggested: string | null;
  /** Failed root steps not accepted */
  roadblocks: string[];
  progress: { done: number; total: number };
  planCompleted: boolean;
  dates: DateResolver;
  xorConflicts: Record<string, string[]>;
  xorOccupants: Record<string, string[]>;
}

type Branch = 'open' | 'taken' | 'suspended' | 'dead';

function optionBranch(plan: CompiledPlan, decision: string, node: NodeEval | undefined, label: string, expired: boolean): Branch {
  if (!node || node.status === 'excluded' || node.status === 'failed' || node.status === 'cancelled') return 'dead';
  const confirmed = node.confirmedOptions ?? [];
  if (confirmed.includes(label)) return 'taken';
  if (expired || decisionStateOf(node.record).discarded.includes(label)) return 'dead';
  if (!confirmed.length) return 'open';
  return confirmed.every((choice) => plan.decisions[decision]?.find((option) => option.label === choice)?.exception) ? 'suspended' : 'dead';
}
type DeadReason = 'route' | 'cancel' | 'fail';

/** Result of evaluating a requirement expression */
export interface ReqEval {
  sat: boolean;
  dead: boolean;
  deadBy: DeadReason[];
  failRoots: string[];
  suspended: boolean;
  waiting: string[];
}

const NOT_DEAD = { dead: false, deadBy: [] as DeadReason[], failRoots: [] as string[] };
const URGENT_FAR = Number.MAX_SAFE_INTEGER;
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];

/** Progress of a checklist: the items without sub-items that are done (only the ones that still exist) */
export function checklistProgress(items: readonly ChecklistItem[] | null, r: NodeRecord): { done: number; total: number } | null {
  if (!items?.length) return null;
  const leaves = checklistLeaves(items);
  const done = new Set(r.checklist ?? []);
  return { done: leaves.filter((id) => done.has(id)).length, total: leaves.length };
}

/** Instant a date «ends» (a whole day = the end of the day) */

export function evaluatePlan(plan: CompiledPlan, state: StateMap, now: Date, lineStates: LineStateMap = {}): Evaluation {
  const rec = (id: string): NodeRecord => state[id] ?? EMPTY_RECORD;
  const balances = fundBalances(plan.funds ?? [], plan.nodes, state);
  // Historical periods keep their events and completion date in storage, but cannot satisfy
  // dates that reference STEP.done after a new quota period begins.
  const dateState: Record<string, NodeRecord> = { ...state } as Record<string, NodeRecord>;
  for (const [id, node] of Object.entries(plan.nodes)) if (node.quota || node.partial || node.money) {
    const current = rec(id);
    dateState[id] = { ...current, doneAt: metricCompletionAt(node, current.metrics, now, plan.funds ?? []) };
  }
  const nodes: Record<string, NodeEval> = {};
  const dates = createDateResolver(plan, dateState, now, { evaluated: true });
  const blocking = collectBlocking(plan, state, now, dates);
  const laneByKey = new Map(plan.lanes.map((l) => [l.id, l]));
  const lineOf = (laneId: string): { collapsed: boolean; archived: boolean; cancelled: boolean } => {
    const l = laneByKey.get(laneId);
    const s = l ? lineStates[l.uid] : undefined;
    return { collapsed: s?.collapsed ?? false, archived: l?.archived ?? false, cancelled: l?.cancelled ?? false };
  };

  const optionExpired = (decision: string, label: string): boolean => {
    const opt = plan.decisions[decision]?.find((o) => o.label === label);
    const d = opt?.hard ? dates.resolve(opt.hard) : null;
    return !!d && isPast(d, now);
  };

  const selectedOptions = (id: string, r: NodeRecord): string[] => {
    const opts = plan.decisions[id] ?? [];
    if (r.choices) return opts.filter((o) => r.choices?.includes(o.uid)).map((o) => o.label);
    return r.choice ? opts.filter((o) => o.label === r.choice).map((o) => o.label) : [];
  };
  const discardedOptions = (id: string, r: NodeRecord): string[] => (plan.decisions[id] ?? []).filter((o) => r.discarded?.includes(o.uid)).map((o) => o.label);

  const branch = (decision: string, label: string): Branch => {
    const de = nodes[decision];
    if (!de || de.status === 'excluded' || de.status === 'failed' || de.status === 'cancelled') return 'dead';
    const selected = de.choices;
    if (selected.includes(label)) return 'taken';
    if (de.discarded.includes(label) || optionExpired(decision, label)) return 'dead';
    if (plan.nodes[decision]?.selection === 'multiple' || selected.length === 0) return 'open';
    const chosen = plan.decisions[decision]?.find((o) => o.label === selected[0]);
    return chosen?.exception ? 'suspended' : 'dead';
  };

  const deadInfo = (id: string): { deadBy: DeadReason[]; failRoots: string[] } => {
    const ne = nodes[id];
    if (!ne) return { deadBy: ['route'], failRoots: [] };
    if (ne.status === 'failed') return { deadBy: ['fail'], failRoots: ne.failRoots };
    if (ne.status === 'cancelled' || ne.excludedBy === 'cancel') return { deadBy: ['cancel'], failRoots: [] };
    return { deadBy: ['route'], failRoots: [] };
  };

  const evalReq = (e: ReqExpr | null): ReqEval => {
    if (!e) return { sat: true, ...NOT_DEAD, suspended: false, waiting: [] };
    if (e.op === 'atom') {
      const a = e.atom;
      const ne = nodes[a.id];
      if (!ne) return { sat: false, dead: true, deadBy: ['route'], failRoots: [], suspended: false, waiting: [] };
      if (a.option !== null) {
        const b = branch(a.id, a.option);
        const sat = b === 'taken';
        if (b === 'dead') {
          const expired = !decisionStateOf(ne.record).discarded.includes(a.option) && optionExpired(a.id, a.option);
          const info = ne.status === 'failed' || ne.status === 'cancelled' ? deadInfo(a.id) : expired && !ne.done ? { deadBy: ['fail' as DeadReason], failRoots: [a.id] } : { deadBy: ['route' as DeadReason], failRoots: [] };
          return { sat: false, dead: true, ...info, suspended: false, waiting: [] };
        }
        return { sat, ...NOT_DEAD, suspended: b === 'suspended', waiting: sat ? [] : [a.id] };
      }
      // A threshold is not a shortcut around an excluded, cancelled or failed
      // source. Its historical amounts remain stored for later route restoration,
      // but must not unlock downstream work while its source route is closed.
      if (ne.status === 'excluded' || ne.status === 'failed' || ne.status === 'cancelled')
        return { sat: false, dead: true, ...deadInfo(a.id), suspended: false, waiting: [] };
      if (a.atLeast && ne.metrics?.partial) {
        const decimals = plan.nodes[a.id]?.partial?.decimals ?? 0;
        let sat = false;
        try { sat = decimalUnits(ne.metrics.partial.acquired, decimals) >= decimalUnits(a.atLeast, decimals); } catch { return { sat: false, dead: true, deadBy: ['fail'], failRoots: [a.id], suspended: false, waiting: [] }; }
        return { sat, ...NOT_DEAD, suspended: false, waiting: sat ? [] : [a.id] };
      }
      if (a.paidAtLeast && ne.metrics?.money) {
        const fund = (plan.funds ?? []).find((f) => f.id === plan.nodes[a.id]?.money?.fund);
        let sat = false;
        try { sat = decimalUnits(ne.metrics.money.paid, fund?.decimals ?? 2) >= decimalUnits(a.paidAtLeast, fund?.decimals ?? 2); } catch { return { sat: false, dead: true, deadBy: ['fail'], failRoots: [a.id], suspended: false, waiting: [] }; }
        return { sat, ...NOT_DEAD, suspended: false, waiting: sat ? [] : [a.id] };
      }
      return { sat: ne.done, ...NOT_DEAD, suspended: false, waiting: ne.done ? [] : [a.id] };
    }
    // «not X»: holds while X is not done (or the option is not chosen)
    if (e.op === 'not') return { sat: !evalReq(e.item).sat, ...NOT_DEAD, suspended: false, waiting: [] };
    const parts = e.items.map(evalReq);
    if (e.op === 'all') {
      const deadParts = parts.filter((p) => p.dead);
      return {
        sat: parts.every((p) => p.sat),
        dead: deadParts.length > 0,
        deadBy: uniq(deadParts.flatMap((p) => p.deadBy)),
        failRoots: uniq(deadParts.flatMap((p) => p.failRoots)),
        suspended: parts.some((p) => p.suspended),
        waiting: parts.flatMap((p) => p.waiting),
      };
    }
    const live = parts.filter((p) => !p.dead);
    const sat = live.some((p) => p.sat);
    const allDead = live.length === 0;
    return {
      sat,
      dead: allDead,
      deadBy: allDead ? uniq(parts.flatMap((p) => p.deadBy)) : [],
      failRoots: allDead ? uniq(parts.flatMap((p) => p.failRoots)) : [],
      suspended: live.length > 0 && live.every((p) => p.suspended),
      waiting: sat ? [] : live.flatMap((p) => p.waiting),
    };
  };

  const timingOf = (id: string, r: NodeRecord, actionable: boolean): NodeTimingEval => {
    const node = plan.nodes[id];
    const t = node?.timing;
    const hours = PRIORITY_WINDOW_HOURS[node?.priority ?? laneByKey.get(node?.lane ?? '')?.priority ?? 'normal'];
    const scheduled = dates.resolve(t?.date);
    const scheduledEnd = dates.resolve(t?.dateEnd);
    const end = scheduledEnd ?? (scheduled && t?.duration ? addDuration(scheduled, t.duration, dates.calendar) : scheduled);
    const notBefore = dates.resolve(t?.notBefore);
    const due = dates.resolve(t?.due);
    const hard = dates.resolve(t?.hard);
    const autoAt = dates.resolve(t?.auto);
    const expectFrom = dates.resolve(t?.expectFrom);
    const expectTo = dates.resolve(t?.expectTo);
    const doneAt = (dateState[id]?.doneAt ?? r.doneAt) ? dates.field(id, 'done') : null;
    const validUntil = doneAt && t?.validity ? addDuration(doneAt, t.validity, dates.calendar) : null;
    const nearest = [due, hard].filter((d): d is ResolvedDate => !!d && !isPast(d, now));
    const daysLeft = nearest.length ? Math.min(...nearest.map((d) => daysUntil(d, now))) : null;
    // Fails FAIL_GRACE_HOURS after its date (when it is something the user checks) or when its hard deadline passes
    const lateAt = actionable && end ? resolvedEndMs(end) + FAIL_GRACE_HOURS * HOUR_MS : null;
    const hardAt = hard ? resolvedEndMs(hard) : null;
    const failCandidates: number[] = [];
    if (lateAt !== null && (!node || !hasException(r, node, 'late', new Date(lateAt)))) failCandidates.push(lateAt);
    if (hardAt !== null && (!node || !hasException(r, node, 'deadline', new Date(hardAt)))) failCandidates.push(hardAt);
    const failAt = failCandidates.length ? new Date(Math.min(...failCandidates)) : null;
    const soonRef = [scheduled, due, hard].filter((d): d is ResolvedDate => !!d);
    const upcoming = soonRef.some((d) => {
      const start = resolvedStartMs(d);
      return resolvedEndMs(d) >= now.getTime() && start <= now.getTime() + hours * HOUR_MS;
    });
    return {
      scheduled,
      scheduledEnd,
      end,
      notBefore,
      due,
      hard,
      autoAt,
      expectFrom,
      expectTo,
      validUntil,
      validityExpired: !!validUntil && isPast(validUntil, now),
      daysLeft,
      overdue: !!due && isPast(due, now),
      late: actionable && !!end && isPast(end, now),
      failAt,
      notYet: !!notBefore && !hasArrived(notBefore, now) && (!node || !hasException(r, node, 'not-before', new Date(resolvedStartMs(notBefore)))),
      upcoming,
    };
  };

  /** Earliest moment a requirement was met (-Infinity: since always, or unknown), or null while it is not */
  const metAt = (e: ReqExpr | null): number | null => {
    if (!e) return Number.NEGATIVE_INFINITY;
    if (e.op === 'atom') {
      const ne = nodes[e.atom.id];
      const ok = e.atom.option !== null ? !!ne?.choices.includes(e.atom.option) : !!ne?.done;
      if (!ok) return null;
      const d = dates.field(e.atom.id, 'done');
      return d ? d.date.getTime() : Number.NEGATIVE_INFINITY;
    }
    if (e.op === 'not') return evalReq(e).sat ? Number.NEGATIVE_INFINITY : null;
    const times = e.items.map(metAt);
    if (e.op === 'all') return times.some((x) => x === null) ? null : Math.max(Number.NEGATIVE_INFINITY, ...(times as number[]));
    const met = times.filter((x): x is number => x !== null);
    return met.length ? Math.min(...met) : null;
  };

  /**
   * When a step that is not checked completed by itself, or null (its requirements are met):
   *  · «auto_complete»: once its date arrives;
   *  · a wait with a fixed time («date», without a range): at that time;
   *  · a wait with a range («date: { from, to }»): when its requirements are met within the range
   *    (at its start, when they were met before); met after the range, it is left to be checked by hand.
   * The moment is the latest of that time and when the requirements were met.
   */
  const selfCompletion = (kind: string, timing: NodeTimingEval, req: ReqExpr | null): ResolvedDate | null => {
    let from: ResolvedDate | null = null;
    let until: number | null = null;
    if (timing.autoAt) from = timing.autoAt;
    else if (kind === 'wait' && timing.scheduled) {
      from = timing.scheduled;
      if (timing.scheduledEnd) until = resolvedEndMs(timing.scheduledEnd);
    }
    if (!from || timing.notYet || now.getTime() < resolvedStartMs(from)) return null;
    const met = metAt(req);
    if (met === null) return null;
    const at = Math.max(resolvedStartMs(from), met, timing.notBefore ? resolvedStartMs(timing.notBefore) : Number.NEGATIVE_INFINITY);
    if (at > now.getTime() || until !== null && at > until) return null;
    return at === resolvedStartMs(from) ? from : { date: new Date(at), dateOnly: false };
  };

  /* ── Forward pass ── */
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n) continue;
    const r = rec(id);
    const metrics = metricSummary(n, r, plan.funds ?? [], balances, now);
    const actionable = n.checkable || n.kind === 'decision';
    const timing = timingOf(id, r, actionable);
    const req = evalReq(n.req);
    const line = n.lane === START_LANE ? null : lineOf(n.lane);
    const manual = n.block !== null;
    const cond = n.blockIf ? evalReq(n.blockIf).sat : false;
    const blockedBy = blocking.byStep[id] ?? [];
    const structuralReady = !req.dead && req.sat && !manual && !cond;
    // A confirmed historical action remains done if a new controller activates later.
    const blockReason: BlockReason | null = manual ? { kind: 'manual', text: n.block ?? '' } : cond ? { kind: 'condition' } : blockedBy[0] ?? null;
    const ready = structuralReady && blockedBy.length === 0;

    const softWaitingOn = n.soft.filter((s) => !nodes[s]?.done);
    let confirmedOptions: readonly string[] = [];
    let choices: string[] = [];
    let discarded: string[] = [];
    let done = false;
    // A cancelled step must not publish an automatic completion date, even after its time arrives.
    if (r.phase !== 'cancelled') {
      switch (n.kind) {
        case 'start':
          done = true;
          break;
        case 'note':
          break;
        case 'decision': {
          choices = selectedOptions(id, r);
          discarded = discardedOptions(id, r);
          if (!structuralReady) choices = [];
          if (n.selection === 'single') choices = choices.slice(0, 1);
          choice = choices[0] ?? null;
          done = choices.length > 0;
          break;
        }
        default:
          if (metrics) { const checklist = checklistProgress(n.checklist, r); done = structuralReady && metrics.completed && (!checklist || checklist.done === checklist.total); }
          else if (n.auto) done = ready;
          else if (r.checked) done = structuralReady;
          else {
            // Completes by itself (APP_ESPERAS_AUTO): «auto_complete», or a wait with a fixed time
            const at = ready ? selfCompletion(n.kind, timing, n.req) : null;
            done = at !== null;
            if (at) dates.setDone(id, at);
          }
      }
    }

    let status: NodeStatus;
    let excludedBy: NodeEval['excludedBy'] = null;
    let failedBy: NodeEval['failedBy'] = null;
    let failRoots: string[] = [];
    if (n.kind === 'note') status = 'info';
    else if (done) status = 'done';
    else if (line?.cancelled || r.phase === 'cancelled') {
      status = 'cancelled';
      excludedBy = 'cancel';
    } else if (metrics?.impossible) {
      status = 'failed';
      failedBy = 'upstream';
      failRoots = [id];
    } else if (req.dead && req.deadBy.includes('fail')) {
      status = 'failed';
      failedBy = 'upstream';
      failRoots = req.failRoots;
    } else if (req.dead) {
      status = 'excluded';
      excludedBy = req.deadBy.includes('cancel') ? 'cancel' : 'route';
    } else if (goal && goal.missing > goal.remaining) {
      status = 'failed';
      failedBy = closed ? 'deadline' : 'upstream';
      failRoots = [id];
    } else if (timing.failAt && now.getTime() > timing.failAt.getTime()) {
      status = 'failed';
      failedBy = timing.hard && resolvedEndMs(timing.hard) === timing.failAt.getTime() ? 'deadline' : 'late';
      failRoots = [id];
    } else if (blockReason) status = 'blocked';
    else if (ready && !timing.notYet) status = 'available';
    else status = 'locked';

    const failAcknowledged = failRoots.length > 0 && failRoots.every((root) => !!rec(root).failedAck);

    nodes[id] = {
      id,
      status,
      done,
      ready,
      record: r,
      choice: confirmedOptions[0] ?? null,
      ...(selection ? { confirmedOptions } : {}),
      choices: status === 'cancelled' ? [] : choices,
      discarded,
      waitingOn: req.dead ? [] : uniq([...req.waiting, ...amounts.waiting]),
      ...(quantity ? { quantity } : {}),
      ...(goal ? { goal } : {}),
      ...(groupProgress ? { groupProgress } : {}),
      softWaitingOn,
      blockReason,
      blockedBy,
      excludedBy,
      failedBy,
      failRoots,
      failAcknowledged,
      roadblock: status === 'failed' && !failAcknowledged,
      stale: !done && (r.checked || ((!!r.choice || !!r.choices?.length) && n.kind === 'decision')) && status !== 'excluded' && status !== 'cancelled',
      needsInput: !!n.input?.required && !r.value,
      metrics,
      checklist: checklistProgress(n.checklist, r),
      timing: { ...timing, overdue: timing.overdue && !done, late: timing.late && !done, upcoming: timing.upcoming && !done && (status === 'available' || status === 'locked' || status === 'blocked') },
      risk: null,
      atRiskBy: [],
      impossible: null,
    };
  }

  /* ── Backward pass: what no longer leads to anything alive ── */
  const succs = (id: string): string[] =>
    (plan.out[id] ?? [])
      .map((ei) => plan.edges[ei])
      .filter((e) => !!e && !e.implicit && !e.back)
      .map((e) => e!.to);
  const pruned = new Set(
    plan.topo.filter((id) => {
      const node = nodes[id];
      if (plan.nodes[id]?.kind === 'decision' && node?.record.decision?.discarded.length) return false;
      // A decision with discarded routes is still editable: its options can be restored,
      // even if every downstream path has become excluded. Do not let downstream
      // pruning turn that reversible choice into an inaccessible dead end.
      if (plan.nodes[id]?.kind === 'decision') return false;
      return (node?.status === 'available' || node?.status === 'locked') && succs(id).length > 0;
    }),
  );
  const isAlive = (id: string): boolean => {
    const s = nodes[id]?.status;
    return !pruned.has(id) && (s === 'done' || s === 'available' || s === 'locked' || s === 'blocked');
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of [...pruned])
      if (succs(id).some(isAlive)) {
        pruned.delete(id);
        changed = true;
      }
  }
  for (const id of [...plan.topo].reverse()) {
    if (!pruned.has(id)) continue;
    const ne = nodes[id];
    if (!ne) continue;
    const decided = succs(id)
      .map((s) => nodes[s])
      .filter((s): s is NodeEval => !!s);
    if (decided.length > 0 && decided.every((s) => s.status === 'excluded' || s.status === 'cancelled')) {
      ne.status = 'excluded';
      ne.excludedBy = decided.every((s) => s.excludedBy === 'cancel') ? 'cancel' : 'prune';
    } else {
      ne.status = 'failed';
      ne.failedBy = 'downstream';
      ne.failRoots = uniq(decided.flatMap((s) => s.failRoots));
      ne.failAcknowledged = ne.failRoots.length > 0 && ne.failRoots.every((root) => !!rec(root).failedAck);
      ne.roadblock = !ne.failAcknowledged;
    }
    ne.waitingOn = [];
    ne.timing.upcoming = false;
  }
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    const ne = nodes[id];
    if (n?.kind === 'note' && ne && n.annotates) {
      const host = nodes[n.annotates];
      if (host?.status === 'excluded' || host?.status === 'cancelled') ne.status = 'excluded';
    }
  }

  /* ── Risk (uncertain windows) and impossible steps (dates that do not fit) ── */
  const analysis = analyzeSchedule(plan, nodes, dates, now);
  for (const [id, info] of Object.entries(analysis.risks)) {
    const ne = nodes[id];
    if (ne) ne.risk = info;
    for (const a of info.affects) {
      const t = nodes[a];
      if (t && !t.atRiskBy.includes(id)) t.atRiskBy.push(id);
    }
  }
  for (const [id, info] of Object.entries(analysis.impossible)) {
    const ne = nodes[id];
    if (ne) ne.impossible = info;
  }

  /* ── Edges ── */
  const edges: EdgeStatus[] = plan.edges.map((e) => {
    if (e.kind === 'link') return 'link';
    const a = nodes[e.from];
    const b = nodes[e.to];
    if (!a || !b) return 'pending';
    if (e.back) {
      if (a.status === 'excluded' || a.status === 'cancelled') return 'excluded';
      return b.record.iteration > 0 ? 'taken' : 'pending';
    }
    const br = e.option !== null ? branch(e.from, e.option) : null;
    if (b.status === 'failed' || a.status === 'failed') return 'failed';
    if (br === 'dead' || a.status === 'excluded' || b.status === 'excluded' || a.status === 'cancelled' || b.status === 'cancelled') return 'excluded';
    const sat = e.option !== null ? br === 'taken' : a.done;
    if (sat) return b.status === 'available' ? 'active' : 'taken';
    if (br === 'suspended') return 'suspended';
    return 'pending';
  });
  const edgeMarks: Record<number, EdgeMark> = {};
  for (const e of plan.edges) if (edges[e.index] === 'failed' && (nodes[e.to]?.roadblock || nodes[e.from]?.roadblock)) edgeMarks[e.index] = 'roadblock';
  for (const ei of analysis.impossibleEdges) if (!edgeMarks[ei]) edgeMarks[ei] = 'impossible';
  for (const ei of analysis.riskEdges) if (!edgeMarks[ei]) edgeMarks[ei] = 'risk';

  /* ── Options ── */
  const options: Record<string, OptionEval[]> = {};
  for (const [id, opts] of Object.entries(plan.decisions)) {
    const ne = nodes[id];
    options[id] = opts.map((o) => {
      const hard = o.hard ? dates.resolve(o.hard) : null;
      const expired = !!hard && isPast(hard, now);
      const selected = !!ne?.choices.includes(o.label);
      const discarded = !!ne?.discarded.includes(o.label);
      return {
        uid: o.uid,
        discarded,
        label: o.label,
        exception: o.exception,
        selected,
        discarded,
        expired,
        disabled: !ne || !ne.ready || (ne.status !== 'available' && ne.status !== 'done') || discarded || (expired && !selected) || discarded,
        hard,
        note: o.note,
      };
    });
  }

  /* ── Available steps and progress ── */
  const laneOrder = new Map(plan.lanes.map((l, i) => [l.id, i]));
  const urgency = (id: string): number[] => {
    const t = nodes[id]?.timing;
    const n = plan.nodes[id];
    const hard = t?.failAt ? t.failAt.getTime() : URGENT_FAR;
    const due = t?.due ? t.due.date.getTime() : URGENT_FAR;
    const sched = t?.scheduled ? t.scheduled.date.getTime() : URGENT_FAR;
    return [Math.min(hard, due, sched), hard, n?.rank ?? 0, laneOrder.get(n?.lane ?? '') ?? 0, n?.order ?? 0];
  };
  const actionable = (id: string): boolean => {
    const n = plan.nodes[id];
    return !!n && (n.checkable || n.kind === 'decision');
  };
  /** Own line first, then the lines the step is shared with */
  const lanesOf = (id: string): string[] => {
    const n = plan.nodes[id];
    return n ? [n.lane, ...n.shared.filter((x) => x !== n.lane)] : [];
  };
  const visible = (id: string): boolean => lanesOf(id).some((l) => !lineOf(l).archived);
  const available = plan.topo
    .filter((id) => nodes[id]?.status === 'available' && actionable(id) && visible(id))
    .sort((a, b) => {
      const ua = urgency(a);
      const ub = urgency(b);
      for (let i = 0; i < ua.length; i++) {
        const d = (ua[i] ?? 0) - (ub[i] ?? 0);
        if (d !== 0) return d;
      }
      return 0;
    });

  let done = 0;
  let total = 0;
  const laneProgress = new Map<string, { done: number; total: number; available: number; pending: number; attention: boolean }>();
  for (const l of plan.lanes) laneProgress.set(l.id, { done: 0, total: 0, available: 0, pending: 0, attention: false });
  for (const id of plan.topo) {
    const ne = nodes[id];
    if (!ne) continue;
    const counted = actionable(id) && ne.status !== 'excluded' && ne.status !== 'cancelled';
    if (counted) {
      total++;
      if (ne.done) done++;
    }
    // A shared step counts in every line it belongs to
    for (const laneId of lanesOf(id)) {
      const lp = laneProgress.get(laneId);
      if (!lp) continue;
      if (ne.roadblock || (ne.timing.upcoming && ne.status !== 'done') || (ne.timing.late && ne.status !== 'failed')) lp.attention = true;
      if (ne.status === 'available' || ne.status === 'locked') lp.pending++;
      if (!counted) continue;
      lp.total++;
      if (ne.done) lp.done++;
      else if (ne.status === 'available') lp.available++;
    }
  }

  /* ── Lines ── */
  const lanes: Record<string, LaneEval> = {};
  for (const l of plan.lanes) {
    const line = lineOf(l.id);
    const lp = laneProgress.get(l.id) ?? { done: 0, total: 0, available: 0, pending: 0, attention: false };
    const goal = l.objective ? nodes[l.objective] : undefined;
    // The synthetic start line (without a goal) is complete when nothing is pending in it
    const completed = l.synthetic ? lp.pending === 0 : !!goal?.done;
    const goalDead = !!goal && (goal.status === 'failed' || goal.status === 'excluded' || goal.status === 'cancelled');
    const fullyBlocked = !completed && lp.pending === 0;
    let status: LaneStatus = 'active';
    if (line.cancelled && !completed) status = 'cancelled';
    else if (completed) status = 'completed';
    else if (goal?.status === 'failed') status = 'failed';
    else if (goalDead || fullyBlocked) status = 'blocked';
    lanes[l.id] = {
      id: l.id,
      status,
      archived: line.archived,
      collapsed: line.collapsed,
      cancelled: line.cancelled,
      canArchive: !l.synthetic && (status !== 'active' || line.archived),
      hue: l.hue,
      chroma: l.chroma,
      progress: { done: lp.done, total: lp.total, available: lp.available },
      objective: l.objective,
      completedAt: completed ? (goal?.metrics ? (dateState[goal.id]?.doneAt ?? null) : goal?.record.doneAt ?? null) : null,
      attention: lp.attention && !line.archived,
    };
  }

  const roadblocks = uniq(
    Object.values(nodes)
      .filter((ne) => ne.roadblock && (ne.failedBy === 'deadline' || ne.failedBy === 'late'))
      .map((ne) => ne.id),
  );
  const planGoal = plan.objective ? nodes[plan.objective] : undefined;

  return {
    now,
    nodes,
    edges,
    edgeMarks,
    options,
    lanes,
    available,
    suggested: available[0] ?? null,
    roadblocks,
    progress: { done, total },
    planCompleted: !!planGoal?.done,
    dates,
    xorConflicts: blocking.conflicts,
    xorOccupants: blocking.occupants,
  };
}

/** A requirement row checked against an evaluation (to explain requirements in the interface) */
export interface ReqExplainRow {
  depth: number;
  kind: 'all' | 'any' | 'not' | 'atom';
  id?: string;
  option?: string | null;
  label?: string | null;
  strong?: boolean;
  sat: boolean;
  dead: boolean;
}

/** Flattened requirement tree (to show «what is missing» with nested and/or) */
export function explainReq(plan: CompiledPlan, ev: Evaluation, e: ReqExpr | null): ReqExplainRow[] {
  const out: ReqExplainRow[] = [];
  const walk = (x: ReqExpr, depth: number): { sat: boolean; dead: boolean } => {
    if (x.op === 'atom') {
      const ne = ev.nodes[x.atom.id];
      const sat = x.atom.option !== null ? !!ne?.choices.includes(x.atom.option) : !!ne?.done;
      const deadNode = ne?.status === 'excluded' || ne?.status === 'failed' || ne?.status === 'cancelled';
      const option = x.atom.option;
      const selected = ne?.choices ?? [];
      const excludedOption = option !== null && !sat && (
        !!ne?.discarded.includes(option) ||
        !!ev.options[x.atom.id]?.find((o) => o.label === option)?.expired ||
        (plan.nodes[x.atom.id]?.selection === 'single' && selected.length > 0 && !plan.decisions[x.atom.id]?.find((o) => o.label === selected[0])?.exception)
      );
      const dead = deadNode || excludedOption;
      out.push({ depth, kind: 'atom', id: x.atom.id, option: x.atom.option, label: x.atom.label, strong: x.atom.strong, sat, dead });
      return { sat, dead };
    }
    if (x.op === 'not') {
      const idx = out.length;
      out.push({ depth, kind: 'not', sat: false, dead: false });
      const inner = walk(x.item, depth + 1);
      const row = out[idx];
      if (row) row.sat = !inner.sat;
      return { sat: !inner.sat, dead: false };
    }
    const idx = out.length;
    out.push({ depth, kind: x.op, sat: false, dead: false });
    const parts = x.items.map((i) => walk(i, depth + 1));
    const sat = x.op === 'all' ? parts.every((p) => p.sat) : parts.some((p) => p.sat);
    const dead = x.op === 'all' ? parts.some((p) => p.dead) : parts.every((p) => p.dead);
    const row = out[idx];
    if (row) {
      row.sat = sat;
      row.dead = dead;
    }
    return { sat, dead };
  };
  if (e) walk(e, 0);
  return out;
}
