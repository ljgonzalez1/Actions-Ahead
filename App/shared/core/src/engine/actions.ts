import type { CompiledPlan, NodePatch, NodeRecord, Op, PlanNode, StateMap, WorkPhase } from '../model.ts';
import { checklistLeaves, findChecklistItem } from '../checklist.ts';
import { EMPTY_RECORD } from '../model.ts';
import type { Evaluation, NodeEval } from './evaluate.ts';
import { applyDecisionFields, decisionStateOf, hasConfirmedDecision, sameConfirmedOptions } from './decision.ts';
import { timerStart } from './stateRules.ts';

/**
 * Applies a patch to a record. This is the single source of truth of how a record changes: the
 * client uses it (optimistic updates) and so does the server (persistence).
 */
export function applyPatch(prev: NodeRecord | undefined, patch: NodePatch, nowIso: string): NodeRecord {
  const base = prev ?? EMPTY_RECORD;
  const next: NodeRecord = {
    checked: patch.checked ?? base.checked,
    ...applyDecisionFields(base, patch),
    value: patch.value !== undefined ? patch.value : base.value,
    iteration: patch.iteration ?? base.iteration,
    doneAt: base.doneAt,
    failedAck: patch.failedAck === undefined ? base.failedAck : patch.failedAck ? (base.failedAck ?? nowIso) : null,
    updatedAt: nowIso,
  };
  const phase = patch.phase !== undefined ? patch.phase : base.phase;
  const startedAt = patch.startedAt !== undefined ? patch.startedAt : (phase === 'doing' && base.phase !== 'doing' ? nowIso : base.startedAt);
  if (startedAt) next.startedAt = startedAt;
  const isDone = next.checked || hasConfirmedDecision(next);
  if (phase && !isDone) next.phase = phase;
  const wasDone = base.checked || hasConfirmedDecision(base);
  const changedState = isDone !== wasDone || phase !== base.phase || !sameConfirmedOptions(base, next);
  const exceptions = patch.exceptions === undefined ? (changedState ? null : base.exceptions) : patch.exceptions;
  if (exceptions && Object.keys(exceptions).length) next.exceptions = exceptions;
  if (!isDone && (patch.timerPaused ?? (changedState ? false : base.timerPaused))) next.timerPaused = true;
  const list = patch.checklist !== undefined ? patch.checklist : base.checklist;
  if (list?.length) next.checklist = [...new Set(list)];
  if (isDone && (!wasDone || !sameConfirmedOptions(base, next))) next.doneAt = nowIso;
  if (isDone && patch.doneAt) next.doneAt = patch.doneAt;
  if (!isDone) next.doneAt = null;
  return next;
}

export function applyOps(state: StateMap, ops: readonly Op[], nowIso: string): Record<string, NodeRecord> {
  const out: Record<string, NodeRecord> = {};
  for (const [k, v] of Object.entries(state)) if (v) out[k] = v;
  for (const op of ops) out[op.nodeId] = applyPatch(out[op.nodeId], op.patch, nowIso);
  return out;
}

/** Inverse operations (for «Undo») */
export function invertOps(state: StateMap, ops: readonly Op[]): Op[] {
  const seen = new Set<string>();
  const inv: Op[] = [];
  for (const op of ops) {
    if (seen.has(op.nodeId)) continue;
    seen.add(op.nodeId);
    const prev = state[op.nodeId] ?? EMPTY_RECORD;
    inv.push({
      nodeId: op.nodeId,
      action: 'undo',
      patch: { phase: prev.phase ?? null, exceptions: prev.exceptions ?? null, timerPaused: !!prev.timerPaused, startedAt: prev.startedAt ?? null, checked: prev.checked, choice: prev.choice, ...(prev.decision ? { decision: prev.decision } : {}), value: prev.value, iteration: prev.iteration, failedAck: prev.failedAck !== null, checklist: prev.checklist ?? [], ...(prev.doneAt ? { doneAt: prev.doneAt } : {}) },
    });
  }
  return inv;
}

