import { readDevicePref, writeDevicePref } from './devicePrefsAdapter.ts';

/**
 * AP2_ATAJOS_DEFINIR, AP2_ATAJOS_IMPLEMENTAR: one declarative registry of the keyboard commands of
 * the app (action, keys, platform, context, availability). The key map (AP2_ATAJOS_CTRL), the
 * shortcut settings and the dispatcher are all generated from it, so what the help shows is what
 * runs, with the keys the person chose on this device.
 *
 *  · Keys are written as «Mod+Shift+KeyE», «Alt+Digit1», «Shift+F10», «Escape»: `Mod` is Ctrl
 *    (⌘ on Apple devices); the last part is a physical KeyboardEvent.code. Letters also match the
 *    letter printed on the key (e.key), so Ctrl+Z is the key labelled Z on any layout; digits on the
 *    top row and on the numpad are the same command (Digit1 / Numpad1).
 *  · Repeat and IME composition never run a command; `preventDefault` is called only when a command
 *    runs (and the event is cancelable). Text fields keep their own keys unless a command says
 *    otherwise (Ctrl+S saves the form you are typing in).
 *  · Other areas add their commands with `registerCommand` (see docs/v0.8.1/contracts/diagram.md).
 */

/* ───────────── Chords ───────────── */

export interface KeyChord {
  /** Ctrl, or ⌘ on Apple devices */
  mod: boolean;
  alt: boolean;
  shift: boolean;
  /** KeyboardEvent.code (KeyE, Digit1, F10, Escape…) */
  code: string;
}

/** What the dispatcher reads of a keyboard event (a real KeyboardEvent, or a test's object) */
export interface KeyEventLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  cancelable?: boolean;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
  preventDefault?: () => void;
}

export const isApplePlatform = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'OS', 'Hyper', 'Super', 'Fn', 'CapsLock']);

/** The physical keys a shortcut can use (KeyboardEvent.code) */
const KEY_CODE =
  /^(Key[A-Z]|Digit\d|Numpad(\d|Enter|Add|Subtract|Multiply|Divide|Decimal)|F([1-9]|1\d|2[0-4])|Arrow(Up|Down|Left|Right)|Escape|Enter|Tab|Space|Backspace|Delete|Insert|Home|End|PageUp|PageDown|ContextMenu|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote|IntlBackslash)$/;

/** «Mod+Shift+KeyE» → chord; null when it is not a valid chord */
export function parseChord(text: string): KeyChord | null {
  const parts = text.split('+').map((p) => p.trim());
  const code = parts.pop();
  if (!code || !KEY_CODE.test(code)) return null;
  const c: KeyChord = { mod: false, alt: false, shift: false, code };
  for (const p of parts) {
    if (p === 'Mod') c.mod = true;
    else if (p === 'Alt') c.alt = true;
    else if (p === 'Shift') c.shift = true;
    else return null;
  }
  return c;
}

/** Chord → «Mod+Shift+KeyE» (the stored and compared form) */
export const chordText = (c: KeyChord): string => `${c.mod ? 'Mod+' : ''}${c.alt ? 'Alt+' : ''}${c.shift ? 'Shift+' : ''}${c.code}`;

export const sameChord = (a: KeyChord, b: KeyChord): boolean => chordText(a) === chordText(b);

/** The code a key would have from its printed character (layout aware), when it is a letter or a digit */
function codeOfKey(key: string): string | null {
  if (key.length !== 1) return null;
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return null;
}

/**
 * The chords an event can stand for, the most specific first: the letter printed on the key, then
 * the physical key. Null for a lone modifier, or with a modifier the app never uses (Ctrl on Apple
 * devices, the Windows key elsewhere: their combinations belong to the system).
 */
export function chordsOfEvent(e: KeyEventLike, apple = isApplePlatform()): KeyChord[] | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const extra = apple ? e.ctrlKey : e.metaKey;
  if (extra) return null;
  const mod = apple ? e.metaKey : e.ctrlKey;
  const base = { mod, alt: e.altKey, shift: e.shiftKey };
  const codes: string[] = [];
  const fromKey = codeOfKey(e.key);
  // With Alt (or ⌥) the printed character changes (¡, ™…): only the physical key counts then
  if (fromKey && !e.altKey) codes.push(fromKey);
  if (e.code && e.code !== 'Unidentified' && !codes.includes(e.code)) codes.push(e.code);
  if (!codes.length && /^[A-Z][A-Za-z0-9]+$/.test(e.key)) codes.push(e.key);
  return codes.map((code) => ({ ...base, code }));
}

