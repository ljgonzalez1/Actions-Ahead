import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDevicePrefsBackend, type DevicePrefsBackend } from '../src/app/devicePrefsAdapter.ts';
import {
  activeSaveTarget,
  bindingConflicts,
  bindingProblems,
  bindingsOf,
  chordsOfEvent,
  chordText,
  digitTwin,
  dispatchKey,
  formatChord,
  isTextTarget,
  listCommands,
  openContextMenuOf,
  parseChord,
  registerCommand,
  registerContextMenuProvider,
  registerSaveTarget,
  releaseKey,
  reloadBindings,
  reservedKind,
  resetAllBindings,
  saveActiveForm,
  setBinding,
  type CommandContext,
  type KeyEventLike,
} from '../src/app/shortcuts.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_SHORTCUTS_DEFINE, REQ_SHORTCUTS_IMPLEMENT (and the owner's request: rebinding from Settings): the
 * declarative registry, the chords (Digit and Numpad, letters by their printed key), the dispatcher
 * (repeat, IME composition, text fields, dialogs, availability, preventDefault only when a command
 * runs), conflicts with each other and with the browser and the system, the bindings kept on this
 * device, Ctrl+S without double submission, and Shift+F10 for the focused element.
 */

const NAMES = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', escape: 'Esc', enter: 'Enter', menu: 'Menu', space: 'Space' };

function memoryBackend(): DevicePrefsBackend & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, read: (k) => data.get(k) ?? null, write: (k, v) => void data.set(k, v), remove: (k) => void data.delete(k) };
}

const ctx = (over: Partial<CommandContext> = {}): CommandContext => ({ compact: false, inText: false, modal: false, readOnly: false, target: null, ...over });

function key(over: Partial<KeyEventLike> & { key: string; code: string }): KeyEventLike & { prevented: boolean } {
  const e = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, cancelable: true, prevented: false, ...over } as KeyEventLike & { prevented: boolean };
  e.preventDefault = () => {
    e.prevented = true;
  };
  return e;
}

let backend: ReturnType<typeof memoryBackend>;
const offs: Array<() => void> = [];
const reg = (...args: Parameters<typeof registerCommand>) => {
  const off = registerCommand(...args);
  offs.push(off);
  return off;
};

beforeEach(() => {
  backend = memoryBackend();
  setDevicePrefsBackend(backend);
  reloadBindings();
  releaseKey();
});
afterEach(() => {
  while (offs.length) offs.pop()?.();
});

