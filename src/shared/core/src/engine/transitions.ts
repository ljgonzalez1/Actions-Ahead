import type { ProgressStatus } from '@plan/config';
import { startOfDay } from '../dates.ts';
import type { CompiledPlan, LineStateMap, NodePatch, Op, StateMap } from '../model.ts';
import { hashText } from '../uid.ts';
import { applyOps } from './actions.ts';
import { getStepWindow } from './blocking.ts';
import { explainBlock, type BlockExplanation } from './diagnose.ts';
import { evaluatePlan, type Evaluation, type NodeEval } from './evaluate.ts';
import { isStateAllowed } from './states.ts';

/**
 * Transitions with a review of the rules (REQ_FORCE_STATE, REQ_CANCEL_NODE, REQ_TIMERS_FORCE,
 * REQ_TIMERS_AUTO). Pure: the client shows the preview, the server re-validates the commit against
 * the revision it holds and persists the audit (who, when, which rules, what changed).
 *
 *   previewTransition → what would change: the rules the step would break, which of them can be
 *     confirmed as an exception, which cannot (an occupied XOR group, a route not taken, missing
 *     requirements: those are resolved at their origin, with the explanation of explainBlock), the
 *     effects on the other steps (now available, blocked, excluded, failed; successors that keep an
 *     alternative still open), the operations and a digest of all of it.
 *   validateTransitionCommit → the same preview on the current revision: ok when the exceptions the
 *     person confirmed cover the rules broken now and the digest is unchanged; otherwise
 *     «needs-reconfirm» (the situation changed between preview and commit) or «forbidden».
 */

/** Rules a transition may break on the step itself */
export type BrokenRule =
  | 'requirements' // its requirements are not met (resolved upstream, never forced)
  | 'excluded' // it is on a route not taken (choose that route first)
  | 'line-cancelled' // its line is cancelled (reopen the line first)
  | 'exclusive' // its XOR group is occupied by another step (never two occupants)
  | 'blocked' // a manual block or its «blocked_if»
  | 'event-block' // an active blocking event
  | 'not-before' // its «not before» has not arrived
  | 'deadline' // its hard deadline passed
  | 'late' // its date passed long ago (more than the grace hours)
  | 'checklist' // items of its checklist pending
  | 'quantity' // its quantity is not reached
  | 'payment' // the payment is not confirmed (or the money not available)
  | 'input' // the value it asks for is missing
  | 'timer-early'; // a timer completed before its time

/** Rules that a confirmed exception can never override */
export const UNFORCEABLE_RULES: ReadonlySet<BrokenRule> = new Set(['requirements', 'excluded', 'line-cancelled', 'exclusive']);

export interface TransitionRequest {
  nodeId: string;
  to: ProgressStatus;
  /** Effective instant of a «done» (ISO), when it is not now */
  at?: string;
  reason?: string | null;
}

export interface TransitionEffects {
  /** Steps that become available */
  nowAvailable: string[];
  /** Steps that become blocked or locked */
  nowWaiting: string[];
  /** Steps that leave the route (excluded or cancelled) */
  nowExcluded: string[];
  nowFailed: string[];
  /** Direct successors that still have a satisfiable alternative (they stay open) */
  stillOpen: string[];
  /** Steps whose computed dates change */
  datesChanged: string[];
}

export interface TransitionPreview {
  nodeId: string;
  from: ProgressStatus;
  to: ProgressStatus;
  /** The kind of step admits the state */
  allowed: boolean;
  /** Nothing is broken: a normal transition */
  normal: boolean;
  brokenRules: BrokenRule[];
  /** Broken rules a confirmed exception can override */
  exceptionsNeeded: BrokenRule[];
  /** Broken rules that cannot be overridden */
  forbidden: BrokenRule[];
  /** How to resolve the impediments at their origin (requirements, routes) */
  explanation: BlockExplanation | null;
  effects: TransitionEffects;
  ops: Op[];
  /** Digest of the rules and effects (the commit must see the same one) */
  digest: string;
}

