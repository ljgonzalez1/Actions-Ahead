import { KEY_MAP } from '@plan/config';
import { useSyncExternalStore } from 'react';
import { t } from '../i18n/index.ts';
import { openTab } from './account.ts';
import { toggleCollapse } from './edits.ts';
import { KeyHold } from './keyHold.ts';
import { setNavigateEffects } from './navigate.ts';
import { planOf } from './plan.ts';
import { clearMultiSelection, multiSelection } from './selection.ts';
import { dispatchKey, isApplePlatform, isTextTarget, openContextMenuOf, registerCommand, releaseKey, saveActiveForm, type CommandContext } from './shortcuts.ts';
import { getState, update } from './store.ts';
import { closeSection, openDialog, openNode, setSidebar, setView, showSnack, toggleSection } from './ui.ts';
import { redoLast, undoLast, type UndoOutcome } from './undo.ts';
import { isCompactNow } from '../views/shell/useCompact.ts';

/**
 * The commands of v0.8.3 (AP2_ATAJOS_DEFINIR, section 7 of the spec) and the global wiring: the
 * keyboard dispatcher, the key map gesture (AP2_ATAJOS_CTRL) and the effects of the navigation
 * controller. `installAppCommands` is called once by the shell of a signed-in person.
 *
 * | Keys                 | Command                                               |
 * | -------------------- | ----------------------------------------------------- |
 * | Ctrl+Shift+E         | Import YAML (the normal flow: preview, confirmation)  |
 * | Alt+1 … Alt+4        | Diagram / Kanban / Board / Calendar (row and numpad)  |
 * | Ctrl+Shift+S         | Settings in the side bar                              |
 * | Ctrl+S               | Save the note, event or step being edited             |
 * | Shift+F10, Menu key  | Context menu of the focused element                   |
 * | Escape               | Close the active panel (dialogs follow their policy)  |
 * | Enter                | Activate the focused element (the element does it)    |
 * | Ctrl+Z, Ctrl+Shift+Z | Undo / redo the last change that can be reverted      |
 * | Ctrl+Enter           | Complete the selected steps                           |
 * | Alt+PageUp/PageDown  | Previous / next tab                                   |
 */

/* ───────────── Escape: the innermost thing first ───────────── */

/** Something Escape can close (a highlight, a menu…): returns true when it closed something */
export type EscapeHandler = () => boolean;
const escapeHandlers: EscapeHandler[] = [];

export function registerEscapeHandler(fn: EscapeHandler): () => void {
  escapeHandlers.push(fn);
  return () => {
    const i = escapeHandlers.indexOf(fn);
    if (i >= 0) escapeHandlers.splice(i, 1);
  };
}

/** Closes the innermost thing open: the selection of several steps (desktop), what the views registered, the sheet, the section */
export function closeActivePanel(compact = isCompactNow()): boolean {
  if (!compact && clearMultiSelection()) return true;
  for (let i = escapeHandlers.length - 1; i >= 0; i--) if (escapeHandlers[i]?.()) return true;
  const s = getState();
  if (s.sheetOpen || s.selected) {
    update({ sheetOpen: false, sheetFrom: null, selected: null });
    return true;
  }
  if (s.section) {
    closeSection();
    return true;
  }
  return false;
}

/* ───────────── The key map (held Ctrl) ───────────── */

let keyMapShown = false;
const keyMapListeners = new Set<() => void>();
const setKeyMap = (v: boolean) => {
  if (keyMapShown === v) return;
  keyMapShown = v;
  for (const l of keyMapListeners) l();
};
export function useKeyMapShown(): boolean {
  return useSyncExternalStore(
    (fn) => {
      keyMapListeners.add(fn);
      return () => keyMapListeners.delete(fn);
    },
    () => keyMapShown,
    () => false,
  );
}

/** Keys are being recorded for a shortcut (settings): holding Ctrl there is part of the new keys */
let recording = false;
export const setRecordingKeys = (on: boolean): void => {
  recording = on;
  if (on) setKeyMap(false);
};

/** The map never shows on the phone presentation, nor while a step is selected (v0.8.3: Ctrl-click on steps) */
export const keyMapSuppressed = (): boolean => {
  const s = getState();
  return recording || isCompactNow() || s.selected !== null || multiSelection().size > 0 || modalOpen();
};

/* ───────────── Context of a key ───────────── */