/** The numpad twin of a top-row digit (Alt+Digit1 ⇄ Alt+Numpad1), so a binding works on both */
export function digitTwin(c: KeyChord): KeyChord | null {
  const d = /^Digit(\d)$/.exec(c.code) ?? /^Numpad(\d)$/.exec(c.code);
  if (!d) return null;
  return { ...c, code: c.code.startsWith('Digit') ? `Numpad${d[1]}` : `Digit${d[1]}` };
}

/** Names of the modifiers and keys shown to people (localized by the interface) */
export interface KeyNames {
  ctrl: string;
  alt: string;
  shift: string;
  escape: string;
  enter: string;
  menu: string;
  space: string;
}

/** A chord for people: «Ctrl+Shift+E», «⌘⇧E» on Apple devices, «Alt+1» */
export function formatChord(c: KeyChord, names: KeyNames, apple = isApplePlatform()): string {
  const key = keyLabel(c.code, names);
  if (apple) return `${c.mod ? '⌘' : ''}${c.alt ? '⌥' : ''}${c.shift ? '⇧' : ''}${key}`;
  return [c.mod ? names.ctrl : null, c.alt ? names.alt : null, c.shift ? names.shift : null, key].filter(Boolean).join('+');
}

function keyLabel(code: string, names: KeyNames): string {
  const m = /^(?:Key|Digit|Numpad)(.+)$/.exec(code);
  if (m?.[1] && m[1].length === 1) return m[1];
  switch (code) {
    case 'Escape':
      return names.escape;
    case 'Enter':
    case 'NumpadEnter':
      return names.enter;
    case 'ContextMenu':
      return names.menu;
    case 'Space':
      return names.space;
    case 'ArrowLeft':
      return '←';
    case 'ArrowRight':
      return '→';
    case 'ArrowUp':
      return '↑';
    case 'ArrowDown':
      return '↓';
    case 'Minus':
      return '−';
    case 'Equal':
      return '=';
    default:
      return code;
  }
}

/* ───────────── Combinations the browser or the system keep ───────────── */

export type ReservedKind = 'system' | 'browser' | 'typing' | 'fixed';

/** Taken by the browser or the system before the page sees them (cannot be used) */
const SYSTEM: readonly string[] = [
  'Mod+KeyW',
  'Mod+KeyT',
  'Mod+KeyN',
  'Mod+Shift+KeyN',
  'Mod+Shift+KeyT',
  'Mod+Shift+KeyW',
  'Mod+Tab',
  'Mod+Shift+Tab',
  'Alt+Tab',
  'Alt+F4',
  'Mod+KeyQ',
  'Mod+Space',
  'Mod+KeyH',
  'Mod+KeyM',
  'F11',
  'F12',
  'Mod+Shift+Delete',
];
/** Useful browser features the page could take but should not (find, print, reload, address bar…) */
const BROWSER: readonly string[] = [
  'Mod+KeyA',
  'Mod+KeyC',
  'Mod+KeyV',
  'Mod+KeyX',
  'Mod+KeyF',
  'Mod+KeyG',
  'Mod+KeyP',
  'Mod+KeyR',
  'Mod+Shift+KeyR',
  'F5',
  'Mod+KeyL',
  'Mod+KeyD',
  'Mod+KeyU',
  'Mod+KeyJ',
  'Mod+KeyK',
  'Mod+KeyO',
  'Mod+Equal',
  'Mod+Minus',
  'Mod+Digit0',
  'Mod+Shift+KeyI',
  'Mod+Shift+KeyJ',
  'Mod+Shift+KeyC',
  'Mod+Shift+KeyB',
  'Alt+ArrowLeft',
  'Alt+ArrowRight',
  'Mod+BracketLeft',
  'Mod+BracketRight',
  'F1',
  'F3',
  'F6',
  'F7',
  'Alt+KeyD',
  'Alt+Home',
  ...Array.from({ length: 9 }, (_, i) => `Mod+Digit${i + 1}`),
];
const SYSTEM_SET = new Set(SYSTEM);
const BROWSER_SET = new Set(BROWSER);
/** Keys of the app's own fixed meaning (closing, activating, moving the focus) */
const FIXED = new Set(['Escape', 'Enter', 'Tab', 'Shift+Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete']);