function rulesFor(plan: CompiledPlan, ev: Evaluation, id: string, to: ProgressStatus): BrokenRule[] {
  const n = plan.nodes[id];
  const ne = ev.nodes[id];
  if (!n || !ne) return [];
  const out: BrokenRule[] = [];
  if (to === 'done' || to === 'doing') {
    if (ne.status === 'excluded') out.push('excluded');
    if (ne.cancelledBy === 'line') out.push('line-cancelled');
    if (ne.failedBy === 'upstream' || (!ne.ready && ne.waitingOn.length) || (ne.status === 'locked' && !ne.ready)) out.push('requirements');
    if (ne.blockReason?.kind === 'manual' || ne.blockReason?.kind === 'condition') out.push('blocked');
    if (ne.blockReason?.kind === 'event') out.push('event-block');
    if (ne.exclusive && ne.exclusive.occupant !== null && ne.exclusive.occupant !== id) out.push('exclusive');
    if (ne.timing.notYet) out.push('not-before');
  }
  if (to === 'done') {
    if (ne.failedBy === 'deadline') out.push('deadline');
    if (ne.failedBy === 'late') out.push('late');
    if (ne.checklist && ne.checklist.done < ne.checklist.total) out.push('checklist');
    if (ne.quantity && !ne.quantity.complete) out.push('quantity');
    if (ne.money && !ne.money.satisfied) out.push('payment');
    if (ne.needsInput) out.push('input');
    if (n.kind === 'wait' && !ne.done && (ne.timing.autoAt || ne.timing.scheduled) && ev.now.getTime() < startOfDay((ne.timing.autoAt ?? ne.timing.scheduled)!.date).getTime()) out.push('timer-early');
  }
  return [...new Set(out)];
}

function opsFor(plan: CompiledPlan, ev: Evaluation, req: TransitionRequest, exceptions: BrokenRule[]): Op[] {
  const n = plan.nodes[req.nodeId];
  if (!n) return [];
  const id = n.id;
  const at = req.at ?? ev.now.toISOString();
  let patch: NodePatch;
  switch (req.to) {
    case 'pending':
      patch = n.kind === 'decision' ? { choice: null, chosen: [], closed: false, phase: null, exception: null } : { checked: false, phase: null, exception: null };
      break;
    case 'doing':
      patch = { phase: 'doing', checked: false };
      break;
    case 'done':
      patch = { checked: true, phase: null, ...(req.at ? { doneAt: req.at } : {}), ...(exceptions.length ? { exception: { rules: exceptions, at, reason: req.reason ?? null } } : {}) };
      break;
    case 'cancelled':
      patch = { phase: 'cancelled', checked: false };
      break;
    case 'failed':
      patch = { phase: 'failed', checked: false };
      break;
  }
  const action: Op['action'] = req.to === 'done' ? (exceptions.length ? 'force' : 'check') : req.to === 'doing' ? 'start' : req.to === 'cancelled' ? 'cancel' : req.to === 'failed' ? 'fail' : 'undo';
  return [{ nodeId: id, action, patch }];
}

const DATE_KEYS = ['scheduled', 'end', 'due', 'hard', 'notBefore', 'autoAt'] as const;
const dateSig = (ne: NodeEval | undefined): string => (ne ? DATE_KEYS.map((k) => ne.timing[k]?.date.getTime() ?? '').join('|') : '');

function effectsOf(plan: CompiledPlan, before: Evaluation, after: Evaluation, id: string): TransitionEffects {
  const e: TransitionEffects = { nowAvailable: [], nowWaiting: [], nowExcluded: [], nowFailed: [], stillOpen: [], datesChanged: [] };
  for (const k of plan.topo) {
    if (k === id) continue;
    const a = before.nodes[k];
    const b = after.nodes[k];
    if (!a || !b) continue;
    if (a.status !== b.status) {
      if (b.status === 'available') e.nowAvailable.push(k);
      else if (b.status === 'blocked' || b.status === 'locked') e.nowWaiting.push(k);
      else if (b.status === 'excluded' || b.status === 'cancelled') e.nowExcluded.push(k);
      else if (b.status === 'failed') e.nowFailed.push(k);
    }
    if (dateSig(a) !== dateSig(b)) e.datesChanged.push(k);
  }
  // Direct successors that keep a way forward (an alternative that can still be met)
  for (const ei of plan.out[id] ?? []) {
    const edge = plan.edges[ei];
    if (!edge || edge.back || edge.implicit || edge.kind === 'link' || edge.kind === 'soft') continue;
    const b = after.nodes[edge.to];
    if (b && b.status !== 'excluded' && b.status !== 'cancelled' && b.status !== 'failed' && !e.stillOpen.includes(edge.to)) e.stillOpen.push(edge.to);
  }
  return e;
}

