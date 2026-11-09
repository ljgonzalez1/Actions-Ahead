import { logout } from '../../app/session.ts';
import { downloadYaml } from '../../app/files.ts';
import { planOf } from '../../app/plan.ts';
import { install } from '../../app/pwa.ts';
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
    { icon: 'editNote', label: m.routes.modify, divider: true, onSelect: () => openDialog({ kind: 'routes', via: null }) },
    { icon: 'swapHoriz', label: m.routes.replace, onSelect: () => openDialog({ kind: 'routes', via: null }) },
    // Copies of the entries of the settings (APP_ACCESO_YAML, APP_ACCESO_DOCUMENTO), each its own item
    { icon: 'uploadFile', label: m.settings.uploadYaml, onSelect: () => openDialog({ kind: 'routes', via: 'yaml' }) },
    { icon: 'smartToy', label: m.docs.title, onSelect: () => openDialog({ kind: 'routes', via: 'ai' }) },
    { icon: 'download', label: m.settings.downloadYaml, onSelect: () => void downloadYaml() },
  ];
}

/** Items of the account menu */
export function accountItems(): MenuItem[] {
  const m = t();
  return [
    { icon: 'idCard', label: m.profile.title, onSelect: () => openDialog({ kind: 'profile', required: false }) },
    { icon: 'settings', label: m.nav.settings, onSelect: () => toggleSection('settings') },
    { icon: 'key', label: m.password.change, onSelect: () => openDialog({ kind: 'password' }) },
    { icon: 'install', label: m.settings.installApp, onSelect: () => void install() },
    { icon: 'palette', label: m.settings.appearanceMenu, onSelect: () => openDialog({ kind: 'appearance' }) },
    // Read-only links to some tabs (APP_COMPARTIR)
    { icon: 'share', label: m.shareDialog.menu, onSelect: () => openDialog({ kind: 'share', tab: getState().prefs.tab }) },
    // Copies of the entries of the settings (APP_ACCESO_DOCUMENTO, APP_ACCESO_YAML)
    { icon: 'smartToy', label: m.docs.title, divider: true, onSelect: () => openDialog({ kind: 'routes', via: 'ai' }) },
    { icon: 'uploadFile', label: m.settings.uploadYaml, onSelect: () => openDialog({ kind: 'routes', via: 'yaml' }) },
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
