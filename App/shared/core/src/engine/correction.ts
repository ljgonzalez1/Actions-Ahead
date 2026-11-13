import { FAIL_GRACE_HOURS, HOUR_MS } from '@plan/config';
import { resolvedEndMs, resolvedStartMs } from '../dates.ts';
import type { CompiledPlan, LineStateMap, Op, StateExceptions, StateMap } from '../model.ts';
import { applyOps, planIntent } from './actions.ts';
import { explainBlockers, type BlockerAnalysis } from './blockers.ts';
import { evaluatePlan, explainReq, type Evaluation, type NodeStatus } from './evaluate.ts';
import { exceptionScope, timerStart } from './stateRules.ts';

export type CorrectionTarget = 'done' | 'pending';
export interface CorrectionEffect { id: string; before: NodeStatus; after: NodeStatus }

export function previewCorrection(
  plan: CompiledPlan,
  state: StateMap,
  evaluation: Evaluation,
  id: string,
  target: CorrectionTarget,
  lines: LineStateMap,
): {
  ops: Op[];
  diagnosis: BlockerAnalysis;
  effects: CorrectionEffect[];
  timer: string | null | undefined;
  exceptions: StateExceptions;
} {
  const node = plan.nodes[id];
  const current = evaluation.nodes[id];
  const diagnosis = explainBlockers(plan, evaluation, id);
  const effects: CorrectionEffect[] = [];
  const exceptions: StateExceptions = {};
  const result = { ops: [] as Op[], diagnosis, effects, timer: node && current ? timerStart(node, current) : undefined, exceptions };
  if (!node?.checkable || !current || plan.loopByTail[id] || node.restarts === id) return result;
  const now = evaluation.now;
  const iso = now.toISOString();
  if (target === 'pending') {
    if (!current.done && !current.record.checked) return result;
    result.ops = [{ nodeId: id, action: 'uncheck', patch: { checked: false, exceptions: null, timerPaused: result.timer !== undefined } }];
  } else {
    if (current.done || current.status === 'cancelled' || current.record.phase === 'failed' || current.gateReason) return result;
    const timing = current.timing;
    if (current.blockReason?.kind === 'manual') exceptions.manual = exceptionScope(node, 'manual');
    // A manual block can mask a conditional block. The latter still has to be evaluated.
    if (node.blockIf && explainReq(plan, evaluation, node.blockIf)[0]?.sat) exceptions.condition = exceptionScope(node, 'condition');
    if (timing.notYet && timing.notBefore) exceptions['not-before'] = exceptionScope(node, 'not-before', new Date(resolvedStartMs(timing.notBefore)));
    if (timing.end) {
      const cutoff = resolvedEndMs(timing.end) + FAIL_GRACE_HOURS * HOUR_MS;
      if (now.getTime() > cutoff) exceptions.late = exceptionScope(node, 'late', new Date(cutoff));
    }
    if (timing.hard && now.getTime() > resolvedEndMs(timing.hard)) exceptions.deadline = exceptionScope(node, 'deadline', new Date(resolvedEndMs(timing.hard)));
    const approved = { ...current.record.exceptions, ...exceptions };
    const adjusted = evaluatePlan(plan, applyOps(state, [{ nodeId: id, patch: { exceptions: approved, timerPaused: result.timer !== undefined } }], iso), now, lines);
    const intent = planIntent(plan, adjusted, { type: 'check', nodeId: id }, true);
    if (intent.rejected || intent.needsInput || intent.ops.length !== 1) return result;
    result.ops = [{ nodeId: id, action: 'check', patch: { ...intent.ops[0]!.patch, exceptions: approved } }];
  }
  const after = evaluatePlan(plan, applyOps(state, result.ops, iso), now, lines);
  if (after.nodes[id]?.done !== (target === 'done')) {
    result.ops = [];
    return result;
  }
  for (const key of plan.topo) {
    if (key === id) continue;
    const beforeStatus = evaluation.nodes[key]?.status;
    const afterStatus = after.nodes[key]?.status;
    if (beforeStatus && afterStatus && beforeStatus !== afterStatus) effects.push({ id: key, before: beforeStatus, after: afterStatus });
  }
  return result;
}
