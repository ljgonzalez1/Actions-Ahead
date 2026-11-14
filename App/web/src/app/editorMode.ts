import { useSyncExternalStore } from 'react';

/** AP2_EDITOR_AJUSTE: a device-only choice, never part of the plan or account preferences. */
export type EditorMode = 'simple' | 'advanced';
export const EDITOR_MODE_STORAGE = 'action-plan:editor-mode:v1';
const subscribers = new Set<() => void>();
let cached: EditorMode | null = null;

function readStorage(): EditorMode {
  try { return localStorage.getItem(EDITOR_MODE_STORAGE) === 'advanced' ? 'advanced' : 'simple'; }
  catch { return 'simple'; }
}
export function currentEditorMode(): EditorMode {
  if (cached === null) cached = readStorage();
  return cached;
}
export function setEditorMode(mode: EditorMode): void {
  if (mode !== 'simple' && mode !== 'advanced') return;
  // Persist first; even if storage is unavailable, this tab retains its current preference.
  try { localStorage.setItem(EDITOR_MODE_STORAGE, mode); } catch { /* private browsing */ }
  if (cached === mode) return;
  cached = mode;
  for (const listener of subscribers) listener();
}
function subscribe(listener: () => void): () => void {
  subscribers.add(listener);
  if (subscribers.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', storageChanged);
  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', storageChanged);
  };
}
function storageChanged(event: StorageEvent): void {
  if (event.key !== null && event.key !== EDITOR_MODE_STORAGE) return;
  const next = readStorage();
  if (cached === next) return;
  cached = next;
  for (const listener of subscribers) listener();
}
export function useEditorMode(): EditorMode {
  return useSyncExternalStore(subscribe, currentEditorMode, () => 'simple');
}
