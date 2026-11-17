import { UID_PATTERN } from '@plan/config';
import { listStepContainers, type CompiledPlan } from '@plan/core';
import { useSyncExternalStore } from 'react';
import { readDevicePref, writeDevicePref } from '../../app/devicePrefsAdapter.ts';
import { registerAncestorExpander } from '../../app/navigate.ts';

/**
 * REQ_SUBGOAL_VIEW: which boxes (groups) are collapsed in the diagram, per plan, on this device only
 * (a view preference: never in the plan, never another device's). A collapsed box is drawn closed with
 * its name and progress; its steps are not drawn until it opens. Navigating to a step inside collapsed
 * boxes (the calendar, the search, the neighbours of a step, a link) opens exactly the boxes that hide
 * it, through the navigation controller's ancestor expander, and says which ones it opened.
 */

const keyOf = (planUid: string) => `groupFolds:${planUid}`;
const MAX_STORED = 4096;

const parse = (raw: unknown): string[] | null => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && UID_PATTERN.test(x)).slice(0, MAX_STORED) : null);

let planUid: string | null = null;
let folded: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

/** The collapsed boxes of a plan (read once per plan from this device) */
export function collapsedGroups(plan: Pick<CompiledPlan, 'uid'>): ReadonlySet<string> {
  if (planUid !== plan.uid) {
    planUid = plan.uid;
    folded = new Set(readDevicePref(keyOf(plan.uid), parse, []));
  }
  return folded;
}

function save(next: ReadonlySet<string>): void {
  folded = next;
  if (planUid) writeDevicePref(keyOf(planUid), [...next]);
  emit();
}

/** Collapses or opens a box (by group uid) */
export function setGroupCollapsed(plan: Pick<CompiledPlan, 'uid'>, groupUid: string, collapsed: boolean): void {
  const cur = collapsedGroups(plan);
  if (cur.has(groupUid) === collapsed) return;
  const next = new Set(cur);
  if (collapsed) next.add(groupUid);
  else next.delete(groupUid);
  save(next);
}

/** Opens the collapsed boxes that hide a step; returns the uids it opened (none: nothing hid it) */
export function expandContainersOf(plan: CompiledPlan, stepUid: string): string[] {
  const id = plan.uidToId[stepUid];
  if (!id) return [];
  const cur = collapsedGroups(plan);
  const opened = listStepContainers(plan, id)
    .map((g) => plan.groups?.[g]?.uid)
    .filter((u): u is string => !!u && cur.has(u));
  if (!opened.length) return [];
  const next = new Set(cur);
  for (const u of opened) next.delete(u);
  save(next);
  return opened;
}

/** Whether a step is hidden by a collapsed box */
export function isHiddenByGroup(plan: CompiledPlan, stepId: string, collapsed: ReadonlySet<string>): boolean {
  if (!collapsed.size) return false;
  return listStepContainers(plan, stepId).some((g) => {
    const u = plan.groups?.[g]?.uid;
    return !!u && collapsed.has(u);
  });
}

export function useCollapsedGroups(plan: Pick<CompiledPlan, 'uid'>): ReadonlySet<string> {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => collapsedGroups(plan),
    () => collapsedGroups(plan),
  );
}

let installed: (() => void) | null = null;

/** The navigation controller opens the boxes of a step before focusing it (installed by the shell) */
export function installGroupExpander(): () => void {
  installed?.();
  const off = registerAncestorExpander((uid, plan) => expandContainersOf(plan, uid));
  installed = off;
  return () => {
    off();
    if (installed === off) installed = null;
  };
}

/** Tests: forget what was read */
export function resetGroupFolds(): void {
  planUid = null;
  folded = new Set();
}
