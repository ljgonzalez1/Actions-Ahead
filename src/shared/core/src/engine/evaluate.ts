import { DEFAULT_PRIORITY, FAIL_GRACE_HOURS, HOUR_MS, UPCOMING_HOURS, type DecisionSelection, type Priority, type ProgressStatus } from '@plan/config';
import { addDuration, createDateResolver, daysUntil, endOfDay, hasArrived, isPast, parseLocal, startOfDay, type DateResolver, type ResolvedDate } from '../dates.ts';
import { EMPTY_RECORD, START_LANE, type ChecklistItem, type CompiledPlan, type LineStateMap, type NodeRecord, type ReqAtom, type ReqExpr, type StateMap } from '../model.ts';
import { checklistLeaves } from '../checklist.ts';
import { getCurrencyMinorDigits } from '../quantity/currencies.ts';
import { evaluateMoney, findMoneySatisfiedSince, type MoneyEvaluation } from '../quantity/money.ts';
import { evaluateQuantity, findQuantityCompletedAt, meetsQuantityThreshold, type QuantityEvaluation } from '../quantity/quantity.ts';
import { evaluateGoalPeriod, findGoalPeriod, getSeriesGoalPeriod, type GoalPeriodEvaluation } from '../recurrence/goals.ts';
import { summarizeOccurrences, type OccurrenceSummary } from '../recurrence/results.ts';
import { getSeriesEnd } from '../recurrence/series.ts';
import { analyzeSchedule, type ImpossibleInfo, type RiskInfo } from './analysis.ts';
import { applyEventBlocks, getStepWindow, type BlockSource, type ExclusiveState } from './blocking.ts';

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

/**
 * Why a step is blocked: a manual block (with its reason, maybe empty), its «blocked_if», and 
 * an active blocking event (REQ_BLOCKING_EVAL) or an occupied XOR group (with the occupant, or the
 * conflicting candidates when imported windows overlap without a legitimate occupant).
 */
export type BlockReason =
  | { kind: 'manual'; text: string }
  | { kind: 'condition' }
  | { kind: 'event'; sources: string[]; until: Date | null; reason: string | null }
  | { kind: 'exclusive'; group: string; occupant: string | null; conflict: string[] };

/** Decision state (REQ_DECISION_ROUTES_MODEL, REQ_DECISION_DISCARD_MODEL) */
export interface DecisionEval {
  selection: DecisionSelection;
  /** Chosen (confirmed) options */
  chosen: string[];
  /** Discarded options (never chosen) */
  discarded: string[];
  /** Options neither chosen nor discarded (still to evaluate while the decision is open) */
  pending: string[];
  /** Single: an option is chosen · multiple: the selection was closed */
  closed: boolean;
}

/** A recurring step (REQ_RECURRENCE_MODEL, REQ_RECURRENCE_COMPLETION, REQ_MATH_ACCOUNTS) */
export interface SeriesEval {
  summary: OccurrenceSummary;
  /** The goal in its current period (or the whole series), when it has one */
  goal: GoalPeriodEvaluation | null;
  /** A finite series whose last occurrence already started */
  ended: boolean;
}

