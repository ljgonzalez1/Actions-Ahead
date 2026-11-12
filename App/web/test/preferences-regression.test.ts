import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPACT_QUERY, OFFLINE, THEME_COLORS } from '@plan/config';
import {
  DEFAULT_PREFS, TEXT_SIZE_EVENT, applyTextSize, applyTheme, interfaceKind,
  isDark, loadDevice, loadPrefs, mergePrefs, saveDevice, savePrefsLocally,
  sizesOf, textRemPx, watchSystemTheme, watchTextSize,
} from '../src/app/prefs.ts';

const saved = new Map<string, string>();
const handlers = new Map<string, Set<() => void>>();
const media = (name: string, matching: boolean) => ({
  matches: matching,
  addEventListener: (_: string, cb: () => void) => { const set = handlers.get(name) ?? new Set(); set.add(cb); handlers.set(name, set); },
  removeEventListener: (_: string, cb: () => void) => handlers.get(name)?.delete(cb),
});
let compact = false;
let dark = false;
const css = new Map<string, string>();
const attributes = new Map<string, string>();
const style = {
  getPropertyValue: (key: string) => css.get(key) ?? '',
  setProperty: (key: string, value: string) => css.set(key, value),
};
const docEvents = new Map<string, () => void>();
const metas = [{ content: '' }, { content: '' }];
const icons = [{ href: '' }];
const classes = new Set<string>();

beforeEach(() => {
  saved.clear(); handlers.clear(); css.clear(); attributes.clear(); docEvents.clear(); classes.clear();
  compact = false; dark = false; metas.forEach((m) => { m.content = ''; }); icons[0]!.href = '';
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); },
  });
  vi.stubGlobal('window', {
    matchMedia: (query: string) => media(query, query === COMPACT_QUERY ? compact : dark),
    dispatchEvent: vi.fn(),
  });
  vi.stubGlobal('CSS', { supports: () => false });
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    documentElement: {
      style, dataset: {} as Record<string, string>,
      getAttribute: (k: string) => attributes.get(k) ?? null,
      setAttribute: (k: string, v: string) => { attributes.set(k, v); },
      classList: { add: (c: string) => { classes.add(c); }, remove: (c: string) => { classes.delete(c); } },
    },
    querySelectorAll: (selector: string) => selector.includes('theme-color') ? metas : icons,
    addEventListener: (name: string, cb: () => void) => docEvents.set(name, cb),
    removeEventListener: (name: string) => docEvents.delete(name),
  });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
  vi.stubGlobal('getComputedStyle', () => ({ fontSize: '20px', getPropertyValue: (k: string) => css.get(k) ?? '' }));
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('persistent device state and validated user preferences', () => {
  it('persists account-scoped device state independently of the global device', () => {
    expect(loadDevice()).toMatchObject({ tab: null, view: 'diagram', sidebarOpen: true, kanban: false });
    saveDevice({ tab: 'account-tab', view: 'board', sidebarOpen: false, kanban: true }, 'user-a');
    expect(loadDevice('user-a')).toMatchObject({ tab: 'account-tab', view: 'board', sidebarOpen: false, kanban: true });
    expect(loadDevice('user-b').tab).toBeNull();
    expect(loadDevice().view).toBe('diagram');
    saved.set(`${OFFLINE.settingsKey}:device:user-b`, '{"view":"invalid","kanban":"true","sidebarOpen":"no"}');
    expect(loadDevice('user-b')).toMatchObject({ view: 'diagram', kanban: false, sidebarOpen: true });
  });

  it('ignores malformed storage, preserving default state and read/write safety', () => {
    saved.set(OFFLINE.settingsKey, 'not json');
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    saved.set(OFFLINE.settingsKey, '[1,2]');
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    savePrefsLocally(mergePrefs(DEFAULT_PREFS, { theme: 'dark', calendarMode: 'week' }));
    expect(loadPrefs()).toMatchObject({ theme: 'dark', calendarMode: 'week' });
    vi.stubGlobal('localStorage', { getItem: () => { throw Error('blocked'); }, setItem: () => { throw Error('blocked'); } });
    expect(loadDevice()).toMatchObject({ view: 'diagram' });
    expect(() => savePrefsLocally(DEFAULT_PREFS)).not.toThrow();
  });

  it('validates incoming preferences field by field instead of trusting a server or disk', () => {
    const changed = mergePrefs(DEFAULT_PREFS, { celebrate: false, localReminders: false, calendarHide: [], phoneView: 'board', setup: null });
    expect(changed).toMatchObject({ celebrate: false, localReminders: false, phoneView: 'board', setup: null });
    const corrupt = mergePrefs(changed, { theme: 'invalid', phoneView: 'invalid', calendarMode: 'invalid', tab: 'bad' } as never);
    expect(corrupt).toMatchObject({ theme: 'system', phoneView: 'board', calendarMode: 'month' });
    expect(mergePrefs(changed, null)).toEqual(changed);
    expect(mergePrefs(changed, { tab: 'a'.repeat(64) }).tab).toBe('a'.repeat(64));
    expect(mergePrefs(changed, { tab: null }).tab).toBeNull();
  });
});

