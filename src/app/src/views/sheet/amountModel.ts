import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type Evaluation, type Intent, type LineStateMap, type NodeEval, type StateMap } from '@plan/core';

/**
 * AP2_DINERO_CONTROLES, AP2_PARCIAL_MODELO (UI): what recording or removing money or a contribution
 * does before it is sent. The amount is simulated with the engine: whether the requirement of the
 * step becomes met (or stops being met — a reduction below a threshold), and which other steps open
 * or have to wait because of it, so a change that affects a dependency is said first.
 */

/** A new id for a ledger entry or a contribution ([A-Za-z0-9_-], unique enough within a step) */
export function newEntryId(now = Date.now(), random = Math.random): string {
  return `e${now.toString(36)}${Math.floor(random() * 36 ** 6)
    .toString(36)
    .padStart(6, '0')}`;
}

/** The requirement of the step with its money or quantity is met */
export function isAmountMet(ne: NodeEval | undefined): boolean {
  if (!ne) return false;
  if (ne.money) return ne.money.satisfied;
  if (ne.quantity) return ne.quantity.complete;
  return ne.done;
}

export interface AmountPreview {
  rejected: boolean;
  metBefore: boolean;
  metAfter: boolean;
  /** Steps that become available */
  opened: string[];
  /** Steps that were available and stop being so */
  closed: string[];
  after: NodeEval | null;
}

export function previewAmountIntent(plan: CompiledPlan, ev: Evaluation, state: StateMap, now: Date, lines: LineStateMap, intent: Intent): AmountPreview {
  const before = ev.nodes[intent.nodeId];
  const r = planIntent(plan, ev, intent);
  if (r.rejected || !r.ops.length) return { rejected: true, metBefore: isAmountMet(before), metAfter: isAmountMet(before), opened: [], closed: [], after: before ?? null };
  const next = evaluatePlan(plan, applyOps(state, r.ops, now.toISOString()), now, lines);
  const opened: string[] = [];
  const closed: string[] = [];
  for (const k of plan.topo) {
    if (k === intent.nodeId) continue;
    const a = ev.nodes[k]?.status;
    const b = next.nodes[k]?.status;
    if (a === b) continue;
    if (b === 'available') opened.push(k);
    else if (a === 'available') closed.push(k);
  }
  return { rejected: false, metBefore: isAmountMet(before), metAfter: isAmountMet(next.nodes[intent.nodeId]), opened, closed, after: next.nodes[intent.nodeId] ?? null };
}