/** A retry loop (REQ_LOOP_EXIT) */
export interface RetryEval {
  /** Number of the current attempt (1 = first) */
  attempt: number;
  failures: number;
  max: number;
  exhausted: boolean;
}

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
  /** Its requirements are met and no manual block nor «blocked_if» holds it: ready apart from the active blocking events and XOR groups */
  readyExceptEvents: boolean;
  record: NodeRecord;
  choice: string | null;
  /** Requirements not met yet (keys) */
  waitingOn: string[];
  softWaitingOn: string[];
  /** Manual or conditional block */
  blockReason: BlockReason | null;
  /** route: a branch not taken · discard: its option was discarded · prune · cancel */
  excludedBy: 'route' | 'discard' | 'prune' | 'cancel' | null;
  /** Forced (marked as failed), attempts (a retry loop ran out), goal (a count goal became impossible) */
  failedBy: 'deadline' | 'late' | 'upstream' | 'downstream' | 'forced' | 'attempts' | 'goal' | null;
  /** Root steps whose failure explains this failure */
  failRoots: string[];
  /** The user accepted the failure (of all its root steps) */
  failAcknowledged: boolean;
  /** Route affected by a failure not accepted yet: highlighted */
  roadblock: boolean;
  stale: boolean;
  needsInput: boolean;
  /** Its checklist: items (without sub-items) done and in total; null without a checklist */
  checklist: { done: number; total: number } | null;
  timing: NodeTimingEval;
  risk: RiskInfo | null;
  /** Other steps that put this one at risk */
  atRiskBy: string[];
  impossible: ImpossibleInfo | null;
  /* ──  */
  /** Persisted progress (REQ_DOING_MODEL): pending, doing, done, cancelled or failed; the availability is `status` */
  progress: ProgressStatus;
  /** Started and not done yet */
  doing: boolean;
  startedAt: string | null;
  /** Cancelled by the person or by its line */
  cancelledBy: 'user' | 'line' | null;
  /** Effective priority (REQ_PRIORITY_EDIT) and whether it comes from its line */
  priority: Priority;
  priorityInherited: boolean;
  quantity: QuantityEvaluation | null;
  money: MoneyEvaluation | null;
  series: SeriesEval | null;
  retry: RetryEval | null;
  /** Active blocking events that block it (REQ_BLOCKING_EVAL) */
  blockedBy: BlockSource[];
  /** Its XOR group: the occupant (maybe itself) and the conflicting candidates */
  exclusive: { group: string; occupant: string | null; conflict: string[] } | null;
  /** Rules broken with a confirmed exception (REQ_FORCE_STATE) */
  exception: string[] | null;
  /**
   * An automatic completion that an active blocking event or XOR occupant holds back
   * (REQ_BLOCKING_EVAL): it would be done by itself, but that happened while the block was on, so
   * it waits (blocked, not done) and completes once the block is released.
   */
  held: boolean;
}

export interface OptionEval {
  label: string;
  exception: boolean;
  selected: boolean;
  /** Discarded (never chosen; restorable) */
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
  /** State of every decision */
  decisions: Record<string, DecisionEval>;
  /** XOR groups (occupant and conflicts) by key */
  exclusives: Record<string, ExclusiveState>;
  lanes: Record<string, LaneEval>;
  available: string[];
  suggested: string | null;
  /** Failed root steps not accepted */
  roadblocks: string[];
  progress: { done: number; total: number };
  planCompleted: boolean;
  dates: DateResolver;
}

type Branch = 'open' | 'taken' | 'suspended' | 'dead';
type DeadReason = 'route' | 'cancel' | 'fail' | 'discard';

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
const NOTHING_HELD: ReadonlySet<string> = new Set();
/** Passes over a plan whose held completions keep changing before the cycle rule settles them */
const MAX_HOLD_PASSES = 8;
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
const endMs = (d: ResolvedDate): number => (d.dateOnly ? endOfDay(d.date) : d.date).getTime();

