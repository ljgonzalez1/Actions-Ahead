import {
  CALENDAR_GROUPS,
  COMPACT_QUERY,
  HOUR_CYCLES,
  isCalendarGroup,
  OFFLINE,
  SETTINGS_FOLDERS,
  SETTINGS_OPEN_BY_DEFAULT,
  SETUP_STEPS,
  TEXT_BASE,
  TEXT_SIZE_STEPS,
  TEXT_SIZES,
  THEME_COLORS,
  UI_SIZES,
  type HourCyclePref,
  type InterfaceKind,
  type SettingsFolder,
  type SetupStep,
  type TextSize,
  type UiSize,
} from '@plan/config';
import type { UserPrefs } from '@plan/core';
import { readDiagramPreferences } from './diagramPreferences.ts';
import type { DeviceState, Prefs, Theme, View } from './types.ts';

/**
 * Preferences. The account keeps them (they reach every device of the person); this browser
 * keeps a copy so the first paint already has the right theme (theme-init.js reads it).
 * What belongs to one screen only (side bar open, current view) stays on this device.
 */

const DEVICE_KEY = `${OFFLINE.settingsKey}:device`;
const VIEWS: readonly View[] = ['diagram', 'board', 'calendar'];
const THEMES: readonly Theme[] = ['system', 'light', 'dark'];

const defaultFolders = (): Partial<Record<SettingsFolder, boolean>> => Object.fromEntries(SETTINGS_FOLDERS.map((f) => [f, !SETTINGS_OPEN_BY_DEFAULT.includes(f)]));

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  celebrate: true,
  calendarMode: 'month',
  calendarHide: [],
  localReminders: true,
  folders: defaultFolders(),
  phoneView: 'diagram',
  tab: null,
  textPhone: TEXT_SIZES.phone.default,
  textDesktop: TEXT_SIZES.desktop.default,
  uiPhone: UI_SIZES.phone.default,
  uiDesktop: UI_SIZES.desktop.default,
  hourCycle: 'auto',
  setup: null,
};

const isTextSize = (v: unknown): v is TextSize => typeof v === 'string' && (TEXT_SIZE_STEPS as readonly string[]).includes(v);

function read<T>(key: string): Partial<T> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Partial<T>) : {};
  } catch {
    return {};
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode or full storage: kept in memory only */
  }
}

/** Preferences from any source (the account, this device), checked field by field */
export function mergePrefs(base: Prefs, raw: Partial<Prefs> | UserPrefs | null | undefined): Prefs {
  const out: Prefs = { ...base, folders: { ...base.folders } };
  if (!raw) return out;
  if (raw.theme && THEMES.includes(raw.theme)) out.theme = raw.theme;
  if (typeof raw.celebrate === 'boolean') out.celebrate = raw.celebrate;
  if (raw.calendarMode === 'month' || raw.calendarMode === 'week' || raw.calendarMode === 'list') out.calendarMode = raw.calendarMode;
  if (Array.isArray(raw.calendarHide)) {
    const hide = new Set(raw.calendarHide.filter(isCalendarGroup));
    out.calendarHide = CALENDAR_GROUPS.filter((g) => hide.has(g));
  }
  if (typeof raw.localReminders === 'boolean') out.localReminders = raw.localReminders;
  if (raw.phoneView && VIEWS.includes(raw.phoneView)) out.phoneView = raw.phoneView;
  if (raw.tab === null || (typeof raw.tab === 'string' && /^[A-Za-z0-9]{64}$/.test(raw.tab))) out.tab = raw.tab;
  if (raw.folders && typeof raw.folders === 'object') for (const f of SETTINGS_FOLDERS) if (typeof raw.folders[f] === 'boolean') out.folders[f] = raw.folders[f];
  if (isTextSize(raw.textPhone)) out.textPhone = raw.textPhone;
  if (isTextSize(raw.textDesktop)) out.textDesktop = raw.textDesktop;
  if (isTextSize(raw.uiPhone)) out.uiPhone = raw.uiPhone;
  if (isTextSize(raw.uiDesktop)) out.uiDesktop = raw.uiDesktop;
  if (typeof raw.hourCycle === 'string' && (HOUR_CYCLES as readonly string[]).includes(raw.hourCycle)) out.hourCycle = raw.hourCycle as HourCyclePref;
  if (raw.setup === null || raw.setup === undefined) {
    if ('setup' in raw) out.setup = null;
  } else if ((SETUP_STEPS as readonly string[]).includes(raw.setup)) out.setup = raw.setup as SetupStep;
  return out;
}

export const loadPrefs = (): Prefs => mergePrefs(DEFAULT_PREFS, read<Prefs>(OFFLINE.settingsKey));
export const savePrefsLocally = (p: Prefs): void => write(OFFLINE.settingsKey, p);

export function loadDevice(account?: string, plan?: string): DeviceState {
  const key = account ? `${DEVICE_KEY}:${account}` : DEVICE_KEY;
  const common = read<DeviceState>(key);
  const raw = plan ? { ...common, ...read<DeviceState>(`${key}:${plan}`) } : common;
  return {
    tab: typeof raw.tab === 'string' ? raw.tab : null,
    kanban: raw.kanban === true,
    advancedEditor: raw.advancedEditor === true,
    ...(raw.diagram ? { diagram: readDiagramPreferences(raw.diagram) } : {}),
    sidebarOpen: typeof raw.sidebarOpen === 'boolean' ? raw.sidebarOpen : true,
    view: raw.view && VIEWS.includes(raw.view) ? raw.view : 'diagram',
  };
}