/** Why a chord cannot be given to a command, or null when it can */
export function reservedKind(c: KeyChord): ReservedKind | null {
  const t = chordText(c);
  if (SYSTEM_SET.has(t)) return 'system';
  if (BROWSER_SET.has(t)) return 'browser';
  if (FIXED.has(t)) return 'fixed';
  // Without Ctrl/⌘ or Alt, a character key types: a shortcut there would get in the way of writing
  const typesCharacter = /^(Key[A-Z]|Digit\d|Numpad\d|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote|IntlBackslash|Space)$/.test(c.code);
  if (!c.mod && !c.alt && typesCharacter) return 'typing';
  return null;
}

/* ───────────── Commands ───────────── */

export type CommandGroup = 'views' | 'plan' | 'edit' | 'diagram' | 'general';

/** Where a key is pressed: what a command needs to know to decide whether it applies */
export interface CommandContext {
  /** Phone presentation (also tablets in compact layout) */
  compact: boolean;
  /** The focus is in a text field (input, textarea, contenteditable, select) */
  inText: boolean;
  /** A dialog or an editor is open over the app */
  modal: boolean;
  /** A shared link (read only) */
  readOnly: boolean;
  target: EventTarget | null;
}

export interface Availability {
  ok: boolean;
  /** Why it cannot be used now (shown in the key map and said when the key is pressed) */
  reason?: string;
}

export interface Command {
  /** Stable id («view.board», «form.save»): bindings are stored by it */
  id: string;
  group: CommandGroup;
  label: () => string;
  /** Where it works, for the help («In an open note or form») */
  where?: () => string;
  /** The same action without keyboard («Settings button of the side bar») */
  alternative?: () => string;
  /** Default keys (the first one is the one shown) */
  keys: readonly string[];
  /** false: its keys are fixed (Escape, Enter) */
  rebindable?: boolean;
  /** Runs while typing in a text field (default false) */
  allowInText?: boolean;
  /** Runs while a dialog or an editor is open (default false) */
  allowInModal?: boolean;
  /** Only in the desktop presentation */
  desktopOnly?: boolean;
  /** Listed in the help, but the focused element does it itself (Enter on a button) */
  element?: boolean;
  /** Higher runs first when two commands share keys in different contexts */
  priority?: number;
  available?: (ctx: CommandContext) => Availability;
  /** Returns false when, after all, it did nothing (the browser keeps the key) */
  run: (ctx: CommandContext) => void | boolean | Promise<unknown>;
}

const commands = new Map<string, Command>();
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version++;
  for (const l of listeners) l();
};

/** Adds a command (or replaces the one with the same id); returns how to remove it */
export function registerCommand(cmd: Command): () => void {
  for (const k of cmd.keys) if (!parseChord(k)) throw new Error(`Invalid key «${k}» of command ${cmd.id}`);
  commands.set(cmd.id, cmd);
  notify();
  return () => {
    if (commands.get(cmd.id) === cmd) {
      commands.delete(cmd.id);
      notify();
    }
  };
}

export const listCommands = (): Command[] => [...commands.values()];
export const commandById = (id: string): Command | undefined => commands.get(id);
export const subscribeCommands = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const commandsVersion = (): number => version;

/* ───────────── Bindings of this device ───────────── */

const BINDINGS_KEY = 'shortcuts';
type Overrides = Record<string, string[]>;

function parseOverrides(raw: unknown): Overrides | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Overrides = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-z][a-zA-Z0-9.-]{0,63}$/.test(id) || !Array.isArray(v)) continue;
    const keys = v.filter((k): k is string => typeof k === 'string' && parseChord(k) !== null).slice(0, 4);
    out[id] = keys;
  }
  return out;
}

let overrides: Overrides | null = null;
const loadOverrides = (): Overrides => (overrides ??= readDevicePref(BINDINGS_KEY, parseOverrides, {}));

/** Forgets the bindings read (tests, another backend) */
export function reloadBindings(): void {
  overrides = null;
  notify();
}

/** The keys of a command now: the ones chosen on this device, or its defaults */
export function bindingsOf(id: string): KeyChord[] {
  const cmd = commands.get(id);
  if (!cmd) return [];
  const chosen = cmd.rebindable === false ? undefined : loadOverrides()[id];
  return (chosen ?? cmd.keys).map(parseChord).filter((c): c is KeyChord => !!c);
}

export const isCustomBinding = (id: string): boolean => loadOverrides()[id] !== undefined;

export type BindingProblem = { kind: 'reserved'; reserved: ReservedKind } | { kind: 'conflict'; with: string } | { kind: 'fixed' } | { kind: 'unknown' };

