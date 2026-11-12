import { MONEY_LIMITS, QUANTITY_LIMITS } from '@plan/config';
import type { CompiledPlan, DeclaredState, NodePatch, NodeRecord, Op, StateMap } from '../model.ts';
import { checklistLeaves, findChecklistItem } from '../checklist.ts';
import { EMPTY_RECORD } from '../model.ts';
import type { MoneyEntry } from '../quantity/money.ts';
import { removeContribution, upsertContribution, type Contribution } from '../quantity/quantity.ts';
import { expandOccurrences, findOccurrenceIndex } from '../recurrence/series.ts';
import { OCCURRENCE_KEY_PATTERN, type OccurrenceStatus } from '../recurrence/results.ts';
import { addLocalDays, convertInstantToLocal, convertLocalToInstant, getLocalMidnight } from '../recurrence/zone.ts';
import type { Evaluation } from './evaluate.ts';

/**
 * Applies a patch to a record. This is the single source of truth of how a record changes: the
 * client uses it (optimistic updates) and so does the server (persistence).
 */
export function applyPatch(prev: NodeRecord | undefined, patch: NodePatch, nowIso: string): NodeRecord {
  const base = prev ?? EMPTY_RECORD;
  const next: NodeRecord = {
    checked: patch.checked ?? base.checked,
    choice: patch.choice !== undefined ? patch.choice : base.choice,
    value: patch.value !== undefined ? patch.value : base.value,
    iteration: patch.iteration ?? base.iteration,
    doneAt: base.doneAt,
    failedAck: patch.failedAck === undefined ? base.failedAck : patch.failedAck ? (base.failedAck ?? nowIso) : null,
    updatedAt: nowIso,
  };
  const list = patch.checklist !== undefined ? patch.checklist : base.checklist;
  if (list?.length) next.checklist = [...new Set(list)];

  /* ── v0.8.1 progress (AP2_HACIENDO_MODELO, AP2_CANCELAR_NODO, AP2_FORZAR_ESTADO): only kept when used ── */
  let phase = patch.phase !== undefined ? patch.phase : (base.phase ?? null);
  // Done ends «doing»; a cancelled or failed step is not done
  if (patch.checked === true && patch.phase === undefined) phase = null;
  if (phase === 'cancelled' || phase === 'failed') next.checked = patch.checked === true ? true : false;
  if (phase !== null) next.phase = phase;
  // When it started (kept as history after it is done); when it was cancelled or failed
  const startedAt = phase === 'doing' && base.phase !== 'doing' ? nowIso : (base.startedAt ?? null);
  if (startedAt) next.startedAt = startedAt;
  if (phase === 'cancelled' || phase === 'failed') next.phaseAt = phase === base.phase ? (base.phaseAt ?? nowIso) : nowIso;
  const chosen = patch.chosen !== undefined ? patch.chosen : base.chosen;
  if (chosen?.length) next.chosen = [...new Set(chosen)];
  const discarded = patch.discarded !== undefined ? patch.discarded : base.discarded;
  if (discarded?.length) next.discarded = [...new Set(discarded)].filter((x) => !next.chosen?.includes(x));
  const closed = patch.closed !== undefined ? patch.closed : base.closed;
  if (closed) next.closed = true;
  const contributions = patch.contributions !== undefined ? patch.contributions : base.contributions;
  if (contributions?.length) next.contributions = [...contributions];
  const money = patch.money !== undefined ? patch.money : base.money;
  if (money?.length) next.money = [...money];
  // Occurrences are merged by key (one record per occurrence: a retry or a correction updates it)
  if (patch.occurrences !== undefined || base.occurrences) {
    const merged = { ...(base.occurrences ?? {}) };
    for (const [k, r] of Object.entries(patch.occurrences ?? {})) {
      if (r.status === 'pending' && !r.at) delete merged[k];
      else merged[k] = { ...r, updatedAt: nowIso };
    }
    if (Object.keys(merged).length) next.occurrences = merged;
  }
  const attempts = patch.attempts !== undefined ? patch.attempts : base.attempts;
  if (attempts?.length) next.attempts = [...attempts];
  const exception = patch.exception !== undefined ? patch.exception : (base.exception ?? null);
  if (exception && next.checked) next.exception = exception;

  const wasDone = base.checked || base.choice !== null || (!!base.closed && !!base.chosen?.length);
  const isDone = next.checked || next.choice !== null || (!!next.closed && !!next.chosen?.length);
  if (isDone && (!wasDone || (patch.choice !== undefined && patch.choice !== base.choice))) next.doneAt = nowIso;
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
    const patch: NodePatch = { checked: prev.checked, choice: prev.choice, value: prev.value, iteration: prev.iteration, failedAck: prev.failedAck !== null, checklist: prev.checklist ?? [] };
    // v0.8.1 fields are restored only when the operation could have changed them
    patch.phase = prev.phase ?? null;
    patch.chosen = prev.chosen ?? [];
    patch.discarded = prev.discarded ?? [];
    patch.closed = prev.closed ?? false;
    if (op.patch.contributions !== undefined) patch.contributions = prev.contributions ?? [];
    if (op.patch.money !== undefined) patch.money = prev.money ?? [];
    if (op.patch.attempts !== undefined) patch.attempts = prev.attempts ?? [];
    if (op.patch.occurrences !== undefined) patch.occurrences = Object.fromEntries(Object.keys(op.patch.occurrences).map((k) => [k, prev.occurrences?.[k] ?? { status: 'pending' as const, at: null }]));
    if (op.patch.exception !== undefined) patch.exception = prev.exception ?? null;
    inv.push({ nodeId: op.nodeId, action: 'undo', patch });
  }
  return inv;
}

