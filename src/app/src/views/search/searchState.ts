import { useSyncExternalStore } from 'react';
import { planOf } from '../../app/plan.ts';
import { registerCommand } from '../../app/shortcuts.ts';
import { getState } from '../../app/store.ts';
import { t } from '../../i18n/index.ts';

/**
 * AP2_BUSCADOR_UI: whether the search box is open (one for the whole app), and its command in the
 * keyboard registry (listed in the key map, rebindable). The visible button of the top bar opens it too.
 */

let open = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export function openSearch(): void {
  if (open) return;
  open = true;
  emit();
}

export function closeSearch(): void {
  if (!open) return;
  open = false;
  emit();
}

export const isSearchOpen = (): boolean => open;

export function useSearchOpen(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => open,
    () => false,
  );
}

export const SEARCH_COMMAND_ID = 'search.open';

/** Registers the search command (UserApp, once); returns how to remove it */
export function registerSearchCommand(): () => void {
  const m = () => t().areas.views.commands;
  return registerCommand({
    id: SEARCH_COMMAND_ID,
    group: 'general',
    label: () => m().search,
    alternative: () => m().searchAlt,
    keys: ['Mod+Shift+KeyF'],
    allowInText: true,
    available: () => (planOf(getState()) ? { ok: true } : { ok: false, reason: t().areas.diagram.commands.noPlan }),
    run: () => openSearch(),
  });
}
