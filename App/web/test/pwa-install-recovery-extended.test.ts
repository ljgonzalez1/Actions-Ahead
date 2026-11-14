import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE } from '@plan/config';
import type { detectPlatform as DetectPlatform } from '../src/lib/platform.ts';

// Exercise the real PWA entry points while replacing only browser and application boundaries.
const runtime = vi.hoisted(() => ({
  state: { installPrompt: false },
  update: vi.fn(), dialog: vi.fn(), snack: vi.fn(),
  platform: vi.fn(),
}));
vi.mock('../src/lib/platform.ts', () => ({ detectPlatform: runtime.platform }));
vi.mock('../src/app/store.ts', () => ({ getState: () => runtime.state, update: runtime.update }));
vi.mock('../src/app/ui.ts', () => ({ openDialog: runtime.dialog, showSnack: runtime.snack }));
vi.mock('../src/i18n/index.ts', () => ({ t: () => ({ pwa: { installed: 'Installed', updating: 'Updating' }, reload: { working: 'Clearing' } }) }));

import { install, installMode, initPwa, purgeUserCaches, hardReload, updateSite, softReload } from '../src/app/pwa.ts';

const platform = (overrides: Record<string, unknown> = {}) => ({
  standalone: false, ios: false, safari: false, macSafari: false, firefox: false,
  ...overrides,
}) as ReturnType<typeof DetectPlatform>;

let listeners: Record<string, (e: Event) => void>;
const reload = vi.fn();
const replace = vi.fn();
const deleted = vi.fn(async (_key: string) => true);
let cachesKeys: string[];
let workerMessage: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  listeners = {};
  cachesKeys = [];
  runtime.state.installPrompt = false;
  runtime.platform.mockReturnValue(platform());
  runtime.update.mockReset(); runtime.dialog.mockReset(); runtime.snack.mockReset();
  runtime.platform.mockClear(); reload.mockReset(); replace.mockReset(); deleted.mockClear();
  workerMessage = vi.fn();
  vi.stubGlobal('window', {
    addEventListener: (name: string, listener: (e: Event) => void) => { listeners[name] = listener; },
    setTimeout: globalThis.setTimeout,
    setInterval: vi.fn(),
  });
  vi.stubGlobal('navigator', { onLine: true, serviceWorker: { controller: { postMessage: workerMessage } } });
  vi.stubGlobal('location', { href: 'https://example.test/plan?p=1', reload, replace });
  vi.stubGlobal('caches', { keys: async () => cachesKeys, delete: deleted });
  vi.stubGlobal('localStorage', { clear: vi.fn() });
  vi.stubGlobal('sessionStorage', { clear: vi.fn() });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('PWA installation is based on the real device, not an arbitrary browser label', () => {
  it.each([
    [{ standalone: true }, 'installed'],
    [{ ios: true, safari: true }, 'ios-safari'],
    [{ ios: true, safari: false }, 'ios-other'],
    [{ macSafari: true }, 'mac-safari'],
    [{ firefox: true }, 'manual'],
    [{}, 'manual'],
  ] as const)('classifies %j as %s', (features, expected) => {
    runtime.platform.mockReturnValue(platform(features));
    expect(installMode()).toBe(expected);
  });
  it('installed has priority over a stale install prompt', () => {
    runtime.state.installPrompt = true;
    runtime.platform.mockReturnValue(platform({ standalone: true }));
    expect(installMode()).toBe('installed');
  });
  it('native install offer takes priority over the manual instructions', () => {
    runtime.state.installPrompt = true;
    runtime.platform.mockReturnValue(platform({ ios: true, safari: true }));
    expect(installMode()).toBe('prompt');
  });
  it('does not open a dialog for an already installed application', async () => {
    runtime.platform.mockReturnValue(platform({ standalone: true }));
    await install();
    expect(runtime.dialog).not.toHaveBeenCalled();
  });
  it('shows manual instructions when the browser offers no native prompt', async () => {
    await install();
    expect(runtime.dialog).toHaveBeenCalledWith({ kind: 'install' });
  });
  it('runs a real beforeinstallprompt event and clears it after use', async () => {
    initPwa();
    const prompt = vi.fn(async () => undefined);
    const preventDefault = vi.fn();
    listeners['beforeinstallprompt']!({
      preventDefault,
      prompt,
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    } as unknown as Event);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(runtime.update).toHaveBeenCalledWith({ installPrompt: true });
    runtime.state.installPrompt = true;
    await install();
    expect(prompt).toHaveBeenCalledOnce();
    expect(runtime.update).toHaveBeenCalledWith({ installPrompt: false });
    expect(runtime.dialog).not.toHaveBeenCalled();
    listeners['appinstalled']!(new Event('appinstalled'));
    expect(runtime.snack).toHaveBeenCalledWith('Installed');
  });
  it('falls back to the installation dialog if the browser rejects a stale prompt', async () => {
    initPwa();
    listeners['beforeinstallprompt']!({
      preventDefault: () => undefined,
      prompt: () => Promise.reject(new Error('expired')),
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    } as unknown as Event);
    runtime.state.installPrompt = true;
    await install();
    expect(runtime.dialog).toHaveBeenCalledWith({ kind: 'install' });
    listeners['appinstalled']!(new Event('appinstalled'));
  });
});

