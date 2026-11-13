export const DEFAULT_HOTKEYS = {
  importYaml: 'Ctrl+Shift+E',
  diagram: 'Alt+1',
  board: 'Alt+2',
  calendar: 'Alt+3',
  kanban: 'Alt+4',
  settings: 'Ctrl+Shift+S',
  save: 'Ctrl+S',
  contextMenu: 'Shift+F10',
} as const;

export type Hotkey = keyof typeof DEFAULT_HOTKEYS;
export type Hotkeys = Record<Hotkey, string>;
const STORAGE = 'ap:hotkeys-v8:';
const VALID = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-2]))$/;

export function validateHotkeys(bindings: Hotkeys): boolean {
  return Object.values(bindings).every((value) => VALID.test(value) && (value.includes('+') || /^F\d+$/.test(value))) &&
    new Set(Object.values(bindings)).size === Object.keys(DEFAULT_HOTKEYS).length;
}

export function readHotkeys(uid: string): Hotkeys {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE + uid) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_HOTKEYS };
    const values = Object.fromEntries(Object.keys(DEFAULT_HOTKEYS).map((key) => {
      const value = (raw as Record<string, unknown>)[key];
      return [key, typeof value === 'string' ? value : DEFAULT_HOTKEYS[key as Hotkey]];
    })) as Hotkeys;
    return validateHotkeys(values) ? values : { ...DEFAULT_HOTKEYS };
  } catch {
    return { ...DEFAULT_HOTKEYS };
  }
}

export function saveHotkeys(uid: string, keys: Hotkeys): boolean {
  if (!validateHotkeys(keys)) return false;
  try {
    localStorage.setItem(STORAGE + uid, JSON.stringify(keys));
    return true;
  } catch {
    return false;
  }
}

type KeyStroke = Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

export function hotkeyOf(event: KeyStroke, metaAsControl = false): string {
  const code = /^(?:Key([A-Z])|(?:Digit|Numpad)([0-9])|(F\d+))$/.exec(event.code);
  const key = code?.[1] ?? code?.[2] ?? code?.[3] ?? event.key.toUpperCase();
  return [event.ctrlKey || metaAsControl && event.metaKey ? 'Ctrl' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key].filter(Boolean).join('+');
}

/** Command is a platform alias for saving only. Other Meta shortcuts remain with the OS. */
export function hotkeyAction(event: KeyStroke, keys: Hotkeys): Hotkey | undefined {
  const value = hotkeyOf(event, event.metaKey);
  if (event.metaKey) return !event.ctrlKey && value === keys.save ? 'save' : undefined;
  return (Object.keys(keys) as Hotkey[]).find((key) => keys[key] === value);
}

export function activateSaveShortcut(event: Pick<KeyboardEvent, 'cancelable' | 'preventDefault'>, button: Pick<HTMLButtonElement, 'click'> | null): boolean {
  if (!button) return false;
  if (event.cancelable) event.preventDefault();
  button.click();
  return true;
}
