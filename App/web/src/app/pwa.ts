import { OFFLINE, SECOND_MS, UI_TIMING } from '@plan/config';
import { BUILD_ID } from '../config.ts';
import { t } from '../i18n/index.ts';
import { detectPlatform } from '../lib/platform.ts';
import { getState, update } from './store.ts';
import { openDialog, showSnack } from './ui.ts';

/**
 * Installable app (PWA), site updates and the «reload everything» button.
 *  · Android / Chrome / Edge: the browser offers to install → «Install the app» button.
 *  · iPhone / iPad: only Safari can install (Share → Add to Home Screen). The icon is chosen
 *    automatically for the device (adaptive icon on Android, light or dark icon by the theme of
 *    the device on iOS); nothing is asked.
 *  · Update: when the published site is another version, the new one is installed and the page
 *    reloads.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const WAITING_TIMEOUT_MS = 10 * SECOND_MS;

let deferred: BeforeInstallPromptEvent | null = null;
let registration: ServiceWorkerRegistration | null = null;

export function initPwa(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    update({ installPrompt: true });
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    update({ installPrompt: false });
    showSnack(t().pwa.installed);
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

export type InstallMode = 'installed' | 'prompt' | 'ios-safari' | 'ios-other' | 'mac-safari' | 'manual' | 'unsupported';

export function installMode(): InstallMode {
  const p = detectPlatform();
  if (p.standalone) return 'installed';
  if (getState().installPrompt) return 'prompt';
  if (p.ios) return p.safari ? 'ios-safari' : 'ios-other';
  if (p.macSafari) return 'mac-safari';
  if (p.firefox) return 'manual';
  return 'manual';
}

export async function install(): Promise<void> {
  if (installMode() === 'installed') return;
  if (installMode() === 'prompt' && deferred) {
    const ev = deferred;
    deferred = null;
    update({ installPrompt: false });
    try {
      await ev.prompt();
      await ev.userChoice;
      return;
    } catch {
      // The browser invalidated the event. The manual instructions are still available.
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
