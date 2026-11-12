import { logout } from '../../app/session.ts';
import { planOf } from '../../app/plan.ts';
import { install, installMode } from '../../app/pwa.ts';
import { getState } from '../../app/store.ts';
import { openDialog, openEditor, toggleSection } from '../../app/ui.ts';
import { t } from '../../i18n/index.ts';
import type { MenuItem } from '../ui/Menu.tsx';

/** Items of the «Add» menu (top bar on large screens, the round button on phones) */
export function addItems(): MenuItem[] {
  const m = t();
  const plan = planOf(getState());
  const selected = getState().selected;
  const selectedLane = selected ? plan?.nodes[selected]?.lane : null;
  const lane = plan?.lanes.find((l) => l.id === selectedLane && !l.synthetic) ?? null;
  return [
    { icon: 'wand', label: m.wizard.newStep, onSelect: () => openDialog({ kind: 'wizard', mode: 'step', line: lane?.uid ?? null }) },
    { icon: 'layers', label: m.wizard.newLine, onSelect: () => openDialog({ kind: 'wizard', mode: 'line', line: null }) },
    { icon: 'folder', label: m.tabs.add, onSelect: () => openDialog({ kind: 'tab', uid: null }) },
    { icon: 'tune', label: m.editor.plan, onSelect: () => openEditor({ kind: 'plan' }) },
    // v0.8.1: replacing or editing the plan with an assistant is the robot button of the side bar, and
    // the direct YAML operations live in Options (Settings → Plan); no copies of them here
  ];
}

/** Items of the account menu */
export function accountItems(): MenuItem[] {
  const m = t();
  return [
    { icon: 'idCard', label: m.profile.title, onSelect: () => openDialog({ kind: 'profile', required: false }) },
    { icon: 'settings', label: m.nav.settings, onSelect: () => toggleSection('settings') },
    { icon: 'key', label: m.password.change, onSelect: () => openDialog({ kind: 'password' }) },
    // Hidden inside the installed app (AP2_PWA_PROMPT: no redundant offer)
    ...(installMode() === 'installed' ? [] : [{ icon: 'install' as const, label: m.settings.installApp, onSelect: () => install() }]),
    { icon: 'palette', label: m.settings.appearanceMenu, onSelect: () => openDialog({ kind: 'appearance' }) },
    // Read-only links to some tabs (APP_COMPARTIR)
    { icon: 'share', label: m.shareDialog.menu, onSelect: () => openDialog({ kind: 'share', tab: getState().prefs.tab }) },
    { icon: 'school', label: m.tutorial.open, divider: true, onSelect: () => openDialog({ kind: 'tutorial', first: false }) },
    { icon: 'refresh', label: m.reload.button, onSelect: () => openDialog({ kind: 'reload' }) },
    { icon: 'logout', label: m.session.logout, divider: true, onSelect: () => void logout() },
  ];
}

/** Items of the menu of the administrator (its password lives in .env: it is not changed here) */
export function adminAccountItems(): MenuItem[] {
  const m = t();
  return [
    { icon: 'palette', label: m.settings.appearanceMenu, onSelect: () => openDialog({ kind: 'appearance' }) },
    { icon: 'refresh', label: m.reload.button, onSelect: () => openDialog({ kind: 'reload' }) },
    { icon: 'logout', label: m.session.logout, divider: true, onSelect: () => void logout() },
  ];
}
