import { SHARES, SYNC } from '@plan/config';
import type { ShareViewResponse } from '@plan/core';
import { localizeShareDates } from '@plan/core/file';
import { applyTheme, applyTextSize, watchSystemTheme, watchTextSize } from './prefs.ts';
import { api, ApiError } from './api.ts';
import { applySnapshot } from './plan.ts';
import { loadConfig, startClock } from './session.ts';
import { getState, update } from './store.ts';

/**
 * The view of a shared link (APP_LECTURA): no session, read only. v0.8.1 (AP2_COMPARTIR_RUTA): the link
 * is «{site}/shr/{token}», on the same host as the site, and works when opened directly or reloaded
 * (the gateway and the site server answer /shr/… with the page). What it shows comes from the
 * public read API (/api/share/{token}), already reduced to the tabs of the link; it
 * follows the owner's changes the way the app does (asking for news every SYNC interval, when the
 * page comes back and at once when the link expires). A revoked or expired link (410) or an
 * unknown one (404) empties the screen: nothing of the plan stays on it (APP_REVOCAR).
 */

/** The base path of the site («/» or «/plan/»), always with a final slash */
const basePath = (): string => (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');

/** The part of the path after the base of the site, or null when the path is outside it */
function relativeOf(path: string, base: string): string | null {
  if (path.startsWith(base)) return path.slice(base.length);
  return path === base.replace(/\/$/, '') ? '' : null;
}

/**
 * The address is a shared view: «{base}shr/…» (the prefix is reserved for them). A path under /shr/
 * with a malformed token is still a shared view: it shows «not available» (as an unknown token), never
 * the sign-in of the app.
 */
export function isShareRoute(path: string, base: string = basePath()): boolean {
  const rel = relativeOf(path, base);
  const prefix = SHARES.routePrefix.replace(/^\//, '');
  return rel !== null && (rel === prefix || rel.startsWith(`${prefix}/`));
}

/** The token of a shared view («{base}shr/{token}», a final slash allowed), or null when it is missing or malformed */
export function shareTokenOf(path: string, base: string = basePath()): string | null {
  if (!isShareRoute(path, base)) return null;
  const rel = relativeOf(path, base) ?? '';
  const parts = rel.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const token = parts[1] ?? '';
  return SHARES.tokenPattern.test(token) ? token : null;
}

/**
 * The link to give for a token: the one the server built from PUBLIC_APP_URL («{PUBLIC_APP_URL}/shr»),
 * or, without it, the address this site is opened on («{origin}{base}shr/{token}»)
 */
export function shareLink(token: string, cfg: { baseUrl: string | null } | undefined = getState().config?.share, origin?: string, base: string = basePath()): string {
  if (cfg?.baseUrl) return `${cfg.baseUrl.replace(/\/+$/, '')}/${token}`;
  return `${origin ?? location.origin}${base}${SHARES.routePrefix.replace(/^\//, '')}/${token}`;
}

let timer: number | null = null;
let expiry: number | null = null;
let checking: Promise<void> | null = null;

function applyView(token: string, r: ShareViewResponse): void {
  // Moments worked out by the server travel as instants: they become local times of this device (APP_RELOJ)
  applySnapshot({ ...r, document: localizeShareDates(r.document) });
  const s = getState();
  // The tab open: the first one of the link (the main tab when it is the whole plan)
  const keep = s.prefs.tab && r.tabs.some((t) => t.uid === s.prefs.tab) ? s.prefs.tab : null;
  const tab = r.share.all ? keep : (keep ?? r.tabs[0]?.uid ?? null);
  update({ share: { token, status: 'ready', label: r.share.label, expiresAt: r.share.expiresAt, all: r.share.all, hiddenLine: r.share.hiddenLine }, prefs: { ...s.prefs, tab }, conn: 'live' });
  scheduleExpiry(r.share.expiresAt);
}

/** Nothing of the plan stays on the screen */
function gone(token: string): void {
  stop();
  update({ share: { token, status: 'gone', label: null, expiresAt: null, all: false, hiddenLine: null }, data: null, meta: null, nodes: {}, lines: {}, tabs: [], lineTabs: {}, head: null, selected: null, sheetOpen: false });
}

function scheduleExpiry(at: string | null): void {
  if (expiry !== null) clearTimeout(expiry);
  expiry = null;
  if (!at) return;
  const ms = Date.parse(at) - Date.now();
  // Checked with the server at the moment it expires (and the screen empties if it did)
  if (ms <= 0) void check();
  else if (ms < 2 ** 31 - 1) expiry = window.setTimeout(() => void check(), ms + 500);
}

function stop(): void {
  if (timer !== null) clearTimeout(timer);
  if (expiry !== null) clearTimeout(expiry);
  timer = expiry = null;
}

function schedule(): void {
  if (timer !== null) clearTimeout(timer);
  const every = getState().config?.syncIntervalMs ?? SYNC.intervalMs;
  timer = window.setTimeout(() => void check(), every);
}

/** Asks whether the plan changed (the head of the owner's log); downloads it again when it did */
export function check(): Promise<void> {
  checking ??= (async () => {
    const s = getState();
    const token = s.share?.token;
    if (!token || s.share?.status === 'gone') return;
    try {
      const head = await api.shareHead(token);
      if (!s.head || head.seq !== s.head.seq || head.hash !== s.head.hash) applyView(token, await api.shareView(token));
      else scheduleExpiry(head.expiresAt);
      update({ conn: 'live' });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
        gone(token);
        return;
      }
      update({ conn: 'offline' });
    } finally {
      if (getState().share?.status !== 'gone') schedule();
    }
  })().finally(() => {
    checking = null;
  });
  return checking;
}

/** Opens a shared view; a malformed token (null) shows «not available» without asking the server */
export async function bootShare(token: string | null): Promise<void> {
  applyTheme(getState().prefs.theme);
  watchSystemTheme(() => getState().prefs.theme);
  applyTextSize(getState().prefs);
  watchTextSize(() => getState().prefs);
  startClock();
  if (token === null) {
    update({ share: { token: '', status: 'gone', label: null, expiresAt: null, all: false, hiddenLine: null }, session: null, boot: 'ready' });
    return;
  }
  update({ share: { token, status: 'loading', label: null, expiresAt: null, all: false, hiddenLine: null }, session: null });
  await loadConfig();
  try {
    applyView(token, await api.shareView(token));
    schedule();
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 410)) gone(token);
    else {
      update({ conn: 'offline' });
      schedule();
    }
  } finally {
    update({ boot: 'ready' });
  }
  const soon = () => {
    if (document.visibilityState === 'visible') void check();
  };
  document.addEventListener('visibilitychange', soon);
  window.addEventListener('focus', soon);
  window.addEventListener('online', soon);
}

/** A shared link is being viewed: nothing can be changed */
export const readOnly = (): boolean => getState().share !== null;