/** A dialog is open: one of the store, or one a view opened itself (every Modal marks the page with «modal-open») */
const modalOpen = (): boolean => {
  const s = getState();
  if (s.dialog !== null || s.editor !== null) return true;
  try {
    return typeof document !== 'undefined' && !!document.documentElement?.classList?.contains('modal-open');
  } catch {
    return false;
  }
};

export function commandContext(target: EventTarget | null): CommandContext {
  const s = getState();
  return { compact: isCompactNow(), inText: isTextTarget(target), modal: modalOpen(), readOnly: s.share !== null, target };
}

function sayUndo(r: UndoOutcome, redo: boolean): void {
  const m = t().areas.diagram.undo;
  if (r.ok) showSnack(redo ? m.redone({ what: r.label }) : m.undone({ what: r.label }));
  else if (r.reason === 'conflict') showSnack(m.conflict({ what: r.label ?? '', why: r.detail ?? '' }), undefined, 'warn');
  else if (r.reason === 'empty') showSnack(redo ? m.nothingToRedo : m.nothingToUndo);
}

/** The tabs in their order, the main one (null) first */
function tabCycle(): Array<string | null> {
  return [null, ...getState().tabs.map((x) => x.uid)];
}

let defaultsRegistered = false;

/** The v0.8.3 commands (once): other areas add theirs with registerCommand */
export function registerDefaultCommands(): void {
  if (defaultsRegistered) return;
  defaultsRegistered = true;
  const m = () => t().areas.diagram.commands;
  const signedIn = () => (getState().session ? { ok: true } : { ok: false, reason: m().needsSession });
  const editable = (ctx: CommandContext) => (ctx.readOnly ? { ok: false, reason: m().readOnly } : !planOf(getState()) ? { ok: false, reason: m().noPlan } : signedIn());

  registerCommand({
    id: 'plan.importYaml',
    group: 'plan',
    label: () => m().importYaml,
    alternative: () => m().importYamlAlt,
    keys: ['Mod+Shift+KeyE'],
    allowInText: true,
    available: editable,
    run: () => openDialog({ kind: 'yamlImport' }),
  });
  // The views in the order of the side bar: Alt+1 diagram, Alt+3 board by line, Alt+4 calendar
  // (Alt+2, the Kanban, is views/board/commands.ts: it also opens on the «Doing» column)
  const views = [
    ['view.diagram', 'diagram', 1],
    ['view.board', 'board', 3],
    ['view.calendar', 'calendar', 4],
  ] as const;
  for (const [id, view, n] of views)
    registerCommand({
      id,
      group: 'views',
      label: () => m()[view],
      alternative: () => m().viewsAlt,
      keys: [`Alt+Digit${n}`, `Alt+Numpad${n}`],
      available: () => (getState().device.view === view && !getState().section ? { ok: false, reason: m().alreadyThere } : { ok: true }),
      run: () => {
        closeSection();
        setView(view);
      },
    });
  registerCommand({
    id: 'settings.open',
    group: 'general',
    label: () => m().settings,
    alternative: () => m().settingsAlt,
    keys: ['Mod+Shift+KeyS'],
    allowInText: true,
    available: signedIn,
    run: (ctx) => {
      if (!ctx.compact && !getState().device.sidebarOpen) setSidebar(true);
      if (getState().section !== 'settings') toggleSection('settings');
    },
  });
  registerCommand({
    id: 'form.save',
    group: 'edit',
    label: () => m().save,
    where: () => m().saveWhere,
    alternative: () => m().saveAlt,
    keys: ['Mod+KeyS'],
    allowInText: true,
    allowInModal: true,
    // Always handled: the browser's «Save page» is never what someone in the app wants
    run: () => {
      const r = saveActiveForm();
      if (r.ok) return;
      if (r.reason === 'busy') showSnack(m().saving);
      else if (r.reason === 'blocked') showSnack(r.detail ?? m().fixFirst, undefined, 'warn');
      else showSnack(m().nothingToSave);
    },
  });
  registerCommand({
    id: 'menu.context',
    group: 'general',
    label: () => m().contextMenu,
    where: () => m().contextMenuWhere,
    alternative: () => m().contextMenuAlt,
    keys: ['Shift+F10', 'ContextMenu'],
    run: (ctx) => openContextMenuOf(ctx.target instanceof Element ? ctx.target : null),
  });
  registerCommand({
    id: 'panel.close',
    group: 'general',
    label: () => m().close,
    where: () => m().closeWhere,
    keys: ['Escape'],
    rebindable: false,
    allowInText: true,
    priority: -1,
    run: () => closeActivePanel(),
  });
  registerCommand({
    id: 'focus.activate',
    group: 'general',
    label: () => m().activate,
    where: () => m().activateWhere,
    keys: ['Enter'],
    rebindable: false,
    element: true,
    run: () => false,
  });
  registerCommand({
    id: 'edit.undo',
    group: 'edit',
    label: () => m().undo,
    alternative: () => m().undoAlt,
    keys: ['Mod+KeyZ'],
    available: (ctx) => (ctx.readOnly ? { ok: false, reason: m().readOnly } : { ok: true }),
    run: () => void undoLast().then((r) => sayUndo(r, false)),
  });
  registerCommand({
    id: 'edit.redo',
    group: 'edit',
    label: () => m().redo,
    keys: [isApplePlatform() ? 'Mod+Shift+KeyZ' : 'Mod+KeyY', ...(isApplePlatform() ? [] : ['Mod+Shift+KeyZ'])],
    available: (ctx) => (ctx.readOnly ? { ok: false, reason: m().readOnly } : { ok: true }),
    run: () => void redoLast().then((r) => sayUndo(r, true)),
  });
  registerCommand({
    id: 'tab.next',
    group: 'views',
    label: () => m().nextTab,
    keys: ['Alt+PageDown'],
    available: () => (getState().tabs.length ? { ok: true } : { ok: false, reason: m().noTabs }),
    run: () => {
      const list = tabCycle();
      const i = list.indexOf(getState().prefs.tab);
      openTab(list[(i + 1) % list.length] ?? null);
    },
  });
  registerCommand({
    id: 'tab.previous',
    group: 'views',
    label: () => m().previousTab,
    keys: ['Alt+PageUp'],
    available: () => (getState().tabs.length ? { ok: true } : { ok: false, reason: m().noTabs }),
    run: () => {
      const list = tabCycle();
      const i = list.indexOf(getState().prefs.tab);
      openTab(list[(i - 1 + list.length) % list.length] ?? null);
    },
  });
}