export type Intent =
  | { type: 'phase'; nodeId: string; phase: WorkPhase | null }
  | { type: 'toggle'; nodeId: string; confirmLate?: boolean }
  | { type: 'check'; nodeId: string; value?: string; confirmLate?: boolean }
  | { type: 'uncheck'; nodeId: string }
  | { type: 'retry'; nodeId: string }
  | { type: 'choose'; nodeId: string; option: string | null }
  | { type: 'decide'; nodeId: string; options: string[] }
  | { type: 'discard-option' | 'restore-option'; nodeId: string; option: string }
  | { type: 'value'; nodeId: string; value: string | null }
  /** Accept (or stop accepting) that a step failed */
  | { type: 'ack'; nodeId: string; value: boolean }
  /** Tick or untick an item of the checklist (an item with sub-items: all of them) */
  | { type: 'checklist'; nodeId: string; item: string; done: boolean };

/** Result codes of an intent: the interface turns them into localized messages (`intent.<code>`) */
export const INTENT_CODES = [
  'step-unknown',
  'value-saved',
  'failure-accepted',
  'failure-unaccepted',
  'not-decision',
  'option-expired',
  'decision-unavailable',
  'decision-reopened',
  'option-chosen',
  'decision-options-confirmed',
  'decision-selection-invalid',
  'option-discarded',
  'option-restored',
  'auto-step',
  'choose-needed',
  'unchecked',
  'excluded-cancel',
  'excluded-route',
  'line-cancelled',
  'failed-dependency',
  'blocked-manual',
  'blocked-condition',
  'requirements-pending',
  'input-needed',
  'loop-restarted',
  'done',
  'done-late',
  'late-confirm',
  'checklist-pending',
  'checklist-locked',
  'checklist-saved',
  'checklist-unknown',
] as const;
export type IntentCode = (typeof INTENT_CODES)[number];

export interface IntentMessage {
  code: IntentCode;
  /** Values for the message: step titles, option names, attempt numbers… */
  params: Record<string, string | number>;
}

export interface IntentResult {
  ops: Op[];
  /** Short message for the user */
  msg: IntentMessage;
  /** A value must be entered before checking */
  needsInput?: boolean;
  /** A loop was restarted */
  loopRestarted?: { head: string; iteration: number };
  rejected?: boolean;
  /** The step failed for lack of time: checking it needs an explicit confirmation (it reopens its line) */
  needsLateConfirm?: boolean;
  needsCorrection?: 'done' | 'pending';
}

const say = (code: IntentCode, params: Record<string, string | number> = {}): IntentMessage => ({ code, params });

type DecisionIntent = Extract<Intent, { type: 'choose' | 'decide' | 'discard-option' | 'restore-option' }>;

function planDecision(node: PlanNode, ne: NodeEval, options: Evaluation['options'][string], intent: DecisionIntent): IntentResult {
  const title = node.title;
  const reject = (code: IntentCode, option = ''): IntentResult => ({ ops: [], msg: say(code, { title, option }), rejected: true });
  if (node.kind !== 'decision') return reject('not-decision');
  const current = decisionStateOf(ne.record);
  if (intent.type === 'discard-option' || intent.type === 'restore-option') {
    const option = options.find((candidate) => candidate.label === intent.option);
    const discard = intent.type === 'discard-option';
    if (!option || current.confirmed.length || ne.status !== 'available') return reject('decision-unavailable', intent.option);
    if (discard === option.discarded) return { ops: [], msg: say('decision-selection-invalid', { title }) };
    if (discard && option.expired) return reject('option-expired', intent.option);
    const discarded = discard ? [...current.discarded, option.label] : current.discarded.filter((label) => label !== option.label);
    return {
      ops: [{ nodeId: node.id, action: intent.type, patch: { decision: discarded.length ? { confirmed: [], discarded } : null } }],
      msg: say(discard ? 'option-discarded' : 'option-restored', { title, option: option.label }),
    };
  }
  if (node.decisionMode === 'many' && intent.type === 'choose' && intent.option !== null) return reject('decision-selection-invalid');
  const selected = intent.type === 'decide' ? intent.options : intent.option === null ? [] : [intent.option];
  if ((node.decisionMode !== 'many' && selected.length > 1) || new Set(selected).size !== selected.length) return reject('decision-selection-invalid');
  if (selected.length) {
    for (const label of selected) {
      const option = options.find((candidate) => candidate.label === label);
      if (!option || option.discarded || (option.disabled && !option.selected))
        return reject(option?.expired ? 'option-expired' : 'decision-unavailable', label);
    }
  }
  const confirmed = options.filter((option) => selected.includes(option.label)).map((option) => option.label);
  const action = confirmed.length ? 'choose' : 'unchoose';
  const patch: NodePatch = node.decisionMode === 'many' || current.discarded.length
    ? { decision: { confirmed, discarded: [...current.discarded] } }
    : { choice: confirmed[0] ?? null };
  return {
    ops: [{ nodeId: node.id, action, patch }],
    msg: confirmed.length === 0 ? say('decision-reopened', { title }) : confirmed.length === 1 ? say('option-chosen', { title, option: confirmed[0]! }) : say('decision-options-confirmed', { title, option: confirmed.join(', ') }),
  };
}


