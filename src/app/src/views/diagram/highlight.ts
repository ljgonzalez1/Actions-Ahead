import { useSyncExternalStore } from 'react';

/**
 * AP2_HERRAMIENTAS: the step whose connections are highlighted in the diagram (its tracks and its
 * direct neighbours stand out, the rest is dimmed). One at a time; Escape or the chip clears it.
 * Shared by the menu of a step (from the diagram or from its sheet) and the diagram.
 *
 * It is kept by the step's uid, not by its key: renaming the key keeps it, and a key used again by
 * another step, another plan or another account never inherits it (a uid of another plan simply
 * matches nothing there).
 */

let current: string | null = null;
const listeners = new Set<() => void>();

export const highlighted = (): string | null => current;

export function setHighlight(id: string | null): void {
  if (current === id) return;
  current = id;
  for (const l of listeners) l();
}

export const toggleHighlight = (id: string): void => setHighlight(current === id ? null : id);

export function useHighlight(): string | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
    () => null,
  );
}
