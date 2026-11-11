import { useSyncExternalStore } from 'react';

/**
 * AP2_HERRAMIENTAS: undo and redo of the changes that can be reverted (checking steps, inserting or
 * duplicating a node…). Each entry keeps how to revert itself and how to tell whether the plan is
 * still as the change left it: when something changed it afterwards (another device, a later edit),
 * reverting it would undo someone else's work, so the entry is refused with that reason instead.
 * Entries live in this tab only (they are about what this person just did here).
 */

export interface UndoEntry {
  /** What it did, for the person («Completed 3 steps») */
  label: string;
  /** Null when the plan is still as the change left it (it can be reverted); else why not */
  conflict: () => string | null;
  /** Reverts it; resolves true when the server confirmed */
  undo: () => Promise<boolean>;
  /** Does it again after an undo (null: it cannot be redone); `conflict` is asked of the redo entry too */
  redo: (() => Promise<boolean>) | null;
  /** After an undo: whether the plan is as the undo left it (to allow redoing) */
  redoConflict?: () => string | null;
  /** Step keys it touched (the menu of a step offers to undo the last change of that step) */
  steps: readonly string[];
}

/** Changes kept for undo at most */
export const UNDO_LIMIT = 30;

const done: UndoEntry[] = [];
const undone: UndoEntry[] = [];
const listeners = new Set<() => void>();
let snapshot = { canUndo: false, canRedo: false, undoLabel: null as string | null, redoLabel: null as string | null };
const emit = () => {
  snapshot = { canUndo: done.length > 0, canRedo: undone.length > 0, undoLabel: done[done.length - 1]?.label ?? null, redoLabel: undone[undone.length - 1]?.label ?? null };
  for (const l of listeners) l();
};

/** A change that can be undone was confirmed by the server */
export function pushUndo(e: UndoEntry): void {
  done.push(e);
  if (done.length > UNDO_LIMIT) done.shift();
  undone.length = 0;
  emit();
}

export type UndoOutcome = { ok: true; label: string } | { ok: false; reason: 'empty' | 'conflict' | 'failed'; label?: string; detail?: string };

let running = false;

/** Undoes the last change (or the last one of step `step`), if the plan is still as it left it */
export async function undoLast(step?: string): Promise<UndoOutcome> {
  if (running) return { ok: false, reason: 'failed' };
  const i = step ? findLast(done, (e) => e.steps.includes(step)) : done.length - 1;
  const e = done[i];
  if (!e) return { ok: false, reason: 'empty' };
  const conflict = e.conflict();
  if (conflict) {
    // It cannot come back: forgotten, so the next undo does not hit it again
    done.splice(i, 1);
    emit();
    return { ok: false, reason: 'conflict', label: e.label, detail: conflict };
  }
  running = true;
  try {
    const ok = await e.undo();
    if (!ok) return { ok: false, reason: 'failed', label: e.label };
    done.splice(i, 1);
    if (e.redo) undone.push(e);
    emit();
    return { ok: true, label: e.label };
  } finally {
    running = false;
  }
}

export async function redoLast(): Promise<UndoOutcome> {
  if (running) return { ok: false, reason: 'failed' };
  const e = undone[undone.length - 1];
  if (!e?.redo) return { ok: false, reason: 'empty' };
  const conflict = e.redoConflict?.() ?? null;
  if (conflict) {
    undone.pop();
    emit();
    return { ok: false, reason: 'conflict', label: e.label, detail: conflict };
  }
  running = true;
  try {
    const ok = await e.redo();
    if (!ok) return { ok: false, reason: 'failed', label: e.label };
    undone.pop();
    done.push(e);
    emit();
    return { ok: true, label: e.label };
  } finally {
    running = false;
  }
}

/** Whether step `step` has a change to undo */
export const canUndoStep = (step: string): boolean => done.some((e) => e.steps.includes(step));

export function clearUndo(): void {
  done.length = 0;
  undone.length = 0;
  emit();
}

export function useUndoState(): typeof snapshot {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => snapshot,
    () => snapshot,
  );
}

function findLast<T>(list: readonly T[], pred: (x: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (pred(list[i] as T)) return i;
  return -1;
}
