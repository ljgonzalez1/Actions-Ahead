import { OFFLINE, OFFLINE_SYNC, UI_TIMING } from '@plan/config';
import { BUILD_ID } from '../config.ts';
import { t } from '../i18n/index.ts';
import { detectPlatform } from '../lib/platform.ts';
import { changesInFlight } from './ops.ts';
import { flushSnapshot } from './offline/snapshot.ts';
import { vault } from './offline/vault.ts';
import { installViewportVars } from './viewport.ts';
import { getState, update } from './store.ts';
import { openDialog, showSnack } from './ui.ts';

/**
 * Installable app (PWA), site updates and the «reload everything» button.
 * Android / Chrome / Edge: the browser offers to install → «Install the app» button.
 * IPhone / iPad: only Safari can install (Share → Add to Home Screen). The icon is chosen
 * Automatically for the device (adaptive icon on Android, light or dark icon by the theme of
 * The device on iOS); nothing is asked.
 * Update: when the published site is another version, the new one is installed and the page
 * Reloads.
 * The update cycle of the site is apart from the changes of the plan: a new version never
 * Reloads the page while a change, the offline queue or an editor is in progress, nor while the
 * Server cannot be reached (the installed version keeps working offline with its own files, and
 * The service worker keeps the files of the previous version, so a page of the old version can
 * Still load what it needs).
 */

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

/**
 * unavailable: no install event (yet) · ready: an event is kept for the next tap · prompting: the
 * browser's own window is open · accepted / dismissed: the person's answer · installed: this device
 * runs the installed app (or just installed it) · error: the window could not be opened
 */
export type InstallState = 'unavailable' | 'ready' | 'prompting' | 'accepted' | 'dismissed' | 'installed' | 'error';
export type InstallOutcome = 'accepted' | 'dismissed' | 'error';

/**
 * REQ_PWA_PROMPT: the install controller. `capture` keeps the browser's `beforeinstallprompt` from
 * the start (preventDefault: the app offers it with its own button); `install` must be called
 * synchronously inside the tap or click that asks for it: it calls `prompt()` at once, before any
 * wait that could lose the user activation; each event is used once (a new one is kept for the next
 * tap); the answer, a refusal or an error each end in their own state, and the installed app hides
 * the offer (`appinstalled`, display-mode: standalone, navigator.standalone).
 */
export function createInstallController(opts: { standalone: () => boolean; onChange?: (s: InstallState) => void }) {
  let deferred: BeforeInstallPromptEvent | null = null;
  let state: InstallState = opts.standalone() ? 'installed' : 'unavailable';
  const set = (s: InstallState) => {
    state = s;
    opts.onChange?.(s);
  };
  return {
    get state(): InstallState {
      return opts.standalone() ? 'installed' : state;
    },
    /** A usable install event is waiting for the next tap */
    get canPrompt(): boolean {
      return !!deferred && !opts.standalone();
    },
    capture(e: Event): void {
      e.preventDefault();
      if (opts.standalone()) return;
      deferred = e as BeforeInstallPromptEvent;
      set('ready');
    },
    markInstalled(): void {
      deferred = null;
      set('installed');
    },
    /** Inside the gesture: { started: false } tells why the guide is shown instead */
    install(): { started: true; result: Promise<InstallOutcome> } | { started: false; reason: 'installed' | 'unavailable' | 'error' } {
      if (opts.standalone() || state === 'installed') return { started: false, reason: 'installed' };
      const ev = deferred;
      if (!ev) return { started: false, reason: 'unavailable' };
      // Used once: a second tap never calls prompt() on the same event
      deferred = null;
      let shown: Promise<void>;
      try {
        shown = ev.prompt();
      } catch {
        set('error');
        return { started: false, reason: 'error' };
      }
      set('prompting');
      const result = Promise.resolve(shown)
        .then(() => ev.userChoice)
        .then(
          (c): InstallOutcome => {
            const outcome = c?.outcome === 'accepted' ? 'accepted' : 'dismissed';
            if (state === 'prompting') set(outcome);
            return outcome;
          },
          (): InstallOutcome => {
            set('error');
            return 'error';
          },
        );
      return { started: true, result };
    },
  };
}

export type InstallController = ReturnType<typeof createInstallController>;

/** The app runs installed (home screen, dock, app window) */
export function runsStandalone(): boolean {
  try {
    const nav = navigator as Navigator & { standalone?: boolean };
    const mm = typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null;
    return !!mm && (mm('(display-mode: standalone)').matches || mm('(display-mode: window-controls-overlay)').matches || mm('(display-mode: fullscreen)').matches) ? true : nav.standalone === true;
  } catch {
    return false;
  }
}

export const installer: InstallController = createInstallController({ standalone: runsStandalone, onChange: (s) => update({ installPrompt: s === 'ready' }) });

/** REQ_TIMEOUT_INCREASE: 10 s × 1.3 = 13 s */
const WAITING_TIMEOUT_MS = UI_TIMING.serviceWorkerInstallTimeoutMs;

let registration: ServiceWorkerRegistration | null = null;

