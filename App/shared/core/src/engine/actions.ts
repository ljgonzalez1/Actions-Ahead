import { decimalUnits, metricSummary, releaseMoney, updateMoney, updatePartial, updateQuota, unitsText } from '../metrics.ts';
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
  const choices = patch.choices !== undefined ? [...new Set(patch.choices)] : patch.choice !== undefined ? undefined : base.choices;
  const discarded = patch.discarded !== undefined ? [...new Set(patch.discarded)] : base.discarded;
  const next: NodeRecord = {
    checked: patch.checked ?? base.checked,
    ...applyDecisionFields(base, patch),
    ...(choices !== undefined ? { choices } : {}),
    ...(discarded !== undefined ? { discarded } : {}),
    value: patch.value !== undefined ? patch.value : base.value,
    ...(patch.metrics !== undefined || base.metrics ? { metrics: patch.metrics ?? base.metrics } : {}),
    iteration: patch.iteration ?? base.iteration,
    doneAt: base.doneAt,
    failedAck: patch.failedAck === undefined ? base.failedAck : patch.failedAck ? (base.failedAck ?? nowIso) : null,
    updatedAt: nowIso,
  };
  const phase = patch.phase !== undefined ? patch.phase : base.phase;
  if (phase && !next.checked && next.choice === null && !next.choices?.length) next.phase = phase;
  const list = patch.checklist !== undefined ? patch.checklist : base.checklist;
  if (list?.length) next.checklist = [...new Set(list)];
  const wasDone = base.checked || base.choice !== null || !!base.choices?.length;
  const isDone = next.checked || next.choice !== null || !!next.choices?.length;
  // Adding or removing one selected route does not restart a previously completed
  // multi-route decision. The first selection is the original completion instant.
  if (isDone && (!wasDone || (!base.choices && patch.choice !== undefined && patch.choice !== base.choice))) next.doneAt = nowIso;
  if (isDone && patch.doneAt) next.doneAt = patch.doneAt;
  if (!isDone) next.doneAt = null;
  if (patch.metrics !== undefined) next.doneAt = patch.doneAt ?? null;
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
      patch: { phase: prev.phase ?? null, checked: prev.checked, choice: prev.choice, choices: prev.choices, discarded: prev.discarded, value: prev.value, iteration: prev.iteration, failedAck: prev.failedAck !== null, checklist: prev.checklist ?? [] },
    });
  }
  return inv;
}