export type Intent =
  | { type: 'toggle'; nodeId: string; confirmLate?: boolean }
  | { type: 'check'; nodeId: string; value?: string; confirmLate?: boolean }
  | { type: 'uncheck'; nodeId: string }
  | { type: 'choose'; nodeId: string; option: string | null }
  | { type: 'value'; nodeId: string; value: string | null }
  /** Accept (or stop accepting) that a step failed */
  | { type: 'ack'; nodeId: string; value: boolean }
  /** Tick or untick an item of the checklist (an item with sub-items: all of them) */
  | { type: 'checklist'; nodeId: string; item: string; done: boolean }
  /* ── v0.8.1 ── */
  /** Enter «doing» (AP2_HACIENDO_MODELO) */
  | { type: 'start'; nodeId: string }
  /** Leave «doing» back to pending */
  | { type: 'pause'; nodeId: string }
  /** Cancel a step (AP2_CANCELAR_NODO; show previewTransition first) / undo the cancellation */
  | { type: 'cancel'; nodeId: string }
  | { type: 'uncancel'; nodeId: string }
  /** Mark as failed (forced) */
  | { type: 'fail'; nodeId: string }
  /** Decisions with several routes: the chosen set, and whether the selection is complete (AP2_DEC_RUTAS_MODELO) */
  | { type: 'choose-many'; nodeId: string; options: string[]; close?: boolean }
  /** Discard an option (never closes the decision) / restore it (AP2_DEC_DESCARTAR_MODELO) */
  | { type: 'discard'; nodeId: string; option: string }
  | { type: 'restore'; nodeId: string; option: string }
  /** Quantities: add or correct a contribution by id, or remove one (AP2_PARCIAL_MODELO) */
  | { type: 'contribute'; nodeId: string; contribution: Contribution }
  | { type: 'uncontribute'; nodeId: string; id: string }
  /** Money: add or correct a ledger entry by id, or remove one (AP2_DINERO_MODELO) */
  | { type: 'money'; nodeId: string; entry: MoneyEntry }
  | { type: 'unmoney'; nodeId: string; id: string }
  /** Result of one occurrence of a recurring step (AP2_REC_CUMPLIMIENTO); key omitted = today's or the next one */
  | { type: 'occurrence'; nodeId: string; key?: string; status: OccurrenceStatus; at?: string }
  /** A failed attempt of a retry loop: the step stays pending for the next attempt (AP2_BUCLE_SALIDA) */
  | { type: 'attempt-failed'; nodeId: string };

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
  // v0.8.1
  'started',
  'paused',
  'cancelled',
  'uncancelled',
  'marked-failed',
  'not-doing',
  'options-chosen',
  'selection-incompatible',
  'option-discarded',
  'option-restored',
  'option-unknown',
  'quantity-saved',
  'quantity-pending',
  'money-saved',
  'payment-pending',
  'occurrence-saved',
  'occurrence-unknown',
  'attempt-failed',
  'attempts-exhausted',
  /** A quantity or a ledger already holds as many records as a step may have (params.max) */
  'entries-limit',
  'blocked-event',
  'blocked-exclusive',
  'state-not-allowed',
  'exception-needed',
  'forced',
  'needs-reconfirm',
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
}

