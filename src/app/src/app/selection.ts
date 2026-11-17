import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type Evaluation, type IntentCode, type LineStateMap, type NodeRecord, type StateMap } from '@plan/core';
import { useSyncExternalStore } from 'react';

/**
 * Several steps selected at once (owner's request: Ctrl-click — ⌘-click on Apple devices — on the
 * desktop; never on phones), to complete them together. The selection is a set of step keys apart
 * from the single selected step of the sheet; Escape clears it (desktop only).
 *
 * Completing them sends one request per step, in the order of the plan (a step that needs another
 * one of the selection goes after it), each with its own operation id, through the same path as a
 * single check (`runIntent`: the same rules, permissions, confirmations and offline handling). Each
 * step is checked again just before it is sent; what could not be completed is reported with why.
 */

/* ───────────── The selection ───────────── */

let selection: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const multiSelection = (): ReadonlySet<string> => selection;
export const subscribeSelection = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Ctrl-click on a step: adds it, or removes it when it was there. `seed`: the step selected before (it joins first) */
export function toggleInSelection(id: string, seed: string | null = null): void {
  const next = new Set(selection);
  if (!next.size && seed && seed !== id) next.add(seed);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selection = next;
  emit();
}

export function setSelection(ids: Iterable<string>): void {
  selection = new Set(ids);
  emit();
}

/** Escape, or after completing them: nothing selected. Returns whether something was */
export function clearMultiSelection(): boolean {
  if (!selection.size) return false;
  selection = new Set();
  emit();
  return true;
}

/** Keeps only the steps that still exist (after a new revision of the plan) */
export function pruneSelection(plan: CompiledPlan): void {
  if (![...selection].some((id) => !plan.nodes[id])) return;
  selection = new Set([...selection].filter((id) => !!plan.nodes[id]));
  emit();
}

export function useMultiSelection(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeSelection, multiSelection, multiSelection);
}

/* ───────────── Completing them ───────────── */

export type SkipReason = 'already-done' | 'needs-input' | 'late-confirm' | 'read-only' | 'not-attempted' | 'not-confirmed' | 'missing';

export interface BulkOutcome {
  id: string;
  /** done: completed now; skipped/failed: with the reason (an intent code says which rule) */
  result: 'done' | 'skipped' | 'failed';
  reason?: SkipReason;
  code?: IntentCode;
  params?: Record<string, string | number>;
}

export interface BulkReport {
  outcomes: BulkOutcome[];
  done: string[];
  /** The ones that could not be completed (failed or skipped), in the order of the plan */
  problems: BulkOutcome[];
}

/** The selected steps in the order of the plan (requirements before what needs them) */
export function inPlanOrder(plan: CompiledPlan, ids: Iterable<string>): string[] {
  const want = new Set(ids);
  const ordered = plan.topo.filter((id) => want.has(id));
  for (const id of want) if (!ordered.includes(id)) ordered.push(id);
  return ordered;
}

/**
 * What completing the steps would do, without sending anything: each step is checked with the rules
 * on the plan as the previous ones of the selection would leave it (A then B, when B needs A).
 */
export function previewBulkCompletion(plan: CompiledPlan, state: StateMap, now: Date, lines: LineStateMap, ids: Iterable<string>, readOnly = false): BulkReport {
  let s = { ...state } as Record<string, NodeRecord>;
  let ev = evaluatePlan(plan, s, now, lines);
  const outcomes: BulkOutcome[] = [];
  for (const id of inPlanOrder(plan, ids)) {
    const o = checkOne(plan, ev, id, readOnly);
    if (o.result === 'done') {
      const r = planIntent(plan, ev, { type: 'check', nodeId: id });
      s = applyOps(s, r.ops, now.toISOString());
      ev = evaluatePlan(plan, s, now, lines);
    }
    outcomes.push(o);
  }
  return report(outcomes);
}

/** Whether one step can be completed now (result «done» means: it can) */
export function checkOne(plan: CompiledPlan, ev: Evaluation, id: string, readOnly: boolean): BulkOutcome {
  const node = plan.nodes[id];
  const ne = ev.nodes[id];
  if (!node || !ne) return { id, result: 'skipped', reason: 'missing' };
  if (readOnly) return { id, result: 'skipped', reason: 'read-only' };
  if (ne.done) return { id, result: 'skipped', reason: 'already-done' };
  const r = planIntent(plan, ev, { type: 'check', nodeId: id });
  if (r.needsInput) return { id, result: 'skipped', reason: 'needs-input', code: r.msg.code, params: r.msg.params };
  if (r.needsLateConfirm) return { id, result: 'skipped', reason: 'late-confirm', code: r.msg.code, params: r.msg.params };
  if (r.rejected || !r.ops.length) return { id, result: 'failed', code: r.msg.code, params: r.msg.params };
  return { id, result: 'done' };
}

function report(outcomes: BulkOutcome[]): BulkReport {
  return { outcomes, done: outcomes.filter((o) => o.result === 'done').map((o) => o.id), problems: outcomes.filter((o) => o.result !== 'done') };
}

export interface BulkDeps {
  /** The plan, its evaluation and whether it is read only, as they are now */
  current: () => { plan: CompiledPlan; ev: Evaluation; readOnly: boolean } | null;
  /** Completes one step through the normal path; resolves when the server answered */
  complete: (id: string) => Promise<void>;
}

/**
 * Completes the steps one by one in the order of the plan, each checked again right before it is
 * sent (another device may have changed something). A step the server did not confirm stops the
 * rest (a lost connection would fail them all): they are reported as not attempted.
 */
export async function completeInOrder(ids: Iterable<string>, deps: BulkDeps): Promise<BulkReport> {
  const first = deps.current();
  if (!first) return report([]);
  const order = inPlanOrder(first.plan, ids);
  const outcomes: BulkOutcome[] = [];
  let stopped = false;
  for (const id of order) {
    if (stopped) {
      outcomes.push({ id, result: 'skipped', reason: 'not-attempted' });
      continue;
    }
    const cur = deps.current();
    if (!cur) {
      outcomes.push({ id, result: 'skipped', reason: 'not-attempted' });
      continue;
    }
    const o = checkOne(cur.plan, cur.ev, id, cur.readOnly);
    if (o.result !== 'done') {
      outcomes.push(o);
      continue;
    }
    try {
      await deps.complete(id);
    } catch {
      /* the normal path already told the person; the check below records it */
    }
    const after = deps.current();
    if (after?.ev.nodes[id]?.done) outcomes.push({ id, result: 'done' });
    else {
      outcomes.push({ id, result: 'failed', reason: 'not-confirmed' });
      stopped = true;
    }
  }
  return report(outcomes);
}
