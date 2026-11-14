import type { ProgressStatus } from '@plan/config';
import type { NodeKind } from '../model.ts';

/**
 * Progress states each kind of node admits (AP2_FORZAR_ESTADO, AP2_HACIENDO_MODELO). The same
 * table is used by the reader of «state», the transition preview and the commit validation.
 *
 *   task, document, uncertainty, wait → pending, doing, done, cancelled, failed
 *   decision → pending (open), done (an option chosen / selection closed), cancelled, failed
 *   milestone, junction → automatic: only cancelled and failed can be forced (done and pending
 *                         follow their requirements)
 *   note, start → no progress
 */
export const ALLOWED_STATES: Readonly<Record<NodeKind, readonly ProgressStatus[]>> = {
  task: ['pending', 'doing', 'done', 'cancelled', 'failed'],
  doc: ['pending', 'doing', 'done', 'cancelled', 'failed'],
  cloud: ['pending', 'doing', 'done', 'cancelled', 'failed'],
  wait: ['pending', 'doing', 'done', 'cancelled', 'failed'],
  decision: ['pending', 'done', 'cancelled', 'failed'],
  milestone: ['cancelled', 'failed'],
  junction: ['cancelled', 'failed'],
  note: [],
  start: [],
};

/** Can a node of this kind be in this state? */
export function isStateAllowed(kind: NodeKind, status: ProgressStatus): boolean {
  return ALLOWED_STATES[kind].includes(status);
}