export type Intent =
  | { type: 'quota.result'; nodeId: string; id: string; period: string; opportunity: string; outcome: 'success' | 'failure' | 'pending'; reason?: string }
  | { type: 'quota.close'; nodeId: string; period: string }
  | { type: 'partial.update'; nodeId: string; id: string; contribution: string; amount: string | null; reason?: string }
  | { type: 'money.set'; nodeId: string; id: string; amount: string; confirm: boolean; reason?: string }
  | { type: 'money.pay'; nodeId: string; id: string; amount: string; confirm: boolean }
  | { type: 'money.refund'; nodeId: string; id: string; amount: string; reason: string; confirm: boolean }
  | { type: 'phase'; nodeId: string; phase: WorkPhase | null }
  | { type: 'toggle'; nodeId: string; confirmLate?: boolean }
  | { type: 'check'; nodeId: string; value?: string; confirmLate?: boolean }
  | { type: 'uncheck'; nodeId: string }
  | { type: 'retry'; nodeId: string }
  | { type: 'choose'; nodeId: string; option: string | null }
  | { type: 'discard'; nodeId: string; option: string }
  | { type: 'restore'; nodeId: string; option: string }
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
  'option-selected',
  'option-discarded',
  'option-restored',
  'decision-cardinality-conflict',
  'auto-step',
  'choose-needed',
  'unchecked',
  'excluded-cancel',
  'excluded-route',
  'line-cancelled',
  'failed-dependency',
  'blocked-manual',
  'blocked-condition',
  'blocked-event',
  'blocked-xor',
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
  /** Detailed domain error for API/UI; not rendered as an untrusted HTML string. */
  detail?: string;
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
      return ne.blockReason?.kind === 'manual' ? say('blocked-manual', { reason: ne.blockReason.text }) : ne.blockReason?.kind === 'event' ? say('blocked-event', { controller: ne.blockReason.controller, reason: ne.blockReason.reason }) : ne.blockReason?.kind === 'xor' || ne.blockReason?.kind === 'xor-conflict' ? say('blocked-xor', { controller: ne.blockReason.controller, group: ne.blockReason.group ?? '' }) : say('blocked-condition');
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

  if (intent.type.startsWith('quota.') || intent.type.startsWith('partial.') || intent.type.startsWith('money.')) {
    // Reversals and corrections of existing audit entries remain possible even after a
    // route closes or a controller blocks work. Only *forward* progress needs eligibility.
    try {
      const next = { ...(ne.record.metrics ?? {}) };
      const now = ev.now;
      if (intent.type === 'quota.result') {
        if (!node.quota) throw new Error('This step has no quota');
        next.quota = updateQuota(node.quota, next.quota, intent, now);
      } else if (intent.type === 'quota.close') {
        if (!node.quota) throw new Error('This step has no quota');
        next.quota = updateQuota(node.quota, next.quota, { id: `close:${intent.period}`, period: intent.period, close: true }, now);
      } else if (intent.type === 'partial.update') {
        if (!node.partial) throw new Error('This step has no partial quantity');
        next.partial = updatePartial(node.partial, next.partial, intent, now);
      } else if (intent.type === 'money.set' || intent.type === 'money.pay' || intent.type === 'money.refund') {
        if (!node.money) throw new Error('This step has no monetary requirement');
        const fund = (plan.funds ?? []).find((f) => f.id === node.money?.fund);
        if (!fund) throw new Error('Unknown monetary fund');
        if (!intent.confirm) throw new Error('Money changes require explicit confirmation');
        if (intent.type === 'money.set') {
          const desired = decimalUnits(intent.amount, fund.decimals);
          const min = decimalUnits(node.money.min, fund.decimals), max = decimalUnits(node.money.max, fund.decimals), step = decimalUnits(node.money.step, fund.decimals);
          if (desired !== 0n && (desired < min || desired > max || (desired - min) % step !== 0n)) throw new Error('Reservation is outside minimum, maximum or increment');
          const previous = decimalUnits(next.money?.reserved ?? '0', fund.decimals);
          if (desired > previous) next.money = updateMoney(node.money, fund, next.money, { id: intent.id, action: 'reserve', amount: unitsText(desired - previous, fund.decimals) }, now);
          else if (desired < previous) next.money = releaseMoney(fund, next.money, { id: intent.id, amount: unitsText(previous - desired, fund.decimals), reason: intent.reason?.trim() || 'Reservation adjustment confirmed by the user' }, now);
          else return { ops: [], msg: say('value-saved', { title }), rejected: true };
        } else if (intent.type === 'money.pay') next.money = updateMoney(node.money, fund, next.money, { id: intent.id, action: 'pay', amount: intent.amount }, now);
        else next.money = updateMoney(node.money, fund, next.money, { id: intent.id, action: 'refund', amount: intent.amount, reason: intent.reason }, now);
      }
      const summary = metricSummary(node, { metrics: next }, plan.funds ?? [], {}, now);
      // Compare effective totals, not the action name: a quota result can correct an
      // earlier success to failure, a partial edit can reduce an amount, and a refund
      // can reverse a payment. Neither those corrections nor idempotent replays must
      // be blocked by a subsequently activated controller or a closed route.
      const advancesQuota = (summary?.periods ?? []).some((period) =>
        period.successes > (ne.metrics?.periods?.find((prior) => prior.period === period.period)?.successes ?? 0));
      const advancesPartial = !!summary?.partial &&
        decimalUnits(summary.partial.acquired, node.partial!.decimals) >
        decimalUnits(ne.metrics?.partial?.acquired ?? '0', node.partial!.decimals);
      const fund = node.money ? (plan.funds ?? []).find((f) => f.id === node.money?.fund) : undefined;
      const advancesMoney = !!summary?.money && !!fund && (
        decimalUnits(summary.money.reserved, fund.decimals) > decimalUnits(ne.metrics?.money?.reserved ?? '0', fund.decimals) ||
        decimalUnits(summary.money.paid, fund.decimals) > decimalUnits(ne.metrics?.money?.paid ?? '0', fund.decimals));
      const advances = advancesQuota || advancesPartial || advancesMoney;
      // An already completed step may retain its historic state when a new block
      // appears, but that does not permit additional forward progress while blocked.
      const eligible = ne.status === 'available' || (ne.status === 'done' && ne.ready &&
        ne.blockReason === null && ne.blockedBy.length === 0 && !ne.timing.notYet);
      if (advances && !eligible) return { ops: [], msg: rejection(ne), rejected: true };
      const patch: NodePatch = { metrics: next, doneAt: summary?.completed ? (ne.metrics?.completed ? (ne.record.doneAt ?? now.toISOString()) : now.toISOString()) : undefined };
      return { ops: [{ nodeId: node.id, patch }], msg: say('value-saved', { title }) };
    } catch (e) {
      return { ops: [], msg: say('requirements-pending'), rejected: true, detail: (e as Error).message };
    }
  }
  if (node.quota || node.partial || node.money) {
    if (['check', 'toggle', 'uncheck', 'phase'].includes(intent.type)) return { ops: [], msg: say('requirements-pending'), rejected: true };
  }
  if (intent.type === 'phase') {
    if (!node.checkable && node.kind !== 'decision') return { ops: [], msg: say('auto-step', { title }), rejected: true };
    if (ne.done || (intent.phase === 'doing' && ne.status !== 'available')) return { ops: [], msg: rejection(ne), rejected: true };
    return { ops: [{ nodeId: node.id, patch: { phase: intent.phase } }], msg: say('value-saved', { title }) };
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

  if (intent.type === 'choose' || intent.type === 'discard' || intent.type === 'restore') {
    if (node.kind !== 'decision') return { ops: [], msg: say('not-decision', { title }), rejected: true };
    const opts = ev.options[node.id] ?? [];
    const opt = intent.option === null ? null : opts.find((o) => o.label === intent.option);
    if (intent.option !== null && !opt) return { ops: [], msg: say('decision-unavailable', { title, option: intent.option }), rejected: true };
    if (intent.type !== 'choose' && (ne.status === 'excluded' || ne.status === 'failed' || ne.status === 'cancelled'))
      return { ops: [], msg: rejection(ne), rejected: true };
    const selected = new Set(ne.record.choices ?? (ne.record.choice ? opts.filter((o) => o.label === ne.record.choice).map((o) => o.uid) : []));
    const discarded = new Set(ne.record.discarded ?? []);
    if (opt && intent.type === 'discard' && discarded.has(opt.uid)) return { ops: [], msg: say('option-discarded', { title, option: opt.label }), rejected: true };
    if (opt && intent.type === 'restore' && !discarded.has(opt.uid)) return { ops: [], msg: say('option-restored', { title, option: opt.label }), rejected: true };
    if (intent.type === 'choose') {
      if (opt && (opt.disabled && !opt.selected)) return { ops: [], msg: say(opt.expired ? 'option-expired' : 'decision-unavailable', { title, option: intent.option ?? '' }), rejected: true };
      if (opt) {
        if (node.selection === 'single') { selected.clear(); selected.add(opt.uid); }
        else if (selected.has(opt.uid)) selected.delete(opt.uid);
        else selected.add(opt.uid);
        discarded.delete(opt.uid);
      } else selected.clear();
    } else if (opt) {
      if (intent.type === 'discard') {
        if (selected.has(opt.uid)) return { ops: [], msg: say('option-selected', { title, option: opt.label }), rejected: true };
        discarded.add(opt.uid);
      } else discarded.delete(opt.uid);
    }
    const selectedLabels = opts.filter((o) => selected.has(o.uid)).map((o) => o.label);
    const patch: NodePatch = { choices: [...selected], discarded: [...discarded], choice: selectedLabels[0] ?? null };
    const msg = intent.type === 'discard' ? say('option-discarded', { title, option: opt?.label ?? '' }) : intent.type === 'restore' ? say('option-restored', { title, option: opt?.label ?? '' }) : selectedLabels.length === 0 ? say('decision-reopened', { title }) : say('option-chosen', { title, option: opt?.label ?? '' });
    return { ops: [{ nodeId: node.id, action: intent.type === 'choose' ? selectedLabels.length ? 'choose' : 'unchoose' : intent.type, patch }], msg };
  }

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
