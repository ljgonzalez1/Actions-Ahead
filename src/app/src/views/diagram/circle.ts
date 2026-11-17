import { planIntent, type CompiledPlan, type Evaluation, type IntentCode } from '@plan/core';

/**
 * Owner's request: «mark an available task as done from the circle of its node, respecting permissions
 * and requirements». What a tap on the circle of a step does: complete it when it can be completed
 * now, uncheck it when it is done (the notice offers to undo), and otherwise nothing is sent and the
 * person is told why (its requirement, its block, its checklist…) — never a silent no. A step
 * whose time ran out or that asks for a value opens the same confirmation or field as its sheet.
 */

export type CircleOutcome = { action: 'check' | 'uncheck' | 'confirm' } | { action: 'explain'; code: IntentCode | 'read-only' | 'not-checkable'; params: Record<string, string | number> };

export function circleOutcome(plan: CompiledPlan, ev: Evaluation, id: string, readOnly: boolean): CircleOutcome {
  const node = plan.nodes[id];
  const ne = ev.nodes[id];
  if (!node || !ne) return { action: 'explain', code: 'step-unknown', params: {} };
  if (readOnly) return { action: 'explain', code: 'read-only', params: {} };
  if (!node.checkable) return { action: 'explain', code: 'not-checkable', params: { title: node.title } };
  if (ne.record.checked) return { action: 'uncheck' };
  const r = planIntent(plan, ev, { type: 'check', nodeId: id });
  // A value to enter, or a late confirmation: the normal path opens what it needs
  if (r.needsInput || r.needsLateConfirm) return { action: 'confirm' };
  if (r.rejected || !r.ops.length) return { action: 'explain', code: r.msg.code, params: r.msg.params };
  return { action: 'check' };
}
