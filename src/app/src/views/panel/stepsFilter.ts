import { classifyNode, isBlockedBeyond, type CompiledPlan, type Evaluation } from '@plan/core';

/**
 * The filters of the Steps panel, on core's single classification (the same categories as the board
 * and the calendar): «available» = Sin hacer, «doing» = Haciendo, «pending» = everything still open
 * (to do, doing, waiting, time conflict), «done» = Hechos, «all» = every step.
 *
 * Owner's request «Excluir de las acciones de Pasos los eventos bloqueados por más de tres días.
 * Habilitar el marcado cuando el evento esté disponible»: in the action filters the steps that core's
 * isBlockedBeyond says cannot become available within three days are left out of the actions (listed
 * apart, without the check); once such a step can be done again the predicate turns false and it comes
 * back by itself. In «all» and «done» they stay where they are.
 */

export type StepsFilter = 'available' | 'doing' | 'pending' | 'all' | 'done';

export const ACTION_FILTERS: ReadonlySet<StepsFilter> = new Set(['available', 'doing', 'pending']);

export function stepMatches(f: StepsFilter, plan: CompiledPlan, ev: Evaluation, id: string): boolean {
  const c = classifyNode(plan, ev, id);
  switch (f) {
    case 'available':
      return c === 'todo';
    case 'doing':
      return c === 'doing';
    case 'pending':
      return c === 'todo' || c === 'doing' || c === 'waiting' || c === 'time_conflict';
    case 'done':
      return c === 'done';
    default:
      return true;
  }
}

/** The steps of a list split into the actionable ones and those blocked for more than three days */
export function splitLongBlocked(plan: CompiledPlan, ev: Evaluation, ids: readonly string[], f: StepsFilter): { actions: string[]; longBlocked: string[] } {
  if (!ACTION_FILTERS.has(f)) return { actions: [...ids], longBlocked: [] };
  const actions: string[] = [];
  const longBlocked: string[] = [];
  for (const id of ids) (isBlockedBeyond(plan, ev, id) ? longBlocked : actions).push(id);
  return { actions, longBlocked };
}

/** Whether the check of a step is offered in the panel (never for one blocked for more than three days) */
export function canCheckInPanel(plan: CompiledPlan, ev: Evaluation, id: string): boolean {
  const ne = ev.nodes[id];
  if (!ne) return false;
  if (!ne.done && isBlockedBeyond(plan, ev, id)) return false;
  return ne.status === 'available' || ne.done || (ne.status === 'failed' && ne.ready && (ne.failedBy === 'late' || ne.failedBy === 'deadline'));
}