describe('device formatting and theme', () => {
  it('keeps mobile and desktop sizes separate when the viewport changes', () => {
    expect(interfaceKind()).toBe('desktop');
    compact = true;
    expect(interfaceKind()).toBe('phone');
    expect(sizesOf(DEFAULT_PREFS, 'phone')).toMatchObject({ text: DEFAULT_PREFS.textPhone, ui: DEFAULT_PREFS.uiPhone });
    expect(sizesOf(DEFAULT_PREFS, 'desktop')).toMatchObject({ text: DEFAULT_PREFS.textDesktop, ui: DEFAULT_PREFS.uiDesktop });
    applyTextSize(DEFAULT_PREFS);
    expect((document.documentElement.dataset as Record<string, string>).ui).toBe('phone');
    expect(css.has('--text-root')).toBe(true);
    expect(css.has('--tx')).toBe(true);
    const initialRoot = css.get('--text-root');
    applyTextSize(DEFAULT_PREFS);
    expect(css.get('--text-root')).toBe(initialRoot);
    expect(textRemPx()).toBeCloseTo(20 * Number(css.get('--tx')), 5);
  });

  it('watches width changes and unregisters the listener', () => {
    const cleanup = watchTextSize(() => DEFAULT_PREFS);
    expect(handlers.get(COMPACT_QUERY)?.size).toBe(1);
    const call = [...(handlers.get(COMPACT_QUERY) ?? [])][0]!;
    compact = true;
    call();
    expect(document.documentElement.dataset.ui).toBe('phone');
    cleanup();
    expect(handlers.get(COMPACT_QUERY)?.size).toBe(0);
    expect(TEXT_SIZE_EVENT).toBe('ap:text-size');
  });

  it('respects explicit themes and system changes without applying the wrong colour', () => {
    dark = true;
    expect(isDark('system')).toBe(true);
    expect(isDark('light')).toBe(false);
    expect(isDark('dark')).toBe(true);
    applyTheme('dark');
    expect(attributes.get('data-theme')).toBe('dark');
    expect(metas.every((m) => m.content === THEME_COLORS.dark)).toBe(true);
    expect(icons[0]?.href).toContain('/dark/');
    applyTheme('light');
    expect(attributes.get('data-theme')).toBe('light');
    expect(icons[0]?.href).toContain('/light/');
    const cleanup = watchSystemTheme(() => 'system');
    expect(handlers.get('(prefers-color-scheme: dark)')?.size).toBe(1);
    dark = false;
    docEvents.get('visibilitychange')?.();
    expect(attributes.get('data-theme')).toBe('light');
    cleanup();
    expect(docEvents.has('visibilitychange')).toBe(false);
  });
});
