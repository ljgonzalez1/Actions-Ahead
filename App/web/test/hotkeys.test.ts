import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The global keyboard listener uses the focused note's enabled save button. */
const effects = vi.hoisted(() => ({ cleanup: [] as Array<() => void> }));

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => undefined],
    useEffect: (run: () => (() => void) | void) => {
      const cleanup = run();
      if (cleanup) effects.cleanup.push(cleanup);
    },
  };
});

vi.mock('../src/app/store.ts', () => ({
  getState: () => ({ selected: null, multiSelection: [], dialog: null, editor: null, section: null }),
  store: { subscribe: () => () => undefined },
  useStore: (select: (state: { session: { uid: string } }) => unknown) => select({ session: { uid: 'note-owner' } }),
  update: () => undefined,
}));
vi.mock('../src/app/ui.ts', () => ({
  clearSelection: () => undefined,
  closeSection: () => undefined,
  openDialog: () => undefined,
  setKanban: () => undefined,
  setView: () => undefined,
}));
vi.mock('../src/i18n/index.ts', () => ({ useI18n: () => ({ m: {} }) }));

type KeyHandler = (event: KeyboardEvent) => void;
const listeners = new Map<string, Set<(event: KeyboardEvent) => void>>();
class NoteField {
  constructor(private readonly save: { click: () => void; disabled: boolean } | null) {}
  closest(selector: string): NoteField | null { return selector === '[data-hotkey-editor]' ? this : null; }
  querySelector(selector: string): { click: () => void; disabled: boolean } | null {
    return selector === '[data-hotkey-save]:not(:disabled)' && !this.save?.disabled ? this.save : null;
  }
}

function keyboard(key: string, code: string, overrides: Record<string, unknown> = {}, target: NoteField | null = null): KeyboardEvent {
  const event = new Event('keydown', { cancelable: true });
  Object.defineProperties(event, Object.fromEntries(Object.entries({
    key, code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
    repeat: false, isComposing: false, target, ...overrides,
  }).map(([prop, value]) => [prop, { configurable: true, value }])));
  return event as KeyboardEvent;
}

function press(event: KeyboardEvent): void {
  for (const listener of listeners.get('keydown') ?? []) listener(event);
}

beforeEach(async () => {
  vi.stubGlobal('Element', NoteField);
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('document', {
    querySelector: () => null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  vi.stubGlobal('window', {
    addEventListener: (type: string, handler: KeyHandler) => {
      const handlers = listeners.get(type) ?? new Set<KeyHandler>();
      handlers.add(handler);
      listeners.set(type, handlers);
    },
    removeEventListener: (type: string, handler: KeyHandler) => listeners.get(type)?.delete(handler),
    setTimeout, clearTimeout,
  });
  const { Hotkeys } = await import('../src/views/shell/Hotkeys.tsx');
  Hotkeys({ compact: false });
});

afterEach(() => {
  for (const cleanup of effects.cleanup.splice(0)) cleanup();
  listeners.clear();
  vi.unstubAllGlobals();
});

describe('note save shortcuts', () => {
  it('saves a dirty note exactly once on Command-S and prevents the browser Save Page dialog', () => {
    const click = vi.fn();
    const event = keyboard('s', 'KeyS', { metaKey: true }, new NoteField({ click, disabled: false }));
    press(event);
    const repeated = keyboard('s', 'KeyS', { metaKey: true, repeat: true }, new NoteField({ click, disabled: false }));
    press(repeated);
    expect(click).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(repeated.defaultPrevented).toBe(true);
  });

  it('keeps Ctrl-S working', () => {
    const click = vi.fn();
    const note = new NoteField({ click, disabled: false });
    const ctrl = keyboard('s', 'KeyS', { ctrlKey: true }, note);
    press(ctrl);
    expect(click).toHaveBeenCalledTimes(1);
    expect(ctrl.defaultPrevented).toBe(true);
  });

  it('does not hijack other Command shortcuts or save a note without an enabled save button', () => {
    const click = vi.fn();
    const disabled = new NoteField({ click, disabled: true });
    const noNoteSave = keyboard('s', 'KeyS', { metaKey: true }, disabled);
    press(noNoteSave);
    const otherCommand = keyboard('p', 'KeyP', { metaKey: true }, new NoteField({ click, disabled: false }));
    press(otherCommand);
    expect(click).not.toHaveBeenCalled();
    expect(noNoteSave.defaultPrevented).toBe(false);
    expect(otherCommand.defaultPrevented).toBe(false);
  });
});
