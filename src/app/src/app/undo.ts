import { t } from '../i18n/index.ts';
import { planOf } from './plan.ts';
import { getState, store } from './store.ts';

/**
 * REQ_TOOLS: undo and redo of the changes that can be reverted (checking steps, inserting or
 * duplicating a node…). Each entry keeps how to revert itself and how to tell whether the plan is
 * still as the change left it: when something changed it afterwards (another device, a later edit),
 * reverting it would undo someone else's work, so the entry is refused with that reason instead.
 * Entries live in this tab only (they are about what this person just did here).
 *
 * An entry belongs to the account and the plan it was recorded in, and to the steps it touched by
 * their stable uids (a key such as «S1» may name another step later). Signing out, another account
 * or another plan empties both stacks; a change whose answer arrives after that is not kept; and a
 * step whose key now names another uid (the plan was replaced) refuses the entry. Reading the same
 * plan again (a refresh, a change from another device) keeps the history.
 */

/** Where an entry was recorded: the account and the plan on the screen, by their stable uids */
export interface UndoScope {
  readonly account: string;
  readonly plan: string;
}

/** The account and plan on the screen now (null: none, as before signing in) */
export function currentUndoScope(): UndoScope | null {
  const s = getState();
  const account = s.session?.uid;
  const plan = s.meta?.planUid;
  return account && plan ? { account, plan } : null;
}

const sameScope = (a: UndoScope | null, b: UndoScope | null): boolean => (a === null || b === null ? a === b : a.account === b.account && a.plan === b.plan);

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

/** An entry with where it was recorded: its scope and the uid of each step it touched (by key) */
interface Kept {
  entry: UndoEntry;
  scope: UndoScope | null;
  targets: ReadonlyArray<readonly [key: string, uid: string]>;
}

const done: Kept[] = [];
const undone: Kept[] = [];
let stacksScope: UndoScope | null = currentUndoScope();

// Signing out, another account or another plan: what the stacks hold is about the previous one
store.subscribe(() => {
  const now = currentUndoScope();
  if (sameScope(now, stacksScope)) return;
  stacksScope = now;
  done.length = 0;
  undone.length = 0;
});

/** The uid of each step key in the plan on the screen now */
function targetsOf(keys: readonly string[]): Array<readonly [string, string]> {
  const plan = planOf(getState());
  const out: Array<readonly [string, string]> = [];
  for (const key of keys) {
    const uid = plan?.nodes[key]?.uid;
    if (uid) out.push([key, uid]);
  }
  return out;
}

/** The entry is about what is on the screen: the same account and plan, every key still naming the same step */
function stillHere(k: Kept): boolean {
  if (!sameScope(k.scope, currentUndoScope())) return false;
  const plan = planOf(getState());
  return k.targets.every(([key, uid]) => plan?.nodes[key]?.uid === uid);
}

/**
 * A change that can be undone was confirmed by the server. `recordedIn` is the scope captured when
 * the change started (before waiting for the server): when the account or the plan changed since,
 * the entry is not kept (it would apply to another account's or plan's steps).
 */
export function pushUndo(e: UndoEntry, recordedIn: UndoScope | null = currentUndoScope()): void {
  if (!sameScope(recordedIn, currentUndoScope())) return;
  done.push({ entry: e, scope: recordedIn, targets: targetsOf(e.steps) });
  if (done.length > UNDO_LIMIT) done.shift();
  undone.length = 0;
}

export type UndoOutcome = { ok: true; label: string } | { ok: false; reason: 'empty' | 'conflict' | 'failed'; label?: string; detail?: string };

let running = false;

/** Why an entry that is not about the steps on the screen any more cannot be applied */
const notHere = (): string => t().areas.diagram.undo.changedSince;

/** Undoes the last change (or the last one of step `step`), if the plan is still as it left it */
export async function undoLast(step?: string): Promise<UndoOutcome> {
  if (running) return { ok: false, reason: 'failed' };
  const i = step ? findLast(done, (k) => k.entry.steps.includes(step)) : done.length - 1;
  const k = done[i];
  if (!k) return { ok: false, reason: 'empty' };
  const e = k.entry;
  const conflict = stillHere(k) ? e.conflict() : notHere();
  if (conflict) {
    // It cannot come back: forgotten, so the next undo does not hit it again
    done.splice(i, 1);
    return { ok: false, reason: 'conflict', label: e.label, detail: conflict };
  }
  running = true;
  try {
    const ok = await e.undo();
    if (!ok) return { ok: false, reason: 'failed', label: e.label };
    const at = done.indexOf(k);
    if (at >= 0) done.splice(at, 1);
    // Kept for redoing only while the same account and plan are on the screen
    if (e.redo && sameScope(k.scope, currentUndoScope())) undone.push(k);
    return { ok: true, label: e.label };
  } finally {
    running = false;
  }
}

export async function redoLast(): Promise<UndoOutcome> {
  if (running) return { ok: false, reason: 'failed' };
  const k = undone[undone.length - 1];
  const e = k?.entry;
  if (!k || !e?.redo) return { ok: false, reason: 'empty' };
  const conflict = stillHere(k) ? (e.redoConflict?.() ?? null) : notHere();
  if (conflict) {
    undone.pop();
    return { ok: false, reason: 'conflict', label: e.label, detail: conflict };
  }
  running = true;
  try {
    const ok = await e.redo();
    if (!ok) return { ok: false, reason: 'failed', label: e.label };
    const at = undone.indexOf(k);
    if (at >= 0) undone.splice(at, 1);
    if (sameScope(k.scope, currentUndoScope())) done.push(k);
    return { ok: true, label: e.label };
  } finally {
    running = false;
  }
}

/** Whether step `step` has a change to undo */
export const canUndoStep = (step: string): boolean => done.some((k) => k.entry.steps.includes(step));

export function clearUndo(): void {
  done.length = 0;
  undone.length = 0;
}

function findLast<T>(list: readonly T[], pred: (x: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (pred(list[i] as T)) return i;
  return -1;
}