/** Why a step that is not available cannot be checked */
function rejection(ne: Evaluation['nodes'][string]): IntentMessage {
  switch (ne.status) {
    case 'excluded':
      return say(ne.excludedBy === 'cancel' ? 'excluded-cancel' : 'excluded-route');
    case 'cancelled':
      return say('line-cancelled');
    case 'failed':
      return say('failed-dependency');
    case 'blocked':
      return ne.blockReason?.kind === 'manual' ? say('blocked-manual', { reason: ne.blockReason.text }) : say('blocked-condition');
    default:
      return say('requirements-pending');
  }
}

/** Turns a user intent into operations, following the rules. */
export function planIntent(plan: CompiledPlan, ev: Evaluation, intent: Intent, correction = false): IntentResult {
  const node = plan.nodes[intent.nodeId];
  const ne = ev.nodes[intent.nodeId];
  if (!node || !ne) return { ops: [], msg: say('step-unknown'), rejected: true };
  const title = node.title;

  if (intent.type === 'phase') {
    if (!node.checkable && node.kind !== 'decision') return { ops: [], msg: say('auto-step', { title }), rejected: true };
    if (ne.done || (intent.phase === 'doing' && ne.status !== 'available')) return { ops: [], msg: rejection(ne), rejected: true };
    return { ops: [{ nodeId: node.id, patch: { phase: intent.phase, timerPaused: intent.phase !== null && !!ne.record.timerPaused } }], msg: say('value-saved', { title }) };
  }

  if (intent.type === 'retry') {
    const canRetry = ne.status === 'available' || (ne.failedBy === 'manual' && ne.ready && !ne.timing.notYet);
    if (node.restarts !== node.id || !node.checkable || !canRetry || ne.record.iteration >= 2_147_483_646)
      return { ops: [], msg: rejection(ne), rejected: true };
    const iteration = ne.record.iteration + 1;
    return {
      ops: [{ nodeId: node.id, action: 'loop', patch: { checked: false, phase: null, startedAt: null, iteration, checklist: [], value: null, failedAck: false, exceptions: null, timerPaused: !!ne.record.timerPaused } }],
      msg: say('loop-restarted', { title, attempt: iteration + 1 }),
    };
  }

  if (intent.type === 'value') {
    return { ops: [{ nodeId: node.id, action: 'value', patch: { value: intent.value } }], msg: say('value-saved', { title }) };
  }

  if (intent.type === 'ack') {
    const roots = ne.failRoots.length ? ne.failRoots : [node.id];
    return {
      ops: roots.map((r) => ({ nodeId: r, action: 'ack' as const, patch: { failedAck: intent.value } })),
      msg: say(intent.value ? 'failure-accepted' : 'failure-unaccepted', { title }),
    };
  }

  if (intent.type === 'choose' || intent.type === 'decide' || intent.type === 'discard-option' || intent.type === 'restore-option') return planDecision(node, ne, ev.options[node.id] ?? [], intent);

  if (intent.type === 'checklist') {
    const items = node.checklist ?? [];
    const found = findChecklistItem(items, intent.item);
    if (!found) return { ops: [], msg: say('checklist-unknown', { title }), rejected: true };
    // A completed step keeps its list as it was: unchecking the step first (coherent progress)
    if (ne.done && !intent.done) return { ops: [], msg: say('checklist-locked', { title }), rejected: true };
    const touched = found.items.length ? checklistLeaves(found.items) : [found.id];
    const now = new Set(ne.record.checklist ?? []);
    for (const leaf of touched) {
      if (intent.done) now.add(leaf);
      else now.delete(leaf);
    }
    const leaves = checklistLeaves(items);
    const list = leaves.filter((l) => now.has(l));
    return { ops: [{ nodeId: node.id, action: 'checklist', patch: { checklist: list } }], msg: say('checklist-saved', { title, done: list.length, total: leaves.length }) };
  }

  if (node.kind === 'decision') return { ops: [], msg: say('choose-needed', { title }), rejected: true };
  if (!node.checkable) return { ops: [], msg: say('auto-step', { title }), rejected: true };

  const scheduled = timerStart(node, ne);
  const wantChecked = intent.type === 'toggle' ? !(ne.record.checked || scheduled !== undefined && ne.done) : intent.type === 'check';
  if (!correction && scheduled !== undefined && (wantChecked ? !ne.done && !ne.record.timerPaused : ne.done || ne.record.checked))
    return { ops: [], msg: say('requirements-pending', { title }), rejected: true, needsCorrection: wantChecked ? 'done' : 'pending' };
  if (!wantChecked) {
    return { ops: [{ nodeId: node.id, action: 'uncheck', patch: { checked: false } }], msg: say('unchecked', { title }) };
  }
  // A step that failed because of time (it was not checked in time) can still be checked: done late
  const lateButPossible = ne.status === 'failed' && (ne.failedBy === 'late' || ne.failedBy === 'deadline') && ne.ready;
  if (ne.status !== 'available' && !lateButPossible) return { ops: [], msg: rejection(ne), rejected: true };
  // …but only when the person confirms it (every client asks: «more than 48 h have passed…»)
  if (lateButPossible && !('confirmLate' in intent && intent.confirmLate)) return { ops: [], msg: say('late-confirm', { title }), rejected: true, needsLateConfirm: true };
  // Every item of its checklist first (APP_CHECKLIST)
  if (ne.checklist && ne.checklist.done < ne.checklist.total) {
    const n = ne.checklist.total - ne.checklist.done;
    return { ops: [], msg: say('checklist-pending', { title, n }), rejected: true };
  }
  const value = intent.type === 'check' ? intent.value : undefined;
  if (node.input?.required && !ne.record.value && !value) {
    return { ops: [], msg: say('input-needed', { title, label: node.input.label }), needsInput: true };
  }

  const loop = plan.loopByTail[node.id];
  if (loop) {
    // Closing the loop = going back to its entry: the steps of the loop restart
    const headRec = ev.nodes[loop.head]?.record;
    const iteration = (headRec?.iteration ?? 0) + 1;
    const ops: Op[] = [];
    if (value) ops.push({ nodeId: node.id, action: 'value', patch: { value } });
    for (const m of loop.members) {
      const patch: NodePatch = { checked: false, choice: null, phase: null, checklist: [] };
      if (m === loop.head) patch.iteration = iteration;
      ops.push({ nodeId: m, action: 'loop', patch });
    }
    return {
      ops,
      msg: say('loop-restarted', { title: plan.nodes[loop.head]?.title ?? loop.head, attempt: iteration + 1 }),
      loopRestarted: { head: loop.head, iteration },
    };
  }

  const ops: Op[] = [];
  if (value) ops.push({ nodeId: node.id, action: 'value', patch: { value } });
  ops.push({ nodeId: node.id, action: 'check', patch: { checked: true } });
  return { ops, msg: say(lateButPossible ? 'done-late' : 'done', { title }) };
}

/** Steps unlocked when going from one evaluation to another */
export function newlyAvailable(before: Evaluation, after: Evaluation): string[] {
  return after.available.filter((id) => before.nodes[id]?.status !== 'available');
}

/** Lines completed when going from one evaluation to another (for the celebration) */
export function newlyCompletedLines(before: Evaluation, after: Evaluation): string[] {
  return Object.values(after.lanes)
    .filter((l) => l.status === 'completed' && before.lanes[l.id]?.status !== 'completed')
    .map((l) => l.id);
}

/**
 * A line that nothing depends on: no track leaves it towards another line (its goal is an end in
 * itself). Completing such a line offers to archive it.
 */
export function isTerminalLine(plan: CompiledPlan, laneId: string): boolean {
  for (const e of plan.edges) {
    if (e.kind === 'link' || e.back || e.implicit) continue;
    const from = plan.nodes[e.from];
    const to = plan.nodes[e.to];
    if (from?.lane === laneId && to && to.lane !== laneId) return false;
    if (from?.lane === laneId && to?.shared.length) return false;
  }
  return true;
}
