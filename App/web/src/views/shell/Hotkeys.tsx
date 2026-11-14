import { useEffect, useState } from 'react';
import { DEFAULT_HOTKEYS, hotkeyOf, readHotkeys, saveHotkeys, type Hotkey, type Hotkeys as Bindings } from '../../app/hotkeys.ts';
import { getState, store, update, useStore } from '../../app/store.ts';
import { clearSelection, closeSection, openDialog, setKanban, setView } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';

function labels(m: ReturnType<typeof useI18n>['m']): Record<Hotkey, string> {
  return { importYaml: m.settings.uploadYaml, diagram: m.nav.diagram, board: m.nav.board, calendar: m.nav.calendar, kanban: 'Kanban', settings: m.nav.settings, save: m.notes.save, contextMenu: m.nav.menu };
}

function focusedSave(target: Element | null): HTMLButtonElement | null {
  const editor = target?.closest('[data-hotkey-editor]') ?? document.querySelector('[role="dialog"] [data-hotkey-save]')?.parentElement;
  return editor?.querySelector<HTMLButtonElement>('[data-hotkey-save]:not(:disabled)') ?? null;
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
      if (event.key === 'Control' && !event.repeat) {
        if (!compact && !s.selected && !s.multiSelection.length && !s.dialog && !event.altKey && !event.shiftKey && !event.metaKey) timer = window.setTimeout(() => setShow(true), 450);
        return;
      }
      hide();
      // Command-S on macOS is the same save action as Ctrl-S, not a browser Save Page.
      const commandSave = event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
        (event.code === 'KeyS' || event.key.toLowerCase() === 's');
      if (event.defaultPrevented || event.isComposing || (event.repeat && !commandSave) || (event.metaKey && !commandSave)) return;
      if (event.key === 'Escape' && !compact && !s.dialog && !s.editor && (s.multiSelection.length || s.selected || s.section)) {
        if (s.multiSelection.length || s.selected) clearSelection();
        else closeSection();
        if (event.cancelable) event.preventDefault();
        return;
      }
      const command = commandSave ? 'save' : (Object.keys(keys) as Hotkey[]).find((key) => keys[key] === hotkeyOf(event));
      if (!command || (s.dialog && command !== 'save')) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!command || !availableInFocus(command, target)) return;
      if (command === 'save') {
        const button = focusedSave(target);
        if (!button) return;
        if (!event.repeat) button.click();
      } else if (command === 'contextMenu') {
        if (!target?.closest('[data-node],[data-lane-menu],[data-agenda-date]')) return;
        const box = target.getBoundingClientRect();
        target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left, clientY: box.bottom }));
      } else {
        if (s.editor || target?.closest('input,textarea,select,[contenteditable="true"]')) return;
        if (command === 'importYaml') openDialog({ kind: 'routes', via: 'yaml' });
        else if (command === 'settings') update({ section: 'settings', sheetOpen: false });
        else if (command === 'kanban') setKanban(true);
        else if (command === 'board') setKanban(false);
        else setView(command);
      }
      if (event.cancelable) event.preventDefault();
    };
    const keyup = (event: KeyboardEvent) => { if (event.key === 'Control') hide(); };
    const unsubscribe = store.subscribe(() => {
      const s = getState();
      if (s.selected || s.multiSelection.length || s.dialog) hide();
    });
    window.addEventListener('keydown', keydown);
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', hide);
    window.addEventListener('pointermove', hide, { passive: true });
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', hide);
      window.removeEventListener('pointermove', hide);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [compact, keys]);

  if (compact || !show) return null;
  const names = labels(m);
  const items = (Object.keys(keys) as Hotkey[]).filter((key) => availableInFocus(key, document.activeElement));
  if (!items.length) return null;
  return <aside className="hotkey-map glass-strong" aria-label={m.panels.keysTitle}>
    <dl>{(Object.keys(keys) as Hotkey[]).map((key) => <div key={key}><dt>{names[key]}</dt><dd><kbd>{keys[key]}</kbd></dd></div>)}</dl>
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
