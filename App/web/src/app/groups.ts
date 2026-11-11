import { useCallback, useSyncExternalStore } from 'react';
import { groupPath } from '@plan/core';
import type { PlanDocument } from '@plan/core/file';

const listeners = new Set<() => void>();
let current = '';
let closed: ReadonlySet<string> = new Set();
const key = (id: string) => `ap:nested-groups:${id}`;
function ensure(id: string): ReadonlySet<string> {
  if (current === id) return closed;
  current = id;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key(id)) ?? '[]');
    closed = new Set(Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9]{64}$/.test(x)) : []);
  } catch { closed = new Set(); }
  return closed;
}
function publish(next: Set<string>): void {
  closed = next;
  try { localStorage.setItem(key(current), JSON.stringify([...closed])); } catch { /* optional */ }
  for (const fn of listeners) fn();
}
export function toggleGroupClosed(planUid: string, groupUid: string): void {
  const next = new Set(ensure(planUid));
  if (next.has(groupUid)) next.delete(groupUid);
  else next.add(groupUid);
  publish(next);
}
/** Programmatically reveal a descendant without changing the diagram view or zoom. */
export function revealStepGroups(doc: PlanDocument, stepUid: string): void {
  const next = new Set(ensure(doc.plan.uid));
  let changed = false;
  for (const group of groupPath(doc, stepUid)) if (next.delete(group.uid)) changed = true;
  if (changed) publish(next);
}
export function useClosedGroups(planUid: string): ReadonlySet<string> {
  const subscribe = useCallback((fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, []);
  const snapshot = useCallback(() => ensure(planUid), [planUid]);
  return useSyncExternalStore(subscribe, snapshot, () => new Set());
}
