import { UI_TIMING } from '@plan/config';
import { getDevicePref, setDevicePrefEntry, tabKeyOf } from '../../app/device.ts';
import { planOf } from '../../app/plan.ts';
import { registerCommand } from '../../app/shortcuts.ts';
import { getState } from '../../app/store.ts';
import { closeSection, setView } from '../../app/ui.ts';
import { t } from '../../i18n/index.ts';
import { announce } from '../../lib/announce.ts';

/**
 * The owner's request «Agrega el hotkey correspondiente» (automatic Kanban): one command of the
 * diagram area's registry (so it is in the key map, the help and Settings → Shortcuts, and can be
 * rebound): it opens the board on its Kanban tab, on the «Haciendo» column, with the focus on the
 * first card in progress. Default keys Alt+4 (top row and numpad), next to Alt+1/2/3 for the views.
 */

export const KANBAN_COMMAND_ID = 'view.kanban';

export interface KanbanCommandEffects {
  setView: (view: 'board') => void;
  closeSection: () => void;
  remember: (tabUid: string | null) => void;
  focusDoing: () => void;
  later: (fn: () => void, ms: number) => void;
}

const defaultEffects: KanbanCommandEffects = {
  setView: (v) => setView(v),
  closeSection,
  remember: (tab) => {
    const mem = getDevicePref('board')[tabKeyOf(tab)];
    setDevicePrefEntry('board', tab, { ...mem, inner: 'kanban', column: 'doing' });
  },
  focusDoing: () =>
    void import('./KanbanView.tsx').then(({ focusKanbanColumn }) => {
      focusKanbanColumn('doing');
    }),
  later: (fn, ms) => void window.setTimeout(fn, ms),
};

/** Opens the automatic board on what is being done now (also used by the tests with fake effects) */
export function openKanbanDoing(fx: KanbanCommandEffects = defaultEffects): void {
  const s = getState();
  fx.closeSection();
  fx.remember(s.prefs.tab);
  fx.setView('board');
  fx.later(() => fx.focusDoing(), UI_TIMING.focusDelayMs);
  const plan = planOf(s);
  if (plan) announce(t().areas.views.kanban.openedDoing);
}

let registered: (() => void) | null = null;

/** Registers the command once (UserApp); returns how to remove it */
export function registerKanbanCommand(fx: KanbanCommandEffects = defaultEffects): () => void {
  registered?.();
  const m = () => t().areas.views.commands;
  const off = registerCommand({
    id: KANBAN_COMMAND_ID,
    group: 'views',
    label: () => m().kanban,
    where: () => m().kanbanWhere,
    alternative: () => m().kanbanAlt,
    keys: ['Alt+Digit4', 'Alt+Numpad4'],
    available: () => (planOf(getState()) ? { ok: true } : { ok: false, reason: t().areas.diagram.commands.noPlan }),
    run: () => openKanbanDoing(fx),
  });
  registered = off;
  return () => {
    off();
    if (registered === off) registered = null;
  };
}
