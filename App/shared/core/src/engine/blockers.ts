import { resolvedStartMs } from '../dates.ts';
import type { CompiledPlan, PlanNode } from '../model.ts';
import { explainReq, type Evaluation, type NodeEval, type ReqExplainRow } from './evaluate.ts';
import { amountAvailability } from './quantities.ts';
import { timerStart } from './stateRules.ts';

export type BlockerKind = 'pending' | 'cancelled' | 'excluded' | 'discarded' | 'expired-option' | 'failed' | 'deadline' | 'late'
  | 'manual' | 'condition' | 'event' | 'exclusive' | 'gate-conflict' | 'not-before' | 'timer' | 'timer-paused'
  | 'amount' | 'quantity' | 'goal' | 'input' | 'checklist' | 'invalid' | 'cycle';

export interface Blocker {
  nodeId: string;
  kind: BlockerKind;
  /** Requested node through the dependencies to this cause. */
  path: string[];
  stage: number;
  alternative?: boolean;
  option?: string;
  at?: string;
  text?: string;
  controllers?: string[];
}

export interface BlockerAnalysis { causes: Blocker[]; truncated: boolean }

interface Dependency { id: string; option: string | null; alternative: boolean }
type LocalCause = Omit<Blocker, 'nodeId' | 'path' | 'stage'>;
const MAX_NODES = 256;

export function unmetRequirements(plan: CompiledPlan, ev: Evaluation, node: PlanNode): Dependency[] {
  const parents: ReqExplainRow[] = [];
  const missing: Dependency[] = [];
  for (const row of explainReq(plan, ev, node.req)) {
    parents.length = row.depth;
    if (row.kind === 'atom' && row.id && !row.sat && parents.every((parent) => !parent.sat && parent.kind !== 'not'))
      missing.push({ id: row.id, option: row.option ?? null, alternative: parents.some((parent) => parent.kind === 'any' && !parent.dead) });
    parents[row.depth] = row;
  }
  return missing;
}

export function ownBlockers(node: PlanNode, state: NodeEval, now: Date): LocalCause[] {
  const out: LocalCause[] = [];
  if (state.status === 'cancelled') out.push({ kind: 'cancelled' });
  if (state.excludedBy === 'route' || state.excludedBy === 'prune') out.push({ kind: 'excluded' });
  if (state.failedBy === 'manual') out.push({ kind: 'failed' });
  if (state.failedBy === 'deadline' || state.failedBy === 'late')
    out.push({ kind: state.failedBy, at: state.timing.failAt?.toISOString() });
  if (state.blockReason?.kind === 'manual') out.push({ kind: 'manual', text: state.blockReason.text });
  if (state.blockReason?.kind === 'condition') out.push({ kind: 'condition' });
  if (state.gateReason) out.push({ kind: state.gateReason.kind, controllers: state.gateReason.controllers, at: state.gateReason.until?.toISOString() });
  if (state.timing.notYet && state.timing.notBefore) out.push({ kind: 'not-before', at: new Date(resolvedStartMs(state.timing.notBefore)).toISOString() });
  if (state.quantity && state.quantity.percent < 100) out.push({ kind: 'quantity', text: `${state.quantity.collected} / ${state.quantity.target} ${state.quantity.unit}` });
  if (state.goal && state.goal.missing > 0) out.push({ kind: 'goal', text: `${state.goal.successes} / ${state.goal.required}` });
  if (state.needsInput) out.push({ kind: 'input', text: node.input?.label });
  if (state.checklist && state.checklist.done < state.checklist.total) out.push({ kind: 'checklist', text: `${state.checklist.done} / ${state.checklist.total}` });
  const timer = timerStart(node, state);
  if (!state.done && state.record.timerPaused) out.push({ kind: 'timer-paused', at: timer ?? undefined });
  else if (!state.done && timer !== undefined && (timer === null || Date.parse(timer) > now.getTime())) out.push({ kind: 'timer', at: timer ?? undefined });
  return out;
}

/** Visits each ancestor once and orders independent causes by prerequisite stage. */
export function explainBlockers(plan: CompiledPlan, ev: Evaluation, nodeId: string): BlockerAnalysis {
  const causes: Blocker[] = [];
  const active = new Set<string>();
  const stages = new Map<string, number>();
  const seenOptions = new Set<string>();
  let visited = 0;
  let truncated = false;
  const visit = (id: string, parentPath: string[], alternative: boolean): number => {
    const path = [...parentPath, id];
    if (active.has(id)) {
      causes.push({ nodeId: id, kind: 'cycle', path, stage: 0 });
      return 0;
    }
    const done = stages.get(id);
    if (done !== undefined) return done;
    if (++visited > MAX_NODES) {
      truncated = true;
      return 0;
    }
    const node = plan.nodes[id];
    const state = ev.nodes[id];
    if (!node || !state) {
      causes.push({ nodeId: id, kind: 'invalid', path, stage: 0 });
      stages.set(id, 0);
      return 0;
    }
    if (state.done) return 0;
    active.add(id);
    const required = unmetRequirements(plan, ev, node);
    let stage = 0;
    for (const dependency of required) {
      const optional = alternative || dependency.alternative;
      if (dependency.option !== null) {
        const key = `${dependency.id}\0${dependency.option}`;
        const option = ev.options[dependency.id]?.find(({ label }) => label === dependency.option);
        const unavailable = !option || option.discarded || option.expired || ev.nodes[dependency.id]?.done;
        if (!seenOptions.has(key)) {
          seenOptions.add(key);
          causes.push({ nodeId: dependency.id, path: [...path, dependency.id], stage: 0, alternative: optional,
            option: dependency.option, kind: !option ? 'invalid' : option.discarded ? 'discarded' : option.expired ? 'expired-option' : unavailable ? 'excluded' : 'pending',
            at: option?.hard?.date.toISOString() });
        }
        if (unavailable) continue;
      }
      stage = Math.max(stage, visit(dependency.id, path, optional) + 1);
      if (truncated) break;
    }
    const amounts = amountAvailability(plan, node.amounts);
    for (const dependency of amounts.waiting) {
      const amountPath = dependency === id ? path : [...path, dependency];
      const rules = node.amounts?.items.filter((item) => plan.uidToId[item.source] === dependency);
      causes.push({ nodeId: dependency, kind: 'amount', path: amountPath, stage: 0, alternative: alternative || node.amounts?.mode === 'any',
        text: rules?.map((rule) => `${rule.minimum} ${rule.unit}`).join(' / ') });
    }
    const local = ownBlockers(node, state, ev.now);
    if (id !== nodeId && !local.length && !required.some(({ option }) => option !== null)) local.push({ kind: 'pending' });
    for (const cause of local) causes.push({ ...cause, nodeId: id, path, stage, alternative });
    active.delete(id);
    stages.set(id, stage);
    return stage;
  };
  visit(nodeId, [], false);
  return { causes: causes.sort((a, b) => a.stage - b.stage || a.path.length - b.path.length), truncated };
}