/* ───────────── Installing it in the page ───────────── */

/** Effects of the navigation controller in the app */
function installNavigateEffects(): void {
  setNavigateEffects({
    openTab,
    expandLine: (uid) => {
      if (getState().lines[uid]?.collapsed) return toggleCollapse(uid);
    },
    setView,
    openNode,
    openArchive: () => {
      if (getState().section !== 'archive') toggleSection('archive');
    },
    notify: (message) => showSnack(message, undefined, 'warn'),
    later: (fn, ms) => void window.setTimeout(fn, ms),
  });
}

/** The keyboard of the app and the key map; returns how to remove them */
export function installAppCommands(): () => void {
  registerDefaultCommands();
  installNavigateEffects();
  const hold = new KeyHold({
    delayMs: KEY_MAP.holdDelayMs,
    moveTolerancePx: KEY_MAP.moveTolerancePx,
    suppressed: keyMapSuppressed,
    holdKeys: isApplePlatform() ? ['Control', 'Meta'] : ['Control'],
    onChange: setKeyMap,
  });
  // The gesture sees every key first (capture), whatever a component does with it
  const keydownCapture = (e: KeyboardEvent) => hold.keydown(e);
  const keyupCapture = (e: KeyboardEvent) => {
    hold.keyup(e);
    releaseKey(e.code);
  };
  // Commands run after the components had their chance (bubble): a field or a menu that handled the key wins
  const keydown = (e: KeyboardEvent) => {
    dispatchKey(e, commandContext(e.target));
  };
  const move = (e: PointerEvent) => hold.pointermove(e.clientX, e.clientY);
  const interrupt = () => hold.interrupt();
  const reset = () => {
    hold.reset();
    releaseKey();
  };
  const visibility = () => {
    if (document.hidden) reset();
  };
  window.addEventListener('keydown', keydownCapture, true);
  window.addEventListener('keyup', keyupCapture, true);
  window.addEventListener('keydown', keydown);
  window.addEventListener('pointermove', move, { capture: true, passive: true });
  window.addEventListener('pointerdown', interrupt, { capture: true, passive: true });
  window.addEventListener('wheel', interrupt, { capture: true, passive: true });
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', visibility);
  return () => {
    reset();
    window.removeEventListener('keydown', keydownCapture, true);
    window.removeEventListener('keyup', keyupCapture, true);
    window.removeEventListener('keydown', keydown);
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerdown', interrupt, true);
    window.removeEventListener('wheel', interrupt, true);
    window.removeEventListener('blur', reset);
    document.removeEventListener('visibilitychange', visibility);
    setNavigateEffects(null);
  };
}
