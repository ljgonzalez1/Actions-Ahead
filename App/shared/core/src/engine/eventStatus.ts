import type { NodeEval } from './evaluate.ts';

export type EventStatus = 'failed' | 'cancelled' | 'outside' | 'conflict' | 'doing' | 'done' | 'todo' | 'waiting';

export function classifyEvent(node: NodeEval): EventStatus {
  if (node.done) return 'done';
  if (node.status === 'cancelled' || node.excludedBy === 'cancel') return 'cancelled';
  if (node.status === 'excluded') return 'outside';
  if (node.blockReason?.kind === 'gate-conflict' || node.impossible) return 'conflict';
  if (node.status === 'failed') return 'failed';
  if (node.status === 'available') return node.record.phase === 'doing' ? 'doing' : 'todo';
  return 'waiting';
}
