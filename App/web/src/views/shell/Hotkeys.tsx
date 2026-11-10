import { useEffect, useState } from 'react';
import { activateSaveShortcut, DEFAULT_HOTKEYS, hotkeyAction, readHotkeys, saveHotkeys, type Hotkey, type Hotkeys as Bindings } from '../../app/hotkeys.ts';
import { getState, store, update, useStore } from '../../app/store.ts';
import { clearSelection, closeSection, openDialog, setKanban, setView } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';

function labels(m: ReturnType<typeof useI18n>['m']): Record<Hotkey, string> {
  return { importYaml: m.settings.uploadYaml, diagram: m.nav.diagram, board: m.nav.board, calendar: m.nav.calendar, kanban: 'Kanban', settings: m.nav.settings, save: m.common.save, contextMenu: m.nav.menu };
}

function focusedSave(target: Element | null): HTMLButtonElement | null {
  const modal = Array.from(document.querySelectorAll('[role="dialog"]')).findLast((dialog) => !dialog.closest('[inert]'));
  const scope = modal ?? target?.closest('[data-hotkey-editor]');
  return scope?.querySelector<HTMLButtonElement>('[data-hotkey-save]:not(:disabled)') ?? null;
}

const CONTEXT_TARGET = '[data-node],[data-lane-menu],[data-agenda-date]';
const TEXT_FIELD = 'input,textarea,select,[contenteditable="true"]';

function availableInFocus(command: Hotkey, target: Element | null): boolean {
  const state = getState();
  if (command === 'save') return !!focusedSave(target);
  if (state.dialog || state.editor) return false;
  if (command === 'contextMenu') return !!target?.closest(CONTEXT_TARGET);
  return !target?.closest(TEXT_FIELD);
}

export function Hotkeys({ compact }: { compact: boolean }) {
  const { m } = useI18n();
  const account = useStore((s) => s.session?.uid ?? '');
  const [keys, setKeys] = useState(() => readHotkeys(account));
  const [show, setShow] = useState(false);
  useEffect(() => setKeys(readHotkeys(account)), [account]);
  useEffect(() => {
    const refresh = () => setKeys(readHotkeys(account));
    window.addEventListener('ap:hotkeys', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('ap:hotkeys', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [account]);

  useEffect(() => {
    let timer: number | undefined;
    const held = new Set<string>();
    const hide = () => {
      window.clearTimeout(timer);
      timer = undefined;
      setShow(false);
    };
    const keydown = (event: KeyboardEvent) => {
      const s = getState();
      if (!event.repeat) held.add(event.code || event.key);
      if (event.key === 'Control') {
        if (!compact && held.size === 1 && !event.repeat && !event.altKey && !event.shiftKey && !event.metaKey &&
            !event.defaultPrevented && !event.isComposing) timer = window.setTimeout(() => setShow(true), 450);
        return;
      }
      hide();
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      if (event.key === 'Escape' && !event.metaKey && !compact && !s.dialog && !s.editor && (s.multiSelection.length || s.selected || s.section)) {
        if (s.multiSelection.length || s.selected) clearSelection();
        else closeSection();
        if (event.cancelable) event.preventDefault();
        return;
      }
      const command = hotkeyAction(event, keys);
      const target = event.target instanceof Element ? event.target : null;
      if (!command || !availableInFocus(command, target)) return;
      if (command === 'save') {
        activateSaveShortcut(event, focusedSave(target));
        return;
      } else if (command === 'contextMenu') {
        if (!target) return;
        const box = target.getBoundingClientRect();
        if (target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left, clientY: box.bottom }))) return;
      } else {
        if (command === 'importYaml') openDialog({ kind: 'routes', via: 'yaml' });
        else if (command === 'settings') update({ section: 'settings', sheetOpen: false });
        else if (command === 'kanban') setKanban(true);
        else if (command === 'board') setKanban(false);
        else setView(command);
      }
      if (event.cancelable) event.preventDefault();
    };
    const keyup = (event: KeyboardEvent) => {
      held.delete(event.code || event.key);
      if (event.key === 'Control') hide();
    };
    const reset = () => { held.clear(); hide(); };
    let before = getState();
    const unsubscribe = store.subscribe(() => {
      const next = getState();
      if (next.dialog !== before.dialog || next.editor !== before.editor || next.session?.uid !== before.session?.uid) hide();
      before = next;
    });
    window.addEventListener('keydown', keydown);
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', reset);
    window.addEventListener('pointermove', hide, { passive: true });
    document.addEventListener('visibilitychange', reset);
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', reset);
      window.removeEventListener('pointermove', hide);
      document.removeEventListener('visibilitychange', reset);
    };
  }, [compact, keys]);

  if (compact || !show) return null;
  const names = labels(m);
  const items = (Object.keys(keys) as Hotkey[]).filter((key) => availableInFocus(key, document.activeElement));
  if (!items.length) return null;
  return <aside className="hotkey-map glass-strong" aria-label={m.panels.keysTitle}>
    <dl>{items.map((key) => <div key={key}><dt>{names[key]}</dt><dd><kbd>{keys[key]}</kbd></dd></div>)}</dl>
  </aside>;
}

export function HotkeySettings() {
  const { m } = useI18n();
  const uid = useStore((s) => s.session?.uid ?? '');
  const [keys, setKeys] = useState(() => readHotkeys(uid));
  const [error, setError] = useState(false);
  const names = labels(m);
  const submit = (next: Bindings) => {
    const saved = saveHotkeys(uid, next);
    setError(!saved);
    if (saved) window.dispatchEvent(new Event('ap:hotkeys'));
  };
  return <details className="details">
    <summary>{m.panels.keysTitle}</summary>
    <p className="note">Ctrl+Shift+E · Alt+1 · Shift+F10</p>
    {(Object.keys(keys) as Hotkey[]).map((key) => <label className="row" key={key}>{names[key]}
      <input value={keys[key]} onChange={(event) => setKeys((current) => ({ ...current, [key]: event.target.value }))} />
    </label>)}
    {error && <p role="alert">{m.common.unknownError}</p>}
    <button type="button" className="btn btn-filled" onClick={() => submit(keys)}>{m.notes.save}</button>
    <button type="button" className="btn btn-text" onClick={() => { setKeys({ ...DEFAULT_HOTKEYS }); submit({ ...DEFAULT_HOTKEYS }); }}>{m.panels.restore}</button>
  </details>;
}