export function previewTransition(plan: CompiledPlan, state: StateMap, now: Date, req: TransitionRequest, lineStates: LineStateMap = {}): TransitionPreview {
  const ev = evaluatePlan(plan, state, now, lineStates);
  const n = plan.nodes[req.nodeId];
  const ne = ev.nodes[req.nodeId];
  const empty: TransitionEffects = { nowAvailable: [], nowWaiting: [], nowExcluded: [], nowFailed: [], stillOpen: [], datesChanged: [] };
  if (!n || !ne) return { nodeId: req.nodeId, from: 'pending', to: req.to, allowed: false, normal: false, brokenRules: [], exceptionsNeeded: [], forbidden: [], explanation: null, effects: empty, ops: [], digest: '' };
  const allowed = isStateAllowed(n.kind, req.to) && !(n.kind === 'decision' && req.to === 'done');
  const broken = allowed ? rulesFor(plan, ev, n.id, req.to) : [];
  const forbidden = broken.filter((r) => UNFORCEABLE_RULES.has(r));
  const exceptionsNeeded = broken.filter((r) => !UNFORCEABLE_RULES.has(r));
  const ops = allowed && !forbidden.length ? opsFor(plan, ev, req, exceptionsNeeded) : [];
  const after = ops.length ? evaluatePlan(plan, applyOps(state, ops, now.toISOString()), now, lineStates) : ev;
  const effects = ops.length ? effectsOf(plan, ev, after, n.id) : empty;
  const explanation = forbidden.includes('requirements') || forbidden.includes('excluded') ? explainBlock(plan, ev, n.id) : null;
  const digest = hashText(JSON.stringify({ to: req.to, broken, effects, from: ne.progress }));
  return { nodeId: n.id, from: ne.progress, to: req.to, allowed, normal: allowed && !broken.length, brokenRules: broken, exceptionsNeeded, forbidden, explanation, effects, ops, digest };
}

export interface TransitionCommit extends TransitionRequest {
  /** Rules the person confirmed to break */
  confirmed: readonly BrokenRule[];
  /** Digest of the preview the person saw */
  digest: string;
}

export type CommitCheck = { ok: true; preview: TransitionPreview; ops: Op[] } | { ok: false; code: 'not-allowed' | 'forbidden' | 'needs-reconfirm'; preview: TransitionPreview };

/**
 * Re-validates a forced transition against the current revision (the server calls it inside the
 * transaction that writes it). Cancelling the confirmation keeps the previous state: nothing is
 * applied unless this returns ok.
 */
export function validateTransitionCommit(plan: CompiledPlan, state: StateMap, now: Date, cmd: TransitionCommit, lineStates: LineStateMap = {}): CommitCheck {
  const preview = previewTransition(plan, state, now, cmd, lineStates);
  if (!preview.allowed) return { ok: false, code: 'not-allowed', preview };
  if (preview.forbidden.length) return { ok: false, code: 'forbidden', preview };
  const covered = preview.exceptionsNeeded.every((r) => cmd.confirmed.includes(r));
  if (!covered || preview.digest !== cmd.digest) return { ok: false, code: 'needs-reconfirm', preview };
  return { ok: true, preview, ops: preview.ops };
}

/* ───────────── Timers (REQ_TIMERS_AUTO, REQ_TIMERS_FORCE) ───────────── */

export interface TimerDue {
  nodeId: string;
  uid: string;
  /** When it completes by itself (its requirements met), or null when it is not due yet / not a timer */
  dueAt: Date | null;
  /** auto_complete, or the fixed time of a wait */
  source: 'auto_complete' | 'wait-time' | null;
  /** Deterministic key of the job (one completion per timer and loop iteration) */
  jobKey: string;
  /**
   * An active block holds it back (REQ_BLOCKING_EVAL): it completes once released. `dueAt` is then
   * the known release (the end of the blocking window or of the occupant's window), or null.
   */
  held: boolean;
}

