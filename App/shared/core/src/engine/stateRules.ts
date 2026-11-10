import { resolvedStartMs } from '../dates.ts';
import type { NodeRecord, PlanNode, StateExceptionRule } from '../model.ts';
import type { NodeEval } from './evaluate.ts';

/** Undefined denotes a node without a timer. Null denotes a timer with an unresolved date. */
export function timerStart(node: PlanNode, evaluation: NodeEval): string | null | undefined {
  if (!node.timing.auto && !(node.kind === 'wait' && node.timing.date)) return undefined;
  const value = evaluation.timing.autoAt ?? (node.kind === 'wait' ? evaluation.timing.scheduled : null);
  return value ? new Date(resolvedStartMs(value)).toISOString() : null;
}

export function exceptionScope(node: PlanNode, rule: StateExceptionRule, at?: Date): string {
  switch (rule) {
    case 'manual': return JSON.stringify(node.block);
    case 'condition': return JSON.stringify(node.blockIf);
    case 'not-before': return JSON.stringify([node.timing.notBefore?.src, at?.toISOString()]);
    case 'late': return JSON.stringify([node.timing.date?.src, node.timing.dateEnd?.src, node.timing.duration?.src, at?.toISOString()]);
    case 'deadline': return JSON.stringify([node.timing.hard?.src, at?.toISOString()]);
  }
}

export function hasException(record: NodeRecord, node: PlanNode, rule: StateExceptionRule, at?: Date): boolean {
  const stored = record.exceptions?.[rule];
  return stored !== undefined && stored === exceptionScope(node, rule, at);
}