export function initPwa(): void {
  // REQ_UI_SCREENS: the visible space (keyboard, orientation, installed) as CSS variables
  installViewportVars();
  window.addEventListener('beforeinstallprompt', (e) => installer.capture(e));
  window.addEventListener('appinstalled', () => {
    installer.markInstalled();
    showSnack(t().pwa.installed);
  });
  // Opened as the installed app later (or the window switched to it): the offer goes away
  try {
    window.matchMedia('(display-mode: standalone)').addEventListener('change', (e) => {
      if (e.matches) installer.markInstalled();
    });
  } catch {
    /* no matchMedia */
  }
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Only when UPDATING (the first visit has no previous controller). Something half done (an
    // editor, a dialog, a change on its way) is never interrupted: the update waits for a tap.
    if (reloaded || !hadController) return;
    if (!safeToReload()) {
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

/** Nothing would be interrupted by a reload: no editor, dialog, change in flight or queue being sent */
function safeToReload(): boolean {
  const s = getState();
  return !s.editor && !s.dialog && !Object.keys(s.busy).length && !s.working && changesInFlight() === 0 && s.offline.queue !== 'syncing';
}

export type InstallMode = 'installed' | 'prompt' | 'ios-safari' | 'ios-other' | 'mac-safari' | 'manual' | 'unsupported';

export function installMode(): InstallMode {
  const p = detectPlatform();
  if (p.standalone || installer.state === 'installed') return 'installed';
  if (installer.canPrompt) return 'prompt';
  if (p.ios) return p.safari ? 'ios-safari' : 'ios-other';
  if (p.macSafari) return 'mac-safari';
  if (p.firefox) return 'unsupported';
  return 'manual';
}

/**
 * «Install the app»: call it directly from the click or tap (never after an await). With an install
 * event the browser's own window opens in that same gesture; otherwise the illustrated guide of
 * this browser opens (REQ_PWA_GUIDE_BROWSERS, REQ_PWA_GUIDE_APPLE).
 */
export function install(): void {
  const r = installer.install();
  if (!r.started) {
    openDialog({ kind: 'install', reason: r.reason });
    return;
  }
  void r.result.then((outcome) => {
    const m = t().areas.flows.install;
    if (outcome === 'accepted') showSnack(m.accepted);
    // A refusal is respected: nothing opens on top of it
    else if (outcome === 'dismissed') showSnack(m.dismissed);
    else openDialog({ kind: 'install', reason: 'error' });
  });
}

/** Is the published site another version? Then it updates */
export async function checkSiteVersion(): Promise<void> {
  if (!import.meta.env.PROD) return;
  // Offline the kept version goes on (it never asks the network for nothing)
  if (navigator.onLine === false || getState().conn === 'offline') return;
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return;
    const v = (await res.json()) as { build?: unknown };
    if (typeof v.build !== 'string' || v.build === BUILD_ID) return;
    // Something is in progress: the new version is offered instead (a tap installs it)
    if (!safeToReload()) {
      update({ updateReady: true });
      return;
    }
    // The copy of the plan is written before the page goes away
    await flushSnapshot().catch(() => undefined);
    await updateSite();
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

/** Signing out (or another account): the thumbnails kept for viewing offline are erased */
export async function purgeUserCaches(): Promise<void> {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(`${OFFLINE.cachePrefix}-thumbs`)).map((k) => caches.delete(k)));
  } catch {
    /* no Cache API */
  }
  navigator.serviceWorker?.controller?.postMessage('PURGE_USER');
}

let persistenceAsked = false;

/**
 * Asks the browser to keep what this site stores (the installed site, the copy of the plan with its
 * pending changes, the thumbnails) instead of erasing it when the device runs short of space. Asked
 * once a session, for a signed-in person; the browser decides (Chromium grants it to installed and
 * often used sites, Firefox asks the person, Safari grants it to apps on the home screen). True when
 * the storage is persistent, false when the browser said no, null when it cannot tell.
 */
export async function keepStoragePersistent(): Promise<boolean | null> {
  if (persistenceAsked) return null;
  persistenceAsked = true;
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (!storage || typeof storage.persist !== 'function') return null;
  try {
    if (typeof storage.persisted === 'function' && (await storage.persisted())) return true;
    return await storage.persist();
  } catch {
    return null;
  }
}

/** Tests: the next call asks again */
export function resetStoragePersistenceForTests(): void {
  persistenceAsked = false;
}

/**
 * The device is full and the copy of the plan could not be written: the thumbnails kept for
 * viewing offline and the code cached when first used are erased (they come back from the server
 * when needed), then the copy is written again. The plan, its pending changes and the installed
 * site stay.
 */
export async function freeOfflineSpace(): Promise<void> {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(`${OFFLINE.cachePrefix}-thumbs`) || k.startsWith(`${OFFLINE.cachePrefix}-runtime`)).map((k) => caches.delete(k)));
  } catch {
    /* no Cache API */
  }
  navigator.serviceWorker?.controller?.postMessage('TRIM');
  await flushSnapshot().catch(() => undefined);
  if (getState().offline.storage !== 'quota') showSnack(t().areas.offline.spaceFreed);
  else showSnack(t().areas.offline.storageFull, undefined, 'error');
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
  // The offline database keeps the changes not sent yet and the identity of this device; only
  // its copies of the plan are erased (they download again). Every other database goes.
  try {
    await (await vault()).deleteSnapshots(null);
  } catch {
    /* no IndexedDB */
  }
  try {
    const dbs = (await indexedDB.databases?.()) ?? [];
    await Promise.all(
      dbs
        .filter((d) => d.name !== OFFLINE_SYNC.dbName)
        .map((d) =>
          d.name
            ? new Promise((r) => {
                const req = indexedDB.deleteDatabase(d.name as string);
                req.onsuccess = req.onerror = req.onblocked = () => r(null);
              })
            : null,
        ),
    );
  } catch {
    /* no IndexedDB */
  }
  try {
    const keep = ['ap:installation', 'ap:devices', 'ap:logout-pending'].map((k) => [k, localStorage.getItem(k)] as const);
    localStorage.clear();
    sessionStorage.clear();
    for (const [k, v] of keep) if (v !== null) localStorage.setItem(k, v);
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
