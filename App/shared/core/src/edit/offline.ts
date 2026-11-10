import { newUid } from '../uid.ts';
import type { EditOp } from './ops.ts';

/** Give creations their final identity before persisting a command or projecting it. */
export function identifyOfflineEdits(ops: readonly EditOp[]): EditOp[] {
  return ops.map((op) => op.op === 'line.create' || op.op === 'step.create' ? { ...op, uid: op.uid ?? newUid() } : op);
}

const STEP_DISPLAY = new Set(['title', 'description', 'tags', 'priority', 'icon', 'location']);
const LINE_DISPLAY = new Set(['name', 'description', 'priority', 'icon', 'color']);

export function isOfflineEdit(ops: readonly EditOp[]): boolean {
  // Deletion has server-side effects on files and dependent dates. Require a live preview.
  return ops.length > 0 && ops.every((op) => {
    if (op.op === 'step.delete' || op.op === 'line.delete') return false;
    if (op.op === 'step.create' || op.op === 'line.create') return !!op.uid;
    return true;
  });
}

function displayFields(op: EditOp): string[] | null {
  if (op.op !== 'step.update' && op.op !== 'line.update') return null;
  const allowed = op.op === 'step.update' ? STEP_DISPLAY : LINE_DISPLAY;
  const fields = Object.keys(op.set);
  return fields.every((field) => allowed.has(field)) ? fields.map((field) => `${op.op}:${op.uid}:${field}`) : null;
}

/** On divergent histories, merge only independent display fields, using the confirmed server log. */
export function canRebaseOfflineEdits(local: readonly EditOp[], remote: readonly EditOp[]): boolean {
  const fields = new Set<string>();
  for (const op of local) {
    const keys = displayFields(op);
    if (!keys) return false;
    for (const key of keys) fields.add(key);
  }
  return remote.every((op) => {
    const keys = displayFields(op);
    return keys !== null && keys.every((key) => !fields.has(key));
  });
}