describe('PWA data isolation, logout and recovery', () => {
  it('purges only this application file caches at logout', async () => {
    cachesKeys = [`${OFFLINE.cachePrefix}-files`, `${OFFLINE.cachePrefix}-files-v2`, `${OFFLINE.cachePrefix}-shell`, 'other-app-files'];
    await purgeUserCaches();
    expect(deleted.mock.calls.map(([name]) => name)).toEqual(cachesKeys.slice(0, 2));
    expect(workerMessage).toHaveBeenCalledWith('PURGE_USER');
  });
  it('still requests worker purge if Cache API access fails', async () => {
    vi.stubGlobal('caches', { keys: () => Promise.reject(Error('blocked')) });
    await purgeUserCaches();
    expect(workerMessage).toHaveBeenCalledWith('PURGE_USER');
  });
  it('immediately reloads when no service-worker registration exists', async () => {
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => undefined } });
    await updateSite();
    expect(runtime.update).toHaveBeenCalledWith({ working: 'Updating', dialog: null });
    expect(reload).toHaveBeenCalledOnce();
  });
  it('requests activation of a waiting worker before scheduling reload', async () => {
    const postMessage = vi.fn();
    const update = vi.fn(async () => undefined);
    const reg = { update, waiting: { postMessage } };
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => reg } });
    await updateSite();
    expect(update).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledWith('SKIP_WAITING');
  });
  it('hard reload removes caches, workers and browser storage, but keeps the session cookie', async () => {
    cachesKeys = ['shell-a', 'files-b'];
    const unregister = vi.fn(async () => true);
    vi.stubGlobal('navigator', { serviceWorker: { getRegistrations: async () => [{ unregister }] } });
    vi.stubGlobal('indexedDB', { databases: async () => [] });
    await hardReload();
    expect(deleted.mock.calls.map(([name]) => name)).toEqual(cachesKeys);
    expect(unregister).toHaveBeenCalledOnce();
    expect(localStorage.clear).toHaveBeenCalledOnce();
    expect(sessionStorage.clear).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledOnce();
    const destination = new URL(replace.mock.calls[0]![0] as string);
    expect(destination.pathname).toBe('/plan');
    expect(destination.searchParams.has('r')).toBe(true);
    expect(destination.searchParams.has('p')).toBe(false);
  });
  it('hard reload continues if all browser storage facilities are blocked', async () => {
    vi.stubGlobal('caches', { keys: () => Promise.reject(new Error('denied')) });
    vi.stubGlobal('navigator', { serviceWorker: { getRegistrations: () => Promise.reject(Error('denied')) } });
    vi.stubGlobal('indexedDB', { databases: () => Promise.reject(Error('denied')) });
    vi.stubGlobal('localStorage', { clear: () => { throw Error('denied'); } });
    await hardReload();
    expect(replace).toHaveBeenCalledOnce();
  });
  it('soft reload never clears cached user data', () => {
    softReload();
    expect(reload).toHaveBeenCalledOnce();
    expect(deleted).not.toHaveBeenCalled();
  });
});
