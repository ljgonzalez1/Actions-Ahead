import type { DecisionState, NodePatch, NodeRecord } from '../model.ts';

type DecisionFields = Pick<NodeRecord, 'choice' | 'decision'>;
const NO_OPTIONS: readonly string[] = [];
const EMPTY_DECISION = { confirmed: NO_OPTIONS, discarded: NO_OPTIONS };

/** Read both the single-option shorthand and the explicit decision state. */
export function decisionStateOf(record?: Partial<DecisionFields>): { confirmed: readonly string[]; discarded: readonly string[] } {
  if (record?.decision) return record.decision;
  return record?.choice ? { confirmed: [record.choice], discarded: NO_OPTIONS } : EMPTY_DECISION;
}

/** A decision declaration replaces both lists. A legacy choice clears the explicit state. */
export function applyDecisionFields(previous: DecisionFields | undefined, change: Pick<NodePatch, 'choice' | 'decision'>): DecisionFields {
  if (change.decision !== undefined) return { choice: null, ...(change.decision ? { decision: change.decision } : {}) };
  if (change.choice !== undefined) return { choice: change.choice };
  return previous?.decision ? { choice: null, decision: previous.decision } : { choice: previous?.choice ?? null };
}

export function hasConfirmedDecision(record?: Partial<DecisionFields>): boolean {
  return record?.decision ? record.decision.confirmed.length > 0 : !!record?.choice;
}

export function sameConfirmedOptions(before: Partial<DecisionFields> | undefined, after: Partial<DecisionFields>): boolean {
  const previous = decisionStateOf(before).confirmed;
  const next = decisionStateOf(after).confirmed;
  return previous.length === next.length && previous.every((option) => next.includes(option));
}

/** Option labels are unique in the combined selection and discard lists. */
export function hasDistinctOptions({ confirmed, discarded }: DecisionState): boolean {
  return new Set([...confirmed, ...discarded]).size === confirmed.length + discarded.length;
}