describe('chords', () => {
  it('parse and print the stored form, and refuse invalid ones', () => {
    expect(parseChord('Mod+Shift+KeyE')).toEqual({ mod: true, alt: false, shift: true, code: 'KeyE' });
    expect(chordText(parseChord('Alt+Digit1')!)).toBe('Alt+Digit1');
    expect(parseChord('Hyper+KeyE')).toBeNull();
    expect(parseChord('Mod+')).toBeNull();
    expect(parseChord('Mod+Key E')).toBeNull();
  });

  it('read an event by the printed letter first, then by the physical key (AZERTY: the key labelled Z)', () => {
    const azertyZ = chordsOfEvent({ key: 'z', code: 'KeyW', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, false)!;
    expect(azertyZ.map(chordText)).toEqual(['Mod+KeyZ', 'Mod+KeyW']);
    // With Alt the printed character changes (¡ on a Mac): only the physical key counts
    expect(chordsOfEvent({ key: '¡', code: 'Digit1', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false }, true)!.map(chordText)).toEqual(['Alt+Digit1']);
    // The numpad gives its own code
    expect(chordsOfEvent({ key: '1', code: 'Numpad1', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false }, false)!.map(chordText)).toEqual(['Alt+Numpad1']);
  });

  it('a lone modifier, or the system modifier, is no chord of the app', () => {
    expect(chordsOfEvent({ key: 'Control', code: 'ControlLeft', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, false)).toBeNull();
    // Windows key + S (search), Ctrl + S on a Mac (not ⌘S)
    expect(chordsOfEvent({ key: 's', code: 'KeyS', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }, false)).toBeNull();
    expect(chordsOfEvent({ key: 's', code: 'KeyS', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, true)).toBeNull();
    // ⌘ is «Mod» on Apple devices
    expect(chordsOfEvent({ key: 's', code: 'KeyS', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }, true)!.map(chordText)).toContain('Mod+KeyS');
  });

  it('digits have a numpad twin, and are printed for people', () => {
    expect(chordText(digitTwin(parseChord('Alt+Digit2')!)!)).toBe('Alt+Numpad2');
    expect(chordText(digitTwin(parseChord('Alt+Numpad3')!)!)).toBe('Alt+Digit3');
    expect(digitTwin(parseChord('Alt+KeyA')!)).toBeNull();
    expect(formatChord(parseChord('Mod+Shift+KeyE')!, NAMES, false)).toBe('Ctrl+Shift+E');
    expect(formatChord(parseChord('Mod+Shift+KeyE')!, NAMES, true)).toBe('⌘⇧E');
    expect(formatChord(parseChord('Alt+Numpad1')!, NAMES, false)).toBe('Alt+1');
    expect(formatChord(parseChord('Shift+F10')!, { ...NAMES, shift: 'Shift' }, false)).toBe('Shift+F10');
  });

  it('knows what the browser and the system keep, and what would get in the way of typing', () => {
    const table: Array<[string, string | null]> = [
      ['Mod+KeyW', 'system'],
      ['Mod+KeyT', 'system'],
      ['Alt+F4', 'system'],
      ['Mod+KeyP', 'browser'],
      ['Mod+KeyF', 'browser'],
      ['Mod+Digit1', 'browser'],
      ['KeyA', 'typing'],
      ['Shift+KeyA', 'typing'],
      ['Digit1', 'typing'],
      ['Escape', 'fixed'],
      ['Enter', 'fixed'],
      ['Mod+Shift+KeyK', null],
      ['Alt+KeyK', null],
      ['F8', null],
    ];
    for (const [text, kind] of table) expect([text, reservedKind(parseChord(text)!)]).toEqual([text, kind]);
  });
});

describe('dispatching (REQ_SHORTCUTS_IMPLEMENT)', () => {
  it('runs one command per gesture, prevents the browser only then, and ignores repeat and composition', () => {
    const run = vi.fn();
    reg({ id: 'test.save', group: 'edit', label: () => 'Save', keys: ['Mod+KeyS'], allowInText: true, run });
    const first = key({ key: 's', code: 'KeyS', ctrlKey: true });
    expect(dispatchKey(first, ctx(), false)).toEqual({ status: 'ran', id: 'test.save' });
    expect(first.prevented).toBe(true);
    // The key held: its repeats never run it again, but the browser does not get them either (no «Save page»)
    const repeat = key({ key: 's', code: 'KeyS', ctrlKey: true, repeat: true });
    expect(dispatchKey(repeat, ctx(), false)).toEqual({ status: 'ignored', why: 'repeat' });
    expect(repeat.prevented).toBe(true);
    releaseKey('KeyS');
    // A repeat with nothing that ran first (the key was already down when the page got the focus): left alone
    const orphan = key({ key: 's', code: 'KeyS', ctrlKey: true, repeat: true });
    expect(dispatchKey(orphan, ctx(), false).status).toBe('ignored');
    expect(orphan.prevented).toBe(false);
    // Writing with an IME (composition, or the 229 key of Android keyboards)
    const ime = key({ key: 's', code: 'KeyS', ctrlKey: true, isComposing: true });
    expect(dispatchKey(ime, ctx(), false)).toEqual({ status: 'ignored', why: 'composition' });
    expect(dispatchKey(key({ key: 'Process', code: '', keyCode: 229 }), ctx(), false)).toEqual({ status: 'ignored', why: 'composition' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('leaves the key to whoever handled it first, and to the browser when nothing matches', () => {
    const run = vi.fn();
    reg({ id: 'test.x', group: 'edit', label: () => 'X', keys: ['Mod+Shift+KeyK'], run });
    const handled = key({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true, defaultPrevented: true });
    expect(dispatchKey(handled, ctx(), false)).toEqual({ status: 'ignored', why: 'handled' });
    const other = key({ key: 'j', code: 'KeyJ', ctrlKey: true });
    expect(dispatchKey(other, ctx(), false)).toEqual({ status: 'none' });
    expect(other.prevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('respects text fields, dialogs, the phone presentation and availability (and then never prevents)', () => {
    const typed = vi.fn();
    reg({ id: 'test.alt1', group: 'views', label: () => 'Diagram', keys: ['Alt+Digit1', 'Alt+Numpad1'], run: typed });
    reg({ id: 'test.desk', group: 'diagram', label: () => 'Desk', keys: ['Mod+Shift+KeyY'], desktopOnly: true, run: typed });
    reg({ id: 'test.off', group: 'plan', label: () => 'Off', keys: ['Mod+Shift+KeyO'], available: () => ({ ok: false, reason: 'Not now' }), run: typed });
    const alt1 = () => key({ key: '1', code: 'Digit1', altKey: true });
    expect(dispatchKey(alt1(), ctx({ inText: true }), false).status).toBe('none');
    expect(dispatchKey(alt1(), ctx({ modal: true }), false).status).toBe('none');
    const off = key({ key: 'O', code: 'KeyO', ctrlKey: true, shiftKey: true });
    expect(dispatchKey(off, ctx(), false)).toEqual({ status: 'unavailable', id: 'test.off', reason: 'Not now' });
    expect(off.prevented).toBe(false);
    expect(dispatchKey(key({ key: 'Y', code: 'KeyY', ctrlKey: true, shiftKey: true }), ctx({ compact: true }), false).status).toBe('none');
    expect(typed).not.toHaveBeenCalled();
    // Top row and numpad are the same command
    expect(dispatchKey(alt1(), ctx(), false).status).toBe('ran');
    expect(dispatchKey(key({ key: '1', code: 'Numpad1', altKey: true }), ctx(), false).status).toBe('ran');
    expect(typed).toHaveBeenCalledTimes(2);
  });

  it('a command that did nothing after all lets the browser have the key; one that throws is contained', () => {
    reg({ id: 'test.none', group: 'general', label: () => 'Menu', keys: ['Shift+F10'], run: () => false });
    const e = key({ key: 'F10', code: 'F10', shiftKey: true });
    expect(dispatchKey(e, ctx(), false).status).toBe('none');
    expect(e.prevented).toBe(false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    reg({
      id: 'test.boom',
      group: 'general',
      label: () => 'Boom',
      keys: ['Mod+Shift+KeyU'],
      run: () => {
        throw new Error('boom');
      },
    });
    expect(dispatchKey(key({ key: 'U', code: 'KeyU', ctrlKey: true, shiftKey: true }), ctx(), false).status).toBe('unavailable');
    warn.mockRestore();
  });

  it('the most specific command wins when two share keys in different contexts', () => {
    const general = vi.fn();
    const specific = vi.fn();
    reg({ id: 'test.general', group: 'general', label: () => 'General', keys: ['Mod+Shift+KeyL'], run: general });
    reg({ id: 'test.specific', group: 'diagram', label: () => 'Specific', keys: ['Mod+Shift+KeyL'], priority: 5, available: () => ({ ok: true }), run: specific });
    dispatchKey(key({ key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true }), ctx(), false);
    expect(specific).toHaveBeenCalledTimes(1);
    expect(general).not.toHaveBeenCalled();
  });

  it('knows what is a text field', () => {
    const el = (tag: string, extra: Record<string, unknown> = {}) => ({ tagName: tag.toUpperCase(), closest: () => null, isContentEditable: false, ...extra }) as unknown as EventTarget;
    expect(isTextTarget(el('textarea'))).toBe(true);
    expect(isTextTarget(el('input', { type: 'text' }))).toBe(true);
    expect(isTextTarget(el('input', { type: 'search' }))).toBe(true);
    expect(isTextTarget(el('input', { type: 'checkbox' }))).toBe(false);
    expect(isTextTarget(el('div', { isContentEditable: true }))).toBe(true);
    expect(isTextTarget(el('button'))).toBe(false);
    expect(isTextTarget(null)).toBe(false);
  });
});

describe(`rebinding on this device (${FORMAT_VERSION} request)`, () => {
  beforeEach(() => {
    reg({ id: 'test.import', group: 'plan', label: () => 'Import', keys: ['Mod+Shift+KeyE'], run: () => undefined });
    reg({ id: 'test.settings', group: 'general', label: () => 'Settings', keys: ['Mod+Shift+KeyS'], run: () => undefined });
    reg({ id: 'test.view', group: 'views', label: () => 'Board', keys: ['Alt+Digit2', 'Alt+Numpad2'], run: () => undefined });
    reg({ id: 'test.esc', group: 'general', label: () => 'Close', keys: ['Escape'], rebindable: false, run: () => undefined });
  });

  it('refuses keys of another command, of the browser or the system, typing keys, and fixed commands', () => {
    expect(bindingProblems('test.import', parseChord('Mod+Shift+KeyS')!)).toEqual([{ kind: 'conflict', with: 'test.settings' }]);
    // The numpad twin of another command's digit is a conflict too
    expect(bindingProblems('test.import', parseChord('Alt+Numpad2')!)).toEqual([{ kind: 'conflict', with: 'test.view' }]);
    expect(bindingProblems('test.import', parseChord('Mod+KeyW')!)).toEqual([{ kind: 'reserved', reserved: 'system' }]);
    expect(bindingProblems('test.import', parseChord('Mod+KeyP')!)).toEqual([{ kind: 'reserved', reserved: 'browser' }]);
    expect(bindingProblems('test.import', parseChord('KeyQ')!)).toEqual([{ kind: 'reserved', reserved: 'typing' }]);
    expect(bindingProblems('test.esc', parseChord('Mod+KeyK')!)).toEqual([{ kind: 'fixed' }]);
    expect(bindingProblems('gone', parseChord('Mod+KeyK')!)).toEqual([{ kind: 'unknown' }]);
    expect(setBinding('test.import', parseChord('Mod+Shift+KeyS')!)).toMatchObject({ ok: false });
    expect(bindingsOf('test.import').map(chordText)).toEqual(['Mod+Shift+KeyE']);
  });

  it('keeps the new keys on this device (with the digit twin), and goes back to the defaults', () => {
    expect(setBinding('test.view', parseChord('Alt+Digit7')!)).toEqual({ ok: true });
    expect(bindingsOf('test.view').map(chordText)).toEqual(['Alt+Digit7', 'Alt+Numpad7']);
    expect(JSON.parse(backend.data.get('shortcuts') ?? '{}')).toEqual({ 'test.view': ['Alt+Digit7', 'Alt+Numpad7'] });
    // Read again (a reload of the page): the same keys
    reloadBindings();
    expect(bindingsOf('test.view').map(chordText)).toEqual(['Alt+Digit7', 'Alt+Numpad7']);
    // The old keys run nothing now; the new ones do
    expect(dispatchKey(key({ key: '2', code: 'Digit2', altKey: true }), ctx(), false).status).toBe('none');
    expect(dispatchKey(key({ key: '7', code: 'Digit7', altKey: true }), ctx(), false)).toEqual({ status: 'ran', id: 'test.view' });
    setBinding('test.view', null);
    expect(bindingsOf('test.view').map(chordText)).toEqual(['Alt+Digit2', 'Alt+Numpad2']);
    setBinding('test.import', parseChord('Mod+Shift+KeyK')!);
    resetAllBindings();
    expect(bindingsOf('test.import').map(chordText)).toEqual(['Mod+Shift+KeyE']);
  });

  it('a default of the app is never refused for its own command (Ctrl+S, Ctrl+Shift+E…)', () => {
    setBinding('test.import', parseChord('Mod+Shift+KeyK')!);
    expect(setBinding('test.import', parseChord('Mod+Shift+KeyE')!)).toEqual({ ok: true });
  });

  it('a stored value that is not valid is ignored (another version, a hand-edited storage)', () => {
    backend.data.set('shortcuts', JSON.stringify({ 'test.view': ['nonsense', 42, 'Alt+Digit9'], __proto__: ['Mod+KeyA'], 'BAD ID': ['Mod+KeyK'] }));
    reloadBindings();
    expect(bindingsOf('test.view').map(chordText)).toEqual(['Alt+Digit9']);
    backend.data.set('shortcuts', '{not json');
    reloadBindings();
    expect(bindingsOf('test.view').map(chordText)).toEqual(['Alt+Digit2', 'Alt+Numpad2']);
  });

  it('reports commands that share keys (a default of another area colliding with a chosen key)', () => {
    expect(setBinding('test.import', parseChord('Mod+Shift+KeyG')!)).toEqual({ ok: true });
    expect(bindingConflicts()).toEqual([]);
    reg({ id: 'test.late', group: 'views', label: () => 'Kanban', keys: ['Mod+Shift+KeyG'], run: () => undefined });
    expect(bindingConflicts()).toEqual([{ a: 'test.import', b: 'test.late', chord: 'Mod+Shift+KeyG' }]);
  });

  it('every command of the registry is listed for the help', () => {
    expect(listCommands().map((c) => c.id)).toEqual(expect.arrayContaining(['test.import', 'test.settings', 'test.view', 'test.esc']));
    expect(() => registerCommand({ id: 'test.bad', group: 'general', label: () => 'Bad', keys: ['Ctrl+X'], run: () => undefined })).toThrow();
  });
});

describe('Ctrl+S: the form being edited (no double submission)', () => {
  it('saves the focused form, else the last opened; a second Ctrl+S while saving does nothing', async () => {
    let finish: () => void = () => undefined;
    const a = { save: vi.fn(() => new Promise<void>((r) => (finish = r))), element: () => ({ contains: (x: unknown) => x === 'in-a' }) as unknown as Element };
    const b = { save: vi.fn(), element: () => ({ contains: () => false }) as unknown as Element };
    const offA = registerSaveTarget(a);
    const offB = registerSaveTarget(b);
    expect(activeSaveTarget('in-a' as unknown as Element)).toBe(a);
    expect(activeSaveTarget(null)).toBe(b);
    expect(saveActiveForm('in-a' as unknown as Element)).toEqual({ ok: true });
    expect(saveActiveForm('in-a' as unknown as Element)).toEqual({ ok: false, reason: 'busy' });
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(saveActiveForm('in-a' as unknown as Element)).toEqual({ ok: true });
    expect(a.save).toHaveBeenCalledTimes(2);
    offA();
    offB();
    expect(saveActiveForm(null)).toEqual({ ok: false, reason: 'none' });
  });

  it('keeps the form when its own checks refuse (the reason is said)', () => {
    const save = vi.fn();
    const off = registerSaveTarget({ save, canSave: () => ({ ok: false, reason: 'Fix the date first' }) });
    expect(saveActiveForm(null)).toEqual({ ok: false, reason: 'blocked', detail: 'Fix the date first' });
    expect(save).not.toHaveBeenCalled();
    off();
  });
});

describe('Shift+F10: the menu of the focused element (REQ_MENU_ACCESSIBLE)', () => {
  it('asks the providers, the last registered first, until one opens a menu', () => {
    const seen: string[] = [];
    const offA = registerContextMenuProvider(() => {
      seen.push('a');
      return true;
    });
    const offB = registerContextMenuProvider(() => {
      seen.push('b');
      return false;
    });
    expect(openContextMenuOf(null)).toBe(true);
    expect(seen).toEqual(['b', 'a']);
    offA();
    offB();
    expect(openContextMenuOf(null)).toBe(false);
  });
});
