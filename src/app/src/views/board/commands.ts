import { UI_TIMING } from '@plan/config';
import { getDevicePref, setDevicePrefEntry, tabKeyOf } from '../../app/device.ts';
import { planOf } from '../../app/plan.ts';
import { registerCommand } from '../../app/shortcuts.ts';
import { getState } from '../../app/store.ts';
import { closeSection, setView } from '../../app/ui.ts';
import { t } from '../../i18n/index.ts';
import { announce } from '../../lib/announce.ts';
import { focusKanbanColumn } from './KanbanView.tsx';

/**
 * The owner's request «Agrega el hotkey correspondiente» (automatic Kanban): one command of the
 * diagram area's registry (so it is in the key map, the help and Settings → Shortcuts, and can be
 * rebound): it opens the Kanban, a view of its own since v0.8.3, on the «Haciendo» column, with the
 * focus on the first card in progress. Default keys Alt+2 (top row and numpad): the views keep the
 * order of the side bar, Alt+1 diagram, Alt+2 Kanban, Alt+3 board by line, Alt+4 calendar.
 */

export const KANBAN_COMMAND_ID = 'view.kanban';

export interface KanbanCommandEffects {
  setView: (view: 'kanban') => void;
  closeSection: () => void;
  remember: (tabUid: string | null) => void;
  focusDoing: () => void;
  later: (fn: () => void, ms: number) => void;
}

const defaultEffects: KanbanCommandEffects = {
  setView: (v) => setView(v),
  closeSection,
  remember: (tab) => {
    const mem = getDevicePref('kanban')[tabKeyOf(tab)];
    setDevicePrefEntry('kanban', tab, { ...mem, column: 'doing' });
  },
  // A static import: the Kanban is a view of the shell (UserApp imports it), so it is always loaded
  focusDoing: () => focusKanbanColumn('doing'),
  later: (fn, ms) => void window.setTimeout(fn, ms),
};

/** Opens the Kanban on what is being done now (also used by the tests with fake effects) */
export function openKanbanDoing(fx: KanbanCommandEffects = defaultEffects): void {
  const s = getState();
  fx.closeSection();
  fx.remember(s.prefs.tab);
  fx.setView('kanban');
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
    keys: ['Alt+Digit2', 'Alt+Numpad2'],
    available: () => (planOf(getState()) ? { ok: true } : { ok: false, reason: t().areas.diagram.commands.noPlan }),
    run: () => openKanbanDoing(fx),
  });
  registered = off;
  return () => {
    off();
    if (registered === off) registered = null;
  };
}
