import { OFFLINE, SECOND_MS, UI_TIMING } from '@plan/config';
import { BUILD_ID } from '../config.ts';
import { t } from '../i18n/index.ts';
import { detectPlatform } from '../lib/platform.ts';
import { getState, update } from './store.ts';
import { openDialog, showSnack } from './ui.ts';

/** Installation prompts, manual guides, app updates and cache recovery. */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const WAITING_TIMEOUT_MS = 10 * SECOND_MS;

let deferred: BeforeInstallPromptEvent | null = null;
let registration: ServiceWorkerRegistration | null = null;
let installed = false;
let installing = false;
let initialized = false;

export function initPwa(): void {
  if (initialized) return;
  initialized = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    update({ installPrompt: true });
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferred = null;
    update({ installPrompt: false, installedApp: true });
    if (getState().boot === 'ready') showSnack(t().pwa.installed);
  });
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Only when UPDATING (the first visit has no previous controller). Something half done (an
    // editor, a dialog, a change on its way) is never interrupted: the update waits for a tap.
    if (reloaded || !hadController) return;
    const s = getState();
    if (s.editor || s.dialog || Object.keys(s.busy).length) {
      update({ updateReady: true });
      return;
    }
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((reg) => {
      registration = reg;
      const offer = () => update({ updateReady: true });
      if (reg.waiting && navigator.serviceWorker.controller) offer();
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) offer();
        });
      });
    })
    .catch(() => undefined);
  window.setInterval(() => void checkSiteVersion(), UI_TIMING.versionCheckMs);
}

export type InstallMode = 'installed' | 'prompt' | 'manual';
export const INSTALL_GUIDES = ['ios-safari', 'ios-other', 'mac-safari', 'chrome-desktop', 'chrome-android', 'edge-desktop', 'edge-android', 'firefox-android', 'firefox-windows', 'other'] as const;
export type InstallGuide = (typeof INSTALL_GUIDES)[number];

export function installGuide(userAgent = navigator.userAgent, platform = detectPlatform()): InstallGuide {
  if (platform.ios) return platform.safari ? 'ios-safari' : 'ios-other';
  if (platform.inApp) return 'other';
  if (platform.macSafari) return 'mac-safari';
  if (/Edg(?:A)?\//i.test(userAgent)) return platform.android ? 'edge-android' : 'edge-desktop';
  if (platform.firefox) {
    if (platform.android) return 'firefox-android';
    return /Windows NT/i.test(userAgent) ? 'firefox-windows' : 'other';
  }
  if (/(?:Chrome|Chromium)\//i.test(userAgent)) return platform.android ? 'chrome-android' : 'chrome-desktop';
  return 'other';
}

export function installMode(): InstallMode {
  if (installed || detectPlatform().standalone) return 'installed';
  return deferred ? 'prompt' : 'manual';
}

export async function install(): Promise<void> {
  const mode = installMode();
  if (mode === 'installed' || installing) return;
  if (mode === 'prompt' && deferred) {
    const event = deferred;
    deferred = null;
    installing = true;
    update({ installPrompt: false });
    try {
      await event.prompt();
      await event.userChoice;
      return;
    } catch {
      // The browser invalidated the prompt. Offer the manual instructions.
    } finally {
      installing = false;
    }
  }
  openDialog({ kind: 'install' });
}

/** Is the published site another version? Then it updates */
export async function checkSiteVersion(): Promise<void> {
  if (!import.meta.env.PROD) return;
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return;
    const v = (await res.json()) as { build?: unknown };
    if (typeof v.build === 'string' && v.build !== BUILD_ID) await updateSite();
  } catch {
    /* offline: the kept version goes on */
  }
}

export async function updateSite(): Promise<void> {
  update({ working: t().pwa.updating, dialog: null });
  const reg = registration ?? (await navigator.serviceWorker?.getRegistration().catch(() => undefined)) ?? null;
  if (!reg) {
    location.reload();
    return;
  }
  try {
    await reg.update();
  } catch {
    /* go on */
  }
  const waiting = reg.waiting ?? (await waitForWaiting(reg, WAITING_TIMEOUT_MS));
  if (waiting) waiting.postMessage('SKIP_WAITING');
  window.setTimeout(() => location.reload(), UI_TIMING.updateReloadMs);
}

function waitForWaiting(reg: ServiceWorkerRegistration, ms: number): Promise<ServiceWorker | null> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(reg.waiting ?? null), ms);
    const check = () => {
      const w = reg.installing;
      if (!w) return;
      w.addEventListener('statechange', () => {
        if (w.state === 'installed') {
          clearTimeout(timer);
          resolve(reg.waiting ?? w);
        }
      });
    };
    check();
    reg.addEventListener('updatefound', check);
  });
}

/** Signing out: the files kept for viewing offline are erased */
export async function purgeUserCaches(): Promise<void> {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(`${OFFLINE.cachePrefix}-files`)).map((k) => caches.delete(k)));
  } catch {
    /* no Cache API */
  }
  navigator.serviceWorker?.controller?.postMessage('PURGE_USER');
}

/**
 * «Reload everything» (when something looks wrong): erases everything this site keeps on the
 * device — caches, the service worker, stored preferences, databases — and downloads the site
 * again. The session is the only thing kept (an http-only cookie the page cannot touch), so it
 * does not ask to sign in again.
 */
export async function hardReload(): Promise<void> {
  update({ working: t().reload.working, dialog: null });
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch {
    /* no Cache API */
  }
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(regs.map((r) => r.unregister()));
  } catch {
    /* no service worker */
  }
  try {
    const dbs = (await indexedDB.databases?.()) ?? [];
    await Promise.all(dbs.map((d) => (d.name ? new Promise((r) => {
      const req = indexedDB.deleteDatabase(d.name as string);
      req.onsuccess = req.onerror = req.onblocked = () => r(null);
    }) : null)));
  } catch {
    /* no IndexedDB */
  }
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    /* storage blocked */
  }
  const url = new URL(location.href);
  url.search = `?r=${Date.now().toString(36)}`;
  location.replace(url.toString());
}

/** Phones: the reload button of the bar (an installed app has no browser reload) */
export function softReload(): void {
  void registration?.update().catch(() => undefined);
  location.reload();
}