const say = (code: IntentCode, params: Record<string, string | number> = {}): IntentMessage => ({ code, params });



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
      if (ne.blockReason?.kind === 'manual') return say('blocked-manual', { reason: ne.blockReason.text });
      if (ne.blockReason?.kind === 'event') return say('blocked-event', { reason: ne.blockReason.reason ?? '', controllers: ne.blockReason.sources.join(', ') });
      if (ne.blockReason?.kind === 'exclusive') return say('blocked-exclusive', { group: ne.blockReason.group, occupant: ne.blockReason.occupant ?? '' });
      return say('blocked-condition');
    default:
      return say('requirements-pending');
  }
}

/** Turns a user intent into operations, following the rules. */
export function planIntent(plan: CompiledPlan, ev: Evaluation, intent: Intent): IntentResult {
  const node = plan.nodes[intent.nodeId];
  const ne = ev.nodes[intent.nodeId];
  if (!node || !ne) return { ops: [], msg: say('step-unknown'), rejected: true };
  const title = node.title;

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

  if (intent.type === 'choose') {
    if (node.kind !== 'decision') return { ops: [], msg: say('not-decision', { title }), rejected: true };
    if (intent.option !== null) {
      const opt = ev.options[node.id]?.find((o) => o.label === intent.option);
      if (!opt || (opt.disabled && !opt.selected))
        return { ops: [], msg: say(opt?.expired ? 'option-expired' : 'decision-unavailable', { title, option: intent.option }), rejected: true };
    }
    if (intent.option !== null && ev.decisions[node.id]?.discarded.includes(intent.option)) return { ops: [], msg: say('option-discarded', { title, option: intent.option }), rejected: true };
    if (intent.option !== null && (node.selection ?? 'single') === 'multiple') return planExtendedIntent(plan, ev, { type: 'choose-many', nodeId: node.id, options: [...new Set([...(ev.decisions[node.id]?.chosen ?? []), intent.option])] }) as IntentResult;
    return {
      ops: [{ nodeId: node.id, action: intent.option === null ? 'unchoose' : 'choose', patch: { choice: intent.option } }],
      msg: intent.option === null ? say('decision-reopened', { title }) : say('option-chosen', { title, option: intent.option }),
    };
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

  const extended = planExtendedIntent(plan, ev, intent);
  if (extended) return extended;

  if (node.kind === 'decision') return { ops: [], msg: say('choose-needed', { title }), rejected: true };
  if (!node.checkable) return { ops: [], msg: say('auto-step', { title }), rejected: true };
  // v0.8.1: a quantity or money step completes with its contributions or its confirmed payment
  if (node.quantity && intent.type !== 'uncheck') return { ops: [], msg: say('quantity-pending', { title, missing: ne.quantity?.missingText ?? '', unit: node.quantity.unit }), rejected: true };
  if (node.money && intent.type !== 'uncheck') return { ops: [], msg: say('payment-pending', { title, currency: node.money.currency }), rejected: true };
  // v0.8.1: checking a recurring step marks today's (or the next) occurrence
  if (node.recurrence && (intent.type === 'check' || intent.type === 'toggle')) return planExtendedIntent(plan, ev, { type: 'occurrence', nodeId: node.id, status: 'done' }) ?? { ops: [], msg: say('occurrence-unknown', { title }), rejected: true };

  const wantChecked = intent.type === 'toggle' ? !ne.record.checked : intent.type === 'check';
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
      const patch: NodePatch = { checked: false, choice: null, checklist: [] };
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
  // Done ends «doing»; a retry loop keeps the successful attempt in its history
  const patch: NodePatch = { checked: true, phase: null };
  if (node.retry) patch.attempts = [...(ne.record.attempts ?? []), { n: (ne.retry?.attempt ?? 1), outcome: 'done', at: ev.now.toISOString() }];
  ops.push({ nodeId: node.id, action: 'check', patch });
  return { ops, msg: say(lateButPossible ? 'done-late' : 'done', { title }) };
}

/** The open (not chosen, not discarded) options of a decision */
const labelsOf = (plan: CompiledPlan, id: string): string[] => (plan.decisions[id] ?? []).map((o) => o.label);

/**
 * v0.8.1 intents (doing, cancel, forced failure, decisions with several routes and discards, quantities,
 * money, occurrences, retry attempts). Every one goes through the same evaluation as the rest:
 * forcing a state against the rules is previewTransition / validateTransitionCommit (transitions.ts).
 */
function planExtendedIntent(plan: CompiledPlan, ev: Evaluation, intent: Intent): IntentResult | null {
  const node = plan.nodes[intent.nodeId];
  const ne = ev.nodes[intent.nodeId];
  if (!node || !ne) return { ops: [], msg: say('step-unknown'), rejected: true };
  const title = node.title;
  const id = node.id;
  const reject = (code: IntentCode, params: Record<string, string | number> = {}): IntentResult => ({ ops: [], msg: say(code, { title, ...params }), rejected: true });
  const one = (action: Op['action'], patch: NodePatch, code: IntentCode, params: Record<string, string | number> = {}): IntentResult => ({ ops: [{ nodeId: id, action, patch }], msg: say(code, { title, ...params }) });
  switch (intent.type) {
    case 'start':
      if (!node.checkable) return reject('state-not-allowed', { status: 'doing' });
      if (ne.done) return reject('state-not-allowed', { status: 'doing' });
      if (ne.status !== 'available') return { ops: [], msg: rejection(ne), rejected: true };
      return one('start', { phase: 'doing' }, 'started');
    case 'pause':
      if (!ne.doing) return reject('not-doing');
      return one('pause', { phase: null }, 'paused');
    case 'cancel':
      if (ne.done || node.kind === 'note' || node.kind === 'start') return reject('state-not-allowed', { status: 'cancelled' });
      return one('cancel', { phase: 'cancelled', checked: false }, 'cancelled');
    case 'uncancel':
      if (ne.record.phase !== 'cancelled') return reject('state-not-allowed', { status: 'pending' });
      return one('uncancel', { phase: null }, 'uncancelled');
    case 'fail':
      if (ne.done || node.kind === 'note' || node.kind === 'start') return reject('state-not-allowed', { status: 'failed' });
      return one('fail', { phase: 'failed', checked: false }, 'marked-failed');
    case 'choose-many': {
      if (node.kind !== 'decision') return reject('not-decision');
      const labels = labelsOf(plan, id);
      const unknown = intent.options.find((o) => !labels.includes(o));
      if (unknown !== undefined) return reject('option-unknown', { option: unknown });
      const set = [...new Set(intent.options)];
      if ((node.selection ?? 'single') === 'single' && set.length > 1) return reject('selection-incompatible', { count: set.length });
      if (!ne.ready && set.length) return { ops: [], msg: rejection(ne), rejected: true };
      const expired = set.find((o) => ev.options[id]?.find((x) => x.label === o)?.expired && !ev.options[id]?.find((x) => x.label === o)?.selected);
      if (expired !== undefined) return reject('option-expired', { option: expired });
      const discarded = (ne.record.discarded ?? []).filter((x) => !set.includes(x));
      if ((node.selection ?? 'single') === 'single') return one(set.length ? 'choose' : 'unchoose', { choice: set[0] ?? null, chosen: [], discarded }, set.length ? 'option-chosen' : 'decision-reopened', { option: set[0] ?? '' });
      return one('choose', { chosen: set, closed: !!intent.close && set.length > 0, choice: null, discarded }, 'options-chosen', { count: set.length });
    }
    case 'discard':
    case 'restore': {
      if (node.kind !== 'decision') return reject('not-decision');
      if (!labelsOf(plan, id).includes(intent.option)) return reject('option-unknown', { option: intent.option });
      const d = ev.decisions[id];
      const current = ne.record.discarded ?? [];
      if (intent.type === 'discard') {
        // A chosen option is not discarded (they never overlap): unchoose it first
        if (d?.chosen.includes(intent.option)) return reject('selection-incompatible', { option: intent.option });
        return one('discard', { discarded: [...new Set([...current, intent.option])] }, 'option-discarded', { option: intent.option });
      }
      return one('restore', { discarded: current.filter((x) => x !== intent.option) }, 'option-restored', { option: intent.option });
    }
    case 'contribute':
    case 'uncontribute': {
      if (!node.quantity) return reject('state-not-allowed', { status: 'quantity' });
      const list = ne.record.contributions ?? [];
      // The same limit as a file (a new contribution past it is refused; a correction of one is not):
      // a plan exported and imported again keeps every contribution
      if (intent.type === 'contribute' && list.length >= QUANTITY_LIMITS.contributions && !list.some((c) => c.id === intent.contribution.id)) return reject('entries-limit', { max: QUANTITY_LIMITS.contributions });
      const next = intent.type === 'contribute' ? upsertContribution(list, intent.contribution) : removeContribution(list, intent.id);
      return one('quantity', { contributions: next }, 'quantity-saved', { unit: node.quantity.unit });
    }
    case 'money':
    case 'unmoney': {
      if (!node.money) return reject('state-not-allowed', { status: 'money' });
      const list = ne.record.money ?? [];
      if (intent.type === 'money' && intent.entry.currency !== node.money.currency) return reject('state-not-allowed', { status: 'currency' });
      // The same limit as a file; a correction keeps the entry in its place in the ledger (its history order)
      if (intent.type === 'money' && list.length >= MONEY_LIMITS.entries && !list.some((e) => e.id === intent.entry.id)) return reject('entries-limit', { max: MONEY_LIMITS.entries });
      let next: MoneyEntry[];
      if (intent.type === 'money') {
        const at = list.findIndex((e) => e.id === intent.entry.id);
        next = at < 0 ? [...list, intent.entry] : list.map((e, i) => (i === at ? intent.entry : e));
      } else next = list.filter((e) => e.id !== intent.id);
      return one('money', { money: next }, 'money-saved', { currency: node.money.currency });
    }
    case 'occurrence': {
      const rule = node.recurrence;
      if (!rule) return reject('occurrence-unknown');
      let key = intent.key;
      if (!key) {
        // Today's occurrence (in the zone of the series) without a final result, or the next one
        const today = getLocalMidnight(convertInstantToLocal(ev.now, rule.zone));
        const day = expandOccurrences(rule, convertLocalToInstant(today, rule.zone), convertLocalToInstant(addLocalDays(today, 1), rule.zone)).occurrences;
        const open = day.find((o) => !['done', 'failed', 'cancelled'].includes(ne.record.occurrences?.[o.key]?.status ?? 'pending'));
        key = open?.key ?? ne.series?.summary.next?.key;
      }
      if (!key || !OCCURRENCE_KEY_PATTERN.test(key) || findOccurrenceIndex(rule, key) === null) return reject('occurrence-unknown');
      const at = intent.at ?? (intent.status === 'pending' ? null : ev.now.toISOString());
      return one('occurrence', { occurrences: { [key]: { status: intent.status, at } } }, 'occurrence-saved', { key });
    }
    case 'attempt-failed': {
      if (!node.retry || !ne.retry) return reject('state-not-allowed', { status: 'attempt' });
      if (ne.done) return reject('state-not-allowed', { status: 'attempt' });
      const attempts = [...(ne.record.attempts ?? []), { n: ne.retry.attempt, outcome: 'failed' as const, at: ev.now.toISOString() }];
      const exhausted = attempts.filter((a) => a.outcome === 'failed').length >= ne.retry.max;
      return one('attempt', { attempts, checked: false, phase: null }, exhausted ? 'attempts-exhausted' : 'attempt-failed', { attempt: ne.retry.attempt + 1, max: ne.retry.max });
    }
    default:
      return null;
  }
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

/**
 * The record a declared progress («state» of a file) leaves in the database (v0.8.1: phase, started_at,
 * chosen and discarded options, contributions, money, occurrences, attempts). Fields the file does
 * not declare keep their previous value. `now` is the instant used when the file gives none.
 */
export function applyDeclaredState(prev: NodeRecord | undefined, d: DeclaredState, now: string): NodeRecord {
  const base = prev ?? EMPTY_RECORD;
  const checked = d.checked ?? base.checked;
  const choice = d.choice !== undefined ? d.choice : base.choice;
  const phase = d.phase !== undefined ? d.phase : (base.phase ?? null);
  const chosen = d.chosen ?? base.chosen;
  const closed = d.closed ?? base.closed;
  const done = checked || choice !== null || (!!closed && !!chosen?.length);
  const rec: NodeRecord = {
    checked,
    choice,
    value: d.value !== undefined ? d.value : base.value,
    iteration: base.iteration,
    doneAt: done ? (d.doneAt ?? base.doneAt ?? now) : null,
    failedAck: base.failedAck,
    updatedAt: now,
  };
  const checklist = d.checklist ?? base.checklist;
  if (checklist?.length) rec.checklist = [...checklist];
  if (phase) rec.phase = phase;
  const startedAt = d.startedAt ?? base.startedAt ?? (phase === 'doing' ? now : null);
  if (startedAt) rec.startedAt = startedAt;
  if (phase === 'cancelled' || phase === 'failed') rec.phaseAt = d.doneAt ?? base.phaseAt ?? now;
  if (chosen?.length) rec.chosen = [...chosen];
  const discarded = d.discarded ?? base.discarded;
  if (discarded?.length) rec.discarded = [...discarded];
  if (closed) rec.closed = true;
  const contributions = d.contributions ?? base.contributions;
  if (contributions?.length) rec.contributions = [...contributions];
  const money = d.money ?? base.money;
  if (money?.length) rec.money = [...money];
  const occurrences = d.occurrences ? { ...(base.occurrences ?? {}), ...d.occurrences } : base.occurrences;
  if (occurrences && Object.keys(occurrences).length) rec.occurrences = occurrences;
  const attempts = d.attempts ?? base.attempts;
  if (attempts?.length) rec.attempts = [...attempts];
  return rec;
}
