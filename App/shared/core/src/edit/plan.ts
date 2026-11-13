import { sortIssues, type Issue } from '../issues.ts';
import type { NodeRecord, PlanDefinition } from '../model.ts';
import { stripStates } from '../file/docTools.ts';
import type { PlanDocument } from '../file/document.ts';
import { loadPlanDocument, type LoadResult } from '../file/load.ts';
import { applyEdits, type EditOp, type EditResult } from './ops.ts';

/**
 * An edit from start to end: operations → new document → whole-plan validation. The client runs
 * it before sending (instant feedback); the server runs it again and is the one that decides.
 * Possibly unmet deadlines are warnings (allowed); contradictory dates and cycles are errors.
 */

export interface PlanEditResult {
  ok: boolean;
  /** Problems of the operations themselves, then the problems of the resulting plan */
  issues: Issue[];
  edit: EditResult;
  load: LoadResult | null;
}

export function planEdit(current: PlanDocument, ops: readonly EditOp[], opts: { now?: Date; previous?: PlanDefinition | null; maxSteps?: number; states?: Readonly<Record<string, NodeRecord>> } = {}): PlanEditResult {
  const edit = applyEdits(current, ops);
  if (edit.issues.length) return { ok: false, issues: sortIssues(edit.issues), edit, load: null };
  stripStates(edit.document);
  const load = loadPlanDocument(edit.document, { now: opts.now, previous: opts.previous ?? null, states: opts.states, ...(opts.maxSteps !== undefined ? { maxSteps: opts.maxSteps } : {}) });
  if (load.document) stripStates(load.document);
  return { ok: load.ok, issues: load.issues, edit, load };
}