/** When the blocks that hold a step back are known to end: the latest of them, or null when one ends with its event */
function knownRelease(ev: Evaluation, ne: NodeEval): Date | null {
  const ends: Array<Date | null> = ne.blockedBy.map((b) => b.until);
  const occupant = ne.exclusive?.occupant ?? null;
  if (occupant && occupant !== ne.id) {
    const o = ev.nodes[occupant];
    ends.push(o && !o.doing ? (getStepWindow(o)?.end ?? null) : null);
  }
  if (!ends.length || ends.some((d) => d === null)) return null;
  return new Date(Math.max(...ends.map((d) => (d as Date).getTime())));
}

/**
 * When a timer completes by itself, deterministically: the latest of its time (auto_complete, or
 * the fixed time of a wait; a whole day counts from its start) and the moment its requirements were
 * met. A cancelled or done timer, or one whose requirements are not met, has no due instant; a
 * held one (an active block holds its completion back) is due when the block is known to end.
 * `jobKey` = `<uid>:<iteration>` lets a server job apply exactly one completion across replicas.
 */
export function computeTimerDue(plan: CompiledPlan, ev: Evaluation, nodeId: string): TimerDue {
  const n = plan.nodes[nodeId];
  const ne = ev.nodes[nodeId];
  const base: TimerDue = { nodeId, uid: n?.uid ?? '', dueAt: null, source: null, jobKey: `${n?.uid ?? nodeId}:${ne?.record.iteration ?? 0}`, held: false };
  if (!n || !ne) return base;
  const at = ne.timing.autoAt ?? (n.kind === 'wait' && !ne.timing.scheduledEnd ? ne.timing.scheduled : null);
  if (!at) return base;
  const source = ne.timing.autoAt ? 'auto_complete' : 'wait-time';
  if (ne.record.phase === 'cancelled' || ne.status === 'cancelled' || ne.status === 'excluded' || ne.status === 'failed') return { ...base, source };
  const when = at.dateOnly ? startOfDay(at.date) : at.date;
  if (ne.done) {
    const d = ev.dates.field(nodeId, 'done');
    return { ...base, source, dueAt: d ? d.date : when };
  }
  if (ne.held) return { ...base, source, held: true, dueAt: knownRelease(ev, ne) };
  // Blocked only by an active event or XOR occupant: still due at its time (held then if the block is still on)
  if (!ne.readyExceptEvents) return { ...base, source };
  return { ...base, source, dueAt: when };
}

/**
 * Timers whose completion falls in [from, to) (the server job claims them by jobKey), and the held
 * ones (their job waits for the release: see TimerDue.held)
 */
export function listDueTimers(plan: CompiledPlan, ev: Evaluation, from: Date, to: Date): TimerDue[] {
  const out: TimerDue[] = [];
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n || (n.kind !== 'wait' && !n.timing.auto)) continue;
    const t = computeTimerDue(plan, ev, id);
    const inRange = !!t.dueAt && t.dueAt.getTime() >= from.getTime() && t.dueAt.getTime() < to.getTime();
    if ((t.held || inRange) && !ev.nodes[id]?.record.checked) out.push(t);
  }
  return out;
}

/**
 * The persisted completion of a due timer (the server job): `checked` with the due instant as its
 * completion time, or null when it is not due, was cancelled or is already recorded (idempotent).
 */
export function planTimerCompletion(plan: CompiledPlan, ev: Evaluation, nodeId: string): Op | null {
  const ne = ev.nodes[nodeId];
  const t = computeTimerDue(plan, ev, nodeId);
  if (!ne || t.held || !t.dueAt || ne.record.checked || ne.record.phase === 'cancelled' || ev.now.getTime() < t.dueAt.getTime()) return null;
  return { nodeId, action: 'check', patch: { checked: true, doneAt: t.dueAt.toISOString(), phase: null } };
}

export type TimerAction = 'complete-early' | 'cancel' | 'undo';

/**
 * Preview of a manual action on a timer: completing it before its time is an exception
 * («timer-early», confirmed), cancelling keeps it cancelled when its time comes, undoing leaves it
 * pending (scheduled) again. The commit goes through validateTransitionCommit like any forced state.
 */
export function previewTimerAction(plan: CompiledPlan, state: StateMap, now: Date, nodeId: string, action: TimerAction, lineStates: LineStateMap = {}): TransitionPreview {
  const to: ProgressStatus = action === 'complete-early' ? 'done' : action === 'cancel' ? 'cancelled' : 'pending';
  return previewTransition(plan, state, now, { nodeId, to }, lineStates);
}