export function saveDevice(device: DeviceState, account?: string, plan?: string): void {
  const key = account ? `${DEVICE_KEY}:${account}` : DEVICE_KEY;
  write(key, plan ? { advancedEditor: device.advancedEditor, sidebarOpen: device.sidebarOpen } : device);
  if (plan) write(`${key}:${plan}`, device);
}

/* ───────────── Text size and interface size ───────────── */

/** Sent on window when the root sizes change (the diagram measures in rem) */
export const TEXT_SIZE_EVENT = 'ap:text-size';

let iosBase: number | null | undefined;
/** The Dynamic Type size of iOS (px), measured once; null elsewhere (the browser's size is the base) */
function iosBodyPx(): number | null {
  if (iosBase !== undefined) return iosBase;
  iosBase = null;
  try {
    if (CSS.supports('font', '-apple-system-body')) {
      const probe = document.createElement('span');
      probe.style.cssText = 'font:-apple-system-body;position:absolute;visibility:hidden';
      document.documentElement.appendChild(probe);
      const px = Number.parseFloat(getComputedStyle(probe).fontSize);
      probe.remove();
      if (px > 0) iosBase = px;
    }
  } catch {
    iosBase = null;
  }
  return iosBase;
}

/** Phones (compact layout) or computers and tablets */
export const interfaceKind = (): InterfaceKind => (window.matchMedia(COMPACT_QUERY).matches ? 'phone' : 'desktop');

export type SizePrefs = Pick<Prefs, 'textPhone' | 'textDesktop' | 'uiPhone' | 'uiDesktop'>;

/**
 * The root of the page for a kind of screen: the rem is the interface size (UI_SIZES), and every
 * font size is multiplied by --tx = text size / interface size, so each can change alone. On iOS the
 * base is the Dynamic Type size in proportion to its default; elsewhere the browser's own size.
 */
export function sizeRoot(kind: InterfaceKind, text: TextSize, ui: UiSize, iosPx: number | null): { root: string; tx: number } {
  const t = TEXT_SIZES[kind].percent[text];
  const u = UI_SIZES[kind].percent[ui];
  const root = iosPx ? `${Math.round(((iosPx * TEXT_BASE.browserPx) / TEXT_BASE.iosBodyPx) * u) / 100}px` : `${u}%`;
  return { root, tx: Math.round((t / u) * 10000) / 10000 };
}

/** The sizes chosen for a kind of screen */
export function sizesOf(prefs: SizePrefs, kind: InterfaceKind): { text: TextSize; ui: UiSize } {
  return kind === 'phone' ? { text: prefs.textPhone, ui: prefs.uiPhone } : { text: prefs.textDesktop, ui: prefs.uiDesktop };
}

/** Applies the sizes of this kind of screen (theme-init.js does the same before the first paint) */
export function applyTextSize(prefs: SizePrefs): void {
  const kind = interfaceKind();
  const { text, ui } = sizesOf(prefs, kind);
  const { root, tx } = sizeRoot(kind, text, ui, iosBodyPx());
  const html = document.documentElement;
  if (html.style.getPropertyValue('--text-root') === root && html.style.getPropertyValue('--tx') === String(tx) && html.dataset['ui'] === kind) return;
  html.style.setProperty('--text-root', root);
  html.style.setProperty('--tx', String(tx));
  html.dataset['ui'] = kind;
  window.dispatchEvent(new Event(TEXT_SIZE_EVENT));
}

/** Pixels of the text rem (the rem of the page times --tx): the diagram is measured from it */
export function textRemPx(): number {
  const html = document.documentElement;
  const style = getComputedStyle(html);
  const rem = Number.parseFloat(style.fontSize) || TEXT_BASE.browserPx;
  const tx = Number.parseFloat(style.getPropertyValue('--tx')) || 1;
  return rem * tx;
}

/** Follows the kind of screen (a window made narrow becomes a phone, with its own sizes) */
export function watchTextSize(current: () => SizePrefs): () => void {
  const mq = window.matchMedia(COMPACT_QUERY);
  const on = () => applyTextSize(current());
  mq.addEventListener('change', on);
  return () => mq.removeEventListener('change', on);
}

/* ───────────── Theme ───────────── */

const darkQuery = (): MediaQueryList => window.matchMedia('(prefers-color-scheme: dark)');

export function isDark(theme: Theme): boolean {
  return theme === 'dark' || (theme === 'system' && darkQuery().matches);
}

/** Applies the theme to the page (theme-init.js does the same before the first paint) */
export function applyTheme(theme: Theme): void {
  const dark = isDark(theme);
  const root = document.documentElement;
  if (root.getAttribute('data-theme') !== (dark ? 'dark' : 'light')) {
    // The colors change at once (no transition of every element while the theme flips)
    root.classList.add('theme-switching');
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  }
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = dark ? THEME_COLORS.dark : THEME_COLORS.light;
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="apple-touch-icon"]')) link.href = `/icons/${dark ? 'dark' : 'light'}/apple-touch-icon.png`;
}

/** Follows the device while the theme is «automatic»: a change of the system theme repaints the site */
export function watchSystemTheme(current: () => Theme): () => void {
  const mq = darkQuery();
  const onChange = () => {
    if (current() === 'system') applyTheme('system');
  };
  mq.addEventListener('change', onChange);
  // Some browsers only report the change when the page comes back to the front
  const onVisible = () => {
    if (document.visibilityState === 'visible') onChange();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    mq.removeEventListener('change', onChange);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