export function evaluatePlan(plan: CompiledPlan, state: StateMap, now: Date, lineStates: LineStateMap = {}): Evaluation {
  const rec = (id: string): NodeRecord => state[id] ?? EMPTY_RECORD;
  // The state of one pass over the plan (a new pass starts them again: see «Held completions» below)
  let nodes: Record<string, NodeEval> = {};
  /** Effective chosen options of every decision (a set; single decisions have at most one) */
  const effChosen = new Map<string, string[]>();
  let decisionsEval: Record<string, DecisionEval> = {};
  let dates: DateResolver = createDateResolver(plan, state, now, { evaluated: true });
  /** Automatic completions of the pass (derived, without a record of the person): when each happened, computed on demand */
  let completions = new Map<string, () => number>();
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

  /**
   * State of the branch of an option (REQ_DECISION_ROUTES_MODEL): evaluated by membership of the
   * chosen set. A discarded option is dead; discarding never closes the decision, so the others stay
   * open. Single: once one is chosen the others die (or wait, after a detour). Multiple: the others
   * stay open until the selection is closed.
   */
  const branch = (decision: string, label: string): Branch => {
    const de = nodes[decision];
    if (!de || de.status === 'excluded' || de.status === 'failed' || de.status === 'cancelled') return 'dead';
    const chosen = effChosen.get(decision) ?? [];
    const d = decisionsEval[decision];
    if (chosen.includes(label)) return 'taken';
    if (d?.discarded.includes(label)) return 'dead';
    if (!chosen.length) return optionExpired(decision, label) ? 'dead' : 'open';
    if (d?.selection === 'multiple') return d.closed || optionExpired(decision, label) ? 'dead' : 'open';
    const detour = plan.decisions[decision]?.find((o) => chosen.includes(o.label) && o.exception);
    if (detour && !optionExpired(decision, label)) return 'suspended';
    return 'dead';
  };

  const thresholdMet = atomThresholdMet;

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
          const discarded = !!decisionsEval[a.id]?.discarded.includes(a.option);
          const info =
            ne.status === 'failed' || ne.status === 'cancelled'
              ? deadInfo(a.id)
              : discarded
                ? { deadBy: ['discard' as DeadReason], failRoots: [] }
                : optionExpired(a.id, a.option) && !ne.done
                  ? { deadBy: ['fail' as DeadReason], failRoots: [a.id] }
                  : { deadBy: ['route' as DeadReason], failRoots: [] };
          return { sat: false, dead: true, ...info, suspended: false, waiting: [] };
        }
        return { sat, ...NOT_DEAD, suspended: b === 'suspended', waiting: sat ? [] : [a.id] };
      }
      const dead = ne.status === 'excluded' || ne.status === 'failed' || ne.status === 'cancelled';
      if (dead) return { sat: false, dead: true, ...deadInfo(a.id), suspended: false, waiting: [] };
      // A partial threshold or the money measure; otherwise the step must be done (doing is not done)
      const sat = a.min || a.measure ? thresholdMet(a, ne) : ne.done;
      return { sat, ...NOT_DEAD, suspended: false, waiting: sat ? [] : [a.id] };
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
    const t = plan.nodes[id]?.timing;
    const scheduled = dates.resolve(t?.date);
    const scheduledEnd = dates.resolve(t?.dateEnd);
    const end = scheduledEnd ?? (scheduled && t?.duration ? addDuration(scheduled, t.duration, dates.calendar) : scheduled);
    const notBefore = dates.resolve(t?.notBefore);
    const due = dates.resolve(t?.due);
    const hard = dates.resolve(t?.hard);
    const autoAt = dates.resolve(t?.auto);
    const expectFrom = dates.resolve(t?.expectFrom);
    const expectTo = dates.resolve(t?.expectTo);
    const doneAt = r.doneAt ? dates.field(id, 'done') : null;
    const validUntil = doneAt && t?.validity ? addDuration(doneAt, t.validity, dates.calendar) : null;
    const nearest = [due, hard].filter((d): d is ResolvedDate => !!d && !isPast(d, now));
    const daysLeft = nearest.length ? Math.min(...nearest.map((d) => daysUntil(d, now))) : null;
    // Fails FAIL_GRACE_HOURS after its date (when it is something the user checks) or when its hard deadline passes
    const lateAt = actionable && end ? endMs(end) + FAIL_GRACE_HOURS * HOUR_MS : null;
    const hardAt = hard ? endMs(hard) : null;
    const failCandidates = [lateAt, hardAt].filter((x): x is number => x !== null);
    const failAt = failCandidates.length ? new Date(Math.min(...failCandidates)) : null;
    const soonRef = [scheduled, due, hard].filter((d): d is ResolvedDate => !!d);
    const upcoming = soonRef.some((d) => {
      const start = (d.dateOnly ? new Date(d.date.getFullYear(), d.date.getMonth(), d.date.getDate()) : d.date).getTime();
      return endMs(d) >= now.getTime() && start <= now.getTime() + UPCOMING_HOURS * HOUR_MS;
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
      notYet: !!notBefore && !hasArrived(notBefore, now),
      upcoming,
    };
  };

  /** Earliest moment a requirement was met (-Infinity: since always, or unknown), or null while it is not */
  const metAt = (e: ReqExpr | null): number | null => {
    if (!e) return Number.NEGATIVE_INFINITY;
    if (e.op === 'atom') {
      const ne = nodes[e.atom.id];
      const ok = e.atom.option !== null ? (effChosen.get(e.atom.id) ?? []).includes(e.atom.option) : e.atom.min || e.atom.measure ? !!ne && thresholdMet(e.atom, ne) : !!ne?.done;
      if (!ok) return null;
      if (e.atom.min || e.atom.measure) return Number.NEGATIVE_INFINITY;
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
    const startMsOf = (d: ResolvedDate): number => (d.dateOnly ? startOfDay(d.date) : d.date).getTime();
    let from: ResolvedDate | null = null;
    let until: number | null = null;
    if (timing.autoAt) from = timing.autoAt;
    else if (kind === 'wait' && timing.scheduled) {
      from = timing.scheduled;
      if (timing.scheduledEnd) until = endMs(timing.scheduledEnd);
    }
    if (!from || now.getTime() < startMsOf(from)) return null;
    const met = metAt(req);
    if (met === null) return null;
    if (until !== null && met > until) return null;
    const at = Math.max(startMsOf(from), met);
    return at === startMsOf(from) ? from : { date: new Date(at), dateOnly: false };
  };

  /** Moment of a recorded time («YYYY-MM-DD[ HH:mm]» or an instant; a whole day counts from its start), or null */
  const timeOf = (at: string): number | null => {
    const d = parseLocal(at);
    return d ? (d.dateOnly ? startOfDay(d.date) : d.date).getTime() : null;
  };
  /** The latest of several moments (-Infinity: unknown) */
  const latest = (...xs: Array<number | null>): number => Math.max(Number.NEGATIVE_INFINITY, ...xs.map((x) => x ?? Number.NEGATIVE_INFINITY));

  const laneOfKey = new Map(plan.lanes.map((l) => [l.id, l]));

  /**
   * One pass over the plan: forward (topological), backward (pruning), notes, then the blocking
   * events and XOR groups. The automatic completions in `held` are held back: they are not done.
   */
  const runPass = (held: ReadonlySet<string>, fresh: boolean): Record<string, ExclusiveState> => {
    if (!fresh) {
      nodes = {};
      effChosen.clear();
      decisionsEval = {};
      dates = createDateResolver(plan, state, now, { evaluated: true });
      completions = new Map();
    }
    /* ── Forward pass ── */
    for (const id of plan.topo) {
      const n = plan.nodes[id];
      if (!n) continue;
      const r = rec(id);
      const actionable = n.checkable || n.kind === 'decision';
      const phase = r.phase ?? null;
      const doingRec = phase === 'doing' && !r.checked;
      // A step in «doing» does not fail for lack of marks (it is being done); its hard deadline still applies
      const timing = timingOf(id, r, actionable && !doingRec && !n.recurrence);
      const req = evalReq(n.req);
      const line = n.lane === START_LANE ? null : lineOf(n.lane);
      const manual = n.block !== null;
      const cond = n.blockIf ? evalReq(n.blockIf).sat : false;
      const blockReason: BlockReason | null = manual ? { kind: 'manual', text: n.block ?? '' } : cond ? { kind: 'condition' } : null;
      const ready = !req.dead && req.sat && !blockReason;
      /** A confirmed exception (REQ_FORCE_STATE) keeps a forced «done» even when its rules are not met */
      const exception = r.exception?.rules.length ? [...r.exception.rules] : null;

      // Measures of the step (REQ_PARTIAL_MODEL, REQ_MONEY_MODEL)
      const quantity = n.quantity ? evaluateQuantity(n.quantity, r.contributions ?? []) : null;
      const money = n.money ? evaluateMoney(n.money, r.money ?? []) : null;
      // Recurrence (REQ_RECURRENCE_MODEL, REQ_MATH_ACCOUNTS)
      let series: SeriesEval | null = null;
      if (n.recurrence) {
        const rule = n.recurrence;
        const summary = summarizeOccurrences(rule, r.occurrences ?? {}, now);
        const end = getSeriesEnd(rule);
        const ended = !!end && end.getTime() <= now.getTime() && !summary.next;
        let goal: GoalPeriodEvaluation | null = null;
        if (n.goal) {
          const period = n.goal.period ? findGoalPeriod(rule, n.goal, now) : getSeriesGoalPeriod(rule);
          goal = period ? evaluateGoalPeriod(rule, n.goal, r.occurrences ?? {}, period, now) : null;
        }
        series = { summary, goal, ended };
      }
      // Retry loop (REQ_LOOP_EXIT)
      let retry: RetryEval | null = null;
      if (n.retry) {
        const failures = (r.attempts ?? []).filter((a) => a.outcome === 'failed').length;
        retry = { attempt: failures + 1, failures, max: n.retry.maxAttempts, exhausted: failures >= n.retry.maxAttempts };
      }

      const softWaitingOn = n.soft.filter((s) => !nodes[s]?.done);
      let chosen: string[] = [];
      let done = false;
      /** An automatic completion: when it happened (on demand) and the done date it gives the step, when it has one */
      let completion: { moment: () => number; doneDate: ResolvedDate | null } | null = null;
      switch (n.kind) {
        case 'start':
          done = true;
          break;
        case 'note':
          break;
        case 'decision': {
          // REQ_DECISION_ROUTES_MODEL / REQ_DECISION_DISCARD_MODEL: chosen, discarded and pending options
          const labels = (plan.decisions[id] ?? []).map((o) => o.label);
          const selection: DecisionSelection = n.selection ?? 'single';
          const picked = uniq([...(r.chosen ?? []), ...(r.choice ? [r.choice] : [])]).filter((x) => labels.includes(x));
          const discarded = uniq(r.discarded ?? []).filter((x) => labels.includes(x) && !picked.includes(x));
          // Single decisions with several chosen options (a change of cardinality): none counts until resolved
          const valid = selection === 'single' ? (picked.length === 1 ? picked : []) : picked;
          chosen = ready ? valid : [];
          const closed = selection === 'single' ? chosen.length === 1 : !!r.closed && chosen.length > 0;
          decisionsEval[id] = { selection, chosen: valid, discarded, pending: labels.filter((x) => !valid.includes(x) && !discarded.includes(x)), closed: selection === 'single' ? valid.length === 1 : !!r.closed && valid.length > 0 };
          done = closed || (r.checked && !!exception);
          break;
        }
        default: {
          const forced = r.checked && !!exception;
          if (n.recurrence) {
            // A recurring step: done when its goal is achieved, or when its finite series ended with every occurrence settled
            const g = series?.goal;
            const settled = !!series && series.ended && series.summary.pending === 0 && series.summary.doing === 0;
            const rule = n.recurrence;
            done = ready && ((!!g && !n.goal?.period && g.status === 'achieved') || (!!n.goal?.period && !!series?.ended) || (!n.goal && settled));
            if (forced) done = true;
            else if (done) completion = { moment: () => latest(metAt(n.req), series?.ended ? (getSeriesEnd(rule)?.getTime() ?? null) : null), doneDate: null };
          } else if (quantity) {
            const spec = n.quantity;
            done = (ready && quantity.complete) || forced;
            if (done && !forced && spec) completion = { moment: () => latest(metAt(n.req), findQuantityCompletedAt(spec, r.contributions ?? [], timeOf)), doneDate: null };
          } else if (money) {
            const spec = n.money;
            done = (ready && money.satisfied) || forced;
            if (done && !forced && spec) completion = { moment: () => latest(metAt(n.req), findMoneySatisfiedSince(spec, r.money ?? [], timeOf)), doneDate: null };
          } else if (n.auto) {
            done = ready || forced;
            // REQ_DATES_BUSINESS_DAYS: a milestone or junction is done at the instant its requirements were
            // met («all»: the last of them; «any»: the route that met it first), so «M.done + 5 bd» counts from there
            if (done) {
              const met = metAt(n.req);
              const doneDate: ResolvedDate | null = !r.doneAt && met !== null && Number.isFinite(met) ? { date: new Date(met), dateOnly: false } : null;
              if (!r.checked) completion = { moment: () => met ?? Number.NEGATIVE_INFINITY, doneDate };
              else if (doneDate) dates.setDone(id, doneDate);
            }
          }
          else if (r.checked) done = ready || !!exception;
          else if (n.retry?.until && ready && evalReq(n.retry.until).sat) {
            // Exit by condition of a retry loop: completes when its condition holds
            done = true;
            const met = metAt(n.retry.until);
            completion = { moment: () => latest(metAt(n.req), met), doneDate: met !== null && Number.isFinite(met) ? { date: new Date(met), dateOnly: false } : null };
          } else if (phase !== 'cancelled' && phase !== 'failed') {
            // Completes by itself (REQ_WAITS_AUTO): «auto_complete», or a wait with a fixed time.
            // A cancelled timer keeps its result when its time comes (REQ_TIMERS_FORCE)
            const at = ready ? selfCompletion(n.kind, timing, n.req) : null;
            done = at !== null;
            if (at) completion = { moment: () => (at.dateOnly ? startOfDay(at.date) : at.date).getTime(), doneDate: at };
          }
        }
      }
      // Held completions (REQ_BLOCKING_EVAL): an automatic completion that an active block holds back is not done
      const heldNow = completion !== null && held.has(id);
      if (completion) {
        completions.set(id, completion.moment);
        if (heldNow) done = false;
        else if (completion.doneDate) dates.setDone(id, completion.doneDate);
      }
      effChosen.set(id, chosen);

      let status: NodeStatus;
      let excludedBy: NodeEval['excludedBy'] = null;
      let failedBy: NodeEval['failedBy'] = null;
      let failRoots: string[] = [];
      let cancelledBy: NodeEval['cancelledBy'] = null;
      if (n.kind === 'note') status = 'info';
      else if (done) status = 'done';
      else if (phase === 'cancelled') {
        // REQ_CANCEL_NODE: cancelled by the person (different from failed and from done)
        status = 'cancelled';
        excludedBy = 'cancel';
        cancelledBy = 'user';
      } else if (phase === 'failed') {
        status = 'failed';
        failedBy = 'forced';
        failRoots = [id];
      } else if (line?.cancelled) {
        status = 'cancelled';
        excludedBy = 'cancel';
        cancelledBy = 'line';
      } else if (req.dead && req.deadBy.includes('fail')) {
        status = 'failed';
        failedBy = 'upstream';
        failRoots = req.failRoots;
      } else if (req.dead) {
        status = 'excluded';
        excludedBy = req.deadBy.includes('cancel') ? 'cancel' : req.deadBy.every((d) => d === 'discard') ? 'discard' : 'route';
      } else if (retry?.exhausted) {
        status = 'failed';
        failedBy = 'attempts';
        failRoots = [id];
      } else if (series?.goal && !n.goal?.period && series.goal.status === 'impossible') {
        status = 'failed';
        failedBy = 'goal';
        failRoots = [id];
      } else if (!heldNow && timing.failAt && now.getTime() > timing.failAt.getTime()) {
        // (a held completion happened in time: only its block keeps it waiting)
        status = 'failed';
        failedBy = timing.hard && endMs(timing.hard) === timing.failAt.getTime() ? 'deadline' : 'late';
        failRoots = [id];
      } else if (blockReason) status = 'blocked';
      else if (ready) status = 'available';
      else status = 'locked';

      if (status === 'cancelled') effChosen.set(id, []);
      const failAcknowledged = failRoots.length > 0 && failRoots.every((root) => !!rec(root).failedAck);
      const doing = doingRec && !done && (status === 'available' || status === 'locked' || status === 'blocked');
      const own = n.priority ?? null;
      const lanePriority = laneOfKey.get(n.lane)?.priority ?? DEFAULT_PRIORITY;
      const progress: ProgressStatus = done ? 'done' : phase === 'cancelled' ? 'cancelled' : phase === 'failed' ? 'failed' : doingRec ? 'doing' : 'pending';
      const firstChosen = status === 'cancelled' ? null : (chosen[0] ?? null);

      nodes[id] = {
        id,
        status,
        done,
        ready,
        readyExceptEvents: ready,
        record: r,
        choice: firstChosen,
        waitingOn: req.dead ? [] : uniq(req.waiting),
        softWaitingOn,
        blockReason,
        excludedBy,
        failedBy,
        failRoots,
        failAcknowledged,
        roadblock: status === 'failed' && !failAcknowledged,
        stale: !done && (r.checked || ((!!r.choice || !!r.chosen?.length) && n.kind === 'decision')) && status !== 'excluded' && status !== 'cancelled',
        needsInput: !!n.input?.required && !r.value,
        checklist: checklistProgress(n.checklist, r),
        timing: { ...timing, overdue: timing.overdue && !done, late: timing.late && !done, upcoming: timing.upcoming && !done && (status === 'available' || status === 'locked' || status === 'blocked') },
        risk: null,
        atRiskBy: [],
        impossible: null,
        progress,
        doing,
        startedAt: r.startedAt ?? null,
        cancelledBy,
        priority: own ?? lanePriority,
        priorityInherited: own === null,
        quantity,
        money,
        series,
        retry,
        blockedBy: [],
        exclusive: null,
        exception,
        held: heldNow,
      };
    }

    /* ── Backward pass: what no longer leads to anything alive ── */
    const succs = (id: string): string[] =>
      (plan.out[id] ?? [])
        .map((ei) => plan.edges[ei])
        .filter((e) => !!e && !e.implicit && !e.back)
        .map((e) => e!.to);
    // A pending step (available or locked) with successors is pruned when none of them is alive. One
    // pass in reverse topological order (every successor is decided before its requirements), the
    // same result as iterating to a fixed point but linear in the edges (REQ_SCALE_DATA).
    const pruned = new Set<string>();
    const alive = new Map<string, boolean>();
    for (let i = plan.topo.length - 1; i >= 0; i--) {
      const id = plan.topo[i] as string;
      const s = nodes[id]?.status;
      if (s === 'done' || s === 'blocked') alive.set(id, true);
      else if (s === 'available' || s === 'locked') {
        const next = succs(id);
        const ok = next.length === 0 || next.some((x) => alive.get(x) === true);
        alive.set(id, ok);
        if (!ok) pruned.add(id);
      } else alive.set(id, false);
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

    /* ── blocking events and XOR groups (REQ_BLOCKING_EVAL) ── */
    return applyEventBlocks(plan, nodes, now);
  };

  /* ── Held completions (REQ_BLOCKING_EVAL) ──
   * A step completes by itself (a milestone, a wait, «auto_complete», the exit of a retry loop, a
   * quantity or money that is reached, a series that ends) only while nothing blocks it. The blocks
   * are known after a pass, so a pass is followed by a check: an automatic completion that happened
   * at or after the start of the block that is active on its step now is held back, and the plan is
   * evaluated again without it (its successors wait too). One that happened before the block began
   * is history and stays. Without blocks there is a single pass. */
  const doingSince = (ne: NodeEval): number => {
    for (const raw of [ne.startedAt, ne.record.updatedAt]) {
      const t = raw ? Date.parse(raw) : Number.NaN;
      if (Number.isFinite(t)) return t;
    }
    return now.getTime();
  };
  /** When a step became able to act on its own: just after its requirements were met (what met them happened first) */
  const readySince = (id: string): number => {
    const met = metAt(plan.nodes[id]?.req ?? null);
    return met === null ? Number.POSITIVE_INFINITY : met + 1;
  };
  /** When an active blocking event began: entering doing, or its window once it could act (doing or ready) */
  const activeSince = (controller: string): number => {
    const ne = nodes[controller];
    const rule = plan.nodes[controller]?.blocks;
    if (!ne || !rule) return now.getTime();
    if (rule.activation === 'doing') return doingSince(ne);
    const eligible = Math.min(ne.doing ? doingSince(ne) : Number.POSITIVE_INFINITY, readySince(controller));
    const w = getStepWindow(ne);
    return Math.max(w ? w.start.getTime() : Number.NEGATIVE_INFINITY, eligible === Number.POSITIVE_INFINITY ? now.getTime() : eligible);
  };
  /** When the occupant of an XOR group took it: entering doing, or its window (once ready, when that was later) */
  const occupiedSince = (occupant: string): number => {
    const ne = nodes[occupant];
    if (!ne) return now.getTime();
    if (ne.doing) return doingSince(ne);
    const w = getStepWindow(ne);
    const ready = readySince(occupant);
    return Math.max(w ? w.start.getTime() : Number.NEGATIVE_INFINITY, Number.isFinite(ready) ? ready : Number.NEGATIVE_INFINITY);
  };
  /** When the blocks active on a step now began (the earliest of them), or null when nothing blocks it */
  const blockStart = (id: string): number | null => {
    const ne = nodes[id];
    if (!ne) return null;
    const starts = ne.blockedBy.map((b) => activeSince(b.controller));
    const occupant = ne.exclusive?.occupant ?? null;
    if (occupant && occupant !== id) starts.push(occupiedSince(occupant));
    return starts.length ? Math.min(...starts) : null;
  };
  /** The automatic completions of the last pass that happened while a block active now was on */
  const findHeld = (): Set<string> => {
    const out = new Set<string>();
    for (const [id, momentOf] of completions) {
      const since = blockStart(id);
      if (since === null) continue;
      const at = momentOf();
      if (Number.isFinite(at) && at >= since) out.add(id);
    }
    return out;
  };
  const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));

  let exclusives = runPass(NOTHING_HELD, true);
  let held = findHeld();
  if (held.size) {
    // Holding a completion can release or add blocks downstream, so it is repeated until it settles. A
    // completion that is held only while it counts as done (its own block came from it) happened
    // before that block: when the passes go round in a cycle, only what every set of the cycle
    // holds stays held.
    const seen: Array<Set<string>> = [new Set(), held];
    for (;;) {
      exclusives = runPass(held, false);
      const next = findHeld();
      if (sameSet(next, held)) break;
      const again = seen.findIndex((x) => sameSet(x, next));
      if (again >= 0 || seen.length > MAX_HOLD_PASSES) {
        const cycle = again >= 0 ? seen.slice(again) : [next];
        held = new Set([...held].filter((id) => cycle.every((x) => x.has(id))));
        exclusives = runPass(held, false);
        break;
      }
      seen.push(next);
      held = next;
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
      const d = decisionsEval[id];
      const selected = !!ne && ne.status !== 'cancelled' && !!d?.chosen.includes(o.label) && ne.ready;
      const discarded = !!d?.discarded.includes(o.label);
      return {
        label: o.label,
        exception: o.exception,
        selected,
        discarded,
        expired,
        disabled: !ne || ne.status === 'excluded' || ne.status === 'failed' || ne.status === 'cancelled' || !ne.ready || (expired && !selected) || discarded,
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
      completedAt: completed ? (goal?.record.doneAt ?? null) : null,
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
    decisions: decisionsEval,
    exclusives,
    lanes,
    available,
    suggested: available[0] ?? null,
    roadblocks,
    progress: { done, total },
    planCompleted: !!planGoal?.done,
    dates,
  };
}

/** A partial requirement (REQ_PARTIAL_MODEL) or the money measure (REQ_MONEY_MODEL) of a step, now */
export function atomThresholdMet(a: ReqAtom, ne: NodeEval): boolean {
  if (ne.money) {
    const m = ne.money;
    if (a.measure === 'available') return m.fundsReady;
    const measured = BigInt(m.mode === 'payment' ? m.paidMinor : m.freeMinor);
    if (!a.min) return m.satisfied;
    if (a.min.percent) return measured * 1_000_000n >= BigInt(Math.round(a.min.amount * 10_000)) * BigInt(m.requiredMinor);
    return measured >= BigInt(Math.round(a.min.amount * 10 ** getCurrencyMinorDigits(m.currency)));
  }
  if (ne.quantity && a.min) return meetsQuantityThreshold(ne.quantity, a.min.percent ? { percent: a.min.amount } : { amount: a.min.amount });
  return ne.done;
}

/**
 * Whether one requirement atom holds in an evaluation, as the engine decides it: an option among
 * those chosen (a multiple decision may have several), a partial threshold or the money measure,
 * else the step done.
 */
export function atomMet(ev: Evaluation, a: ReqAtom): boolean {
  const ne = ev.nodes[a.id];
  if (!ne) return false;
  if (a.option !== null) return ne.status !== 'cancelled' && (ev.decisions[a.id]?.chosen ?? (ne.choice ? [ne.choice] : [])).includes(a.option);
  if (ne.status === 'excluded' || ne.status === 'failed' || ne.status === 'cancelled') return false;
  return a.min || a.measure ? atomThresholdMet(a, ne) : ne.done;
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
      const choice = ne?.choice ?? null;
      const sat = x.atom.option !== null ? choice === x.atom.option : !!ne?.done;
      const deadNode = ne?.status === 'excluded' || ne?.status === 'failed' || ne?.status === 'cancelled';
      const dead = deadNode || (x.atom.option !== null && choice !== null && choice !== x.atom.option && !plan.decisions[x.atom.id]?.find((o) => o.label === choice)?.exception);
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