/** What is wrong with giving `chord` to command `id` (empty: it can be used) */
export function bindingProblems(id: string, chord: KeyChord): BindingProblem[] {
  const cmd = commands.get(id);
  if (!cmd) return [{ kind: 'unknown' }];
  if (cmd.rebindable === false) return [{ kind: 'fixed' }];
  const out: BindingProblem[] = [];
  const reserved = reservedKind(chord);
  // A default of the app is never refused (Ctrl+S, Ctrl+Shift+E… are what the spec asks for)
  const isDefault = cmd.keys.some((k) => {
    const d = parseChord(k);
    return !!d && sameChord(d, chord);
  });
  if (reserved && !isDefault) out.push({ kind: 'reserved', reserved });
  const twin = digitTwin(chord);
  for (const other of commands.values()) {
    if (other.id === id || other.element) continue;
    if (bindingsOf(other.id).some((b) => sameChord(b, chord) || (twin !== null && sameChord(b, twin)))) out.push({ kind: 'conflict', with: other.id });
  }
  return out;
}

/** Every pair of commands sharing a key now (after a change of defaults by another area, for example) */
export function bindingConflicts(): Array<{ a: string; b: string; chord: string }> {
  const seen = new Map<string, string>();
  const out: Array<{ a: string; b: string; chord: string }> = [];
  for (const c of commands.values()) {
    if (c.element) continue;
    for (const b of bindingsOf(c.id)) {
      const t = chordText(b);
      const first = seen.get(t);
      if (first && first !== c.id) out.push({ a: first, b: c.id, chord: t });
      else seen.set(t, c.id);
    }
  }
  return out;
}

/**
 * Gives command `id` the chord (its digit twin too: top row and numpad). Refused, with the
 * problems, when the chord is reserved or used by another command. `null` goes back to the default.
 */
export function setBinding(id: string, chord: KeyChord | null): { ok: true } | { ok: false; problems: BindingProblem[] } {
  const all = { ...loadOverrides() };
  if (chord === null) {
    delete all[id];
  } else {
    const problems = bindingProblems(id, chord);
    if (problems.length) return { ok: false, problems };
    const twin = digitTwin(chord);
    all[id] = [chordText(chord), ...(twin ? [chordText(twin)] : [])];
  }
  overrides = all;
  writeDevicePref(BINDINGS_KEY, all);
  notify();
  return { ok: true };
}

export function resetAllBindings(): void {
  overrides = {};
  writeDevicePref(BINDINGS_KEY, {});
  notify();
}

/* ───────────── Dispatching a key ───────────── */

export type DispatchResult = { status: 'none' } | { status: 'ignored'; why: 'repeat' | 'composition' | 'handled' } | { status: 'unavailable'; id: string; reason?: string } | { status: 'ran'; id: string };

/** The command that ran on the first keydown of the key still held (its repeats do not run it again) */
let held: { id: string; code: string } | null = null;

/** Forgets the held key (keyup, blur) */
export function releaseKey(code?: string): void {
  if (!code || held?.code === code) held = null;
}

/** The commands a chord runs, the most specific first */
function matching(chords: KeyChord[]): Command[] {
  const out: Command[] = [];
  for (const c of chords)
    for (const cmd of commands.values()) {
      if (cmd.element || out.includes(cmd)) continue;
      if (bindingsOf(cmd.id).some((b) => sameChord(b, c))) out.push(cmd);
    }
  return out.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

/** Whether a command applies in a context (without asking for its availability) */
function applies(cmd: Command, ctx: CommandContext): boolean {
  if (cmd.desktopOnly && ctx.compact) return false;
  if (ctx.inText && !cmd.allowInText) return false;
  if (ctx.modal && !cmd.allowInModal) return false;
  return true;
}

/** Availability of a command in a context, for the help */
export function availabilityOf(cmd: Command, ctx: CommandContext): Availability {
  if (!applies(cmd, ctx)) return { ok: false };
  try {
    return cmd.available?.(ctx) ?? { ok: true };
  } catch {
    return { ok: false };
  }
}

/**
 * Runs the command of a key, if any applies and is available: one action per gesture. Returns what
 * happened; `preventDefault` is called only when a command ran.
 */
export function dispatchKey(e: KeyEventLike, ctx: CommandContext, apple = isApplePlatform()): DispatchResult {
  if (e.defaultPrevented) return { status: 'ignored', why: 'handled' };
  if (e.isComposing || e.keyCode === 229) return { status: 'ignored', why: 'composition' };
  const chords = chordsOfEvent(e, apple);
  if (!chords) return { status: 'none' };
  const found = matching(chords);
  if (!found.length) return { status: 'none' };
  if (e.repeat) {
    // The same gesture: the browser must not take it now (a held Ctrl+S would open «Save page»)
    if (held && found.some((c) => c.id === held?.id) && e.code === held.code) {
      if (e.cancelable !== false) e.preventDefault?.();
    }
    return { status: 'ignored', why: 'repeat' };
  }
  let unavailable: DispatchResult | null = null;
  for (const cmd of found) {
    if (!applies(cmd, ctx)) continue;
    const a = availabilityOf(cmd, ctx);
    if (!a.ok) {
      unavailable ??= { status: 'unavailable', id: cmd.id, reason: a.reason };
      continue;
    }
    let r: ReturnType<Command['run']>;
    try {
      r = cmd.run(ctx);
    } catch (err) {
      console.warn('[plan] shortcut failed', cmd.id, err);
      return { status: 'unavailable', id: cmd.id };
    }
    if (r === false) continue;
    if (r instanceof Promise) r.catch((err: unknown) => console.warn('[plan] shortcut failed', cmd.id, err));
    if (e.cancelable !== false) e.preventDefault?.();
    held = { id: cmd.id, code: e.code };
    return { status: 'ran', id: cmd.id };
  }
  return unavailable ?? { status: 'none' };
}

/** Whether an element is a place where people type (its own keys come first) */
export function isTextTarget(t: EventTarget | null): boolean {
  if (!t || typeof (t as Element).closest !== 'function') return false;
  const el = t as HTMLElement;
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag !== 'input') return false;
  const type = (el as HTMLInputElement).type?.toLowerCase() ?? 'text';
  return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(type);
}

/* ───────────── Ctrl+S: the form being edited ───────────── */

export interface SaveTarget {
  /** Saves with the form's own validation (it keeps the form when that fails) */
  save: () => void | Promise<unknown>;
  /** Whether it can save now (nothing changed, problems to fix first, already saving…) */
  canSave?: () => Availability;
  /** The form: the one holding the focus wins over the others */
  element?: () => Element | null;
}

const saveTargets: SaveTarget[] = [];
const saving = new WeakSet<SaveTarget>();

/** A form that Ctrl+S saves while it is open; returns how to remove it */
export function registerSaveTarget(t: SaveTarget): () => void {
  saveTargets.push(t);
  return () => {
    const i = saveTargets.indexOf(t);
    if (i >= 0) saveTargets.splice(i, 1);
  };
}

/** The form Ctrl+S saves: the one with the focus, else the last one opened */
export function activeSaveTarget(focused: Element | null = typeof document === 'undefined' ? null : document.activeElement): SaveTarget | null {
  for (let i = saveTargets.length - 1; i >= 0; i--) {
    const t = saveTargets[i];
    const el = t?.element?.();
    if (t && el && focused && el.contains(focused)) return t;
  }
  return saveTargets[saveTargets.length - 1] ?? null;
}

/**
 * Saves the active form once: a second Ctrl+S while the first save is still running does nothing
 * (no double submission). Returns why it could not save, or null when it saved (or started to).
 */
export function saveActiveForm(focused?: Element | null): { ok: true } | { ok: false; reason: 'none' | 'busy' | 'blocked'; detail?: string } {
  const t = activeSaveTarget(focused);
  if (!t) return { ok: false, reason: 'none' };
  if (saving.has(t)) return { ok: false, reason: 'busy' };
  const can = t.canSave?.() ?? { ok: true };
  if (!can.ok) return { ok: false, reason: 'blocked', detail: can.reason };
  const r = t.save();
  if (r instanceof Promise) {
    saving.add(t);
    void r.catch(() => undefined).finally(() => saving.delete(t));
  }
  return { ok: true };
}

/* ───────────── Shift+F10 / the Menu key: the menu of the focused element ───────────── */

/** Opens the context menu of the element given, if it knows it (the diagram registers one) */
export type ContextMenuProvider = (target: Element | null) => boolean;
const menuProviders: ContextMenuProvider[] = [];

export function registerContextMenuProvider(p: ContextMenuProvider): () => void {
  menuProviders.push(p);
  return () => {
    const i = menuProviders.indexOf(p);
    if (i >= 0) menuProviders.splice(i, 1);
  };
}

/** Asks the providers, the last registered first; true when one opened a menu */
export function openContextMenuOf(target: Element | null): boolean {
  for (let i = menuProviders.length - 1; i >= 0; i--) if (menuProviders[i]?.(target)) return true;
  return false;
}
