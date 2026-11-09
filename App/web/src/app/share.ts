import { SHARES, SYNC } from '@plan/config';
import type { ShareViewResponse } from '@plan/core';
import { localizeShareDates } from '@plan/core/file';
import { applyTheme, applyTextSize, watchSystemTheme, watchTextSize } from './prefs.ts';
import { api, ApiError } from './api.ts';
import { applySnapshot } from './plan.ts';
import { loadConfig, startClock } from './session.ts';
import { getState, update } from './store.ts';

/**
 * The view of a shared link (APP_LECTURA): no session, read only. The link carries the token as
 * its last part. What it shows comes from the server, already reduced to the tabs of the link; it
 * follows the owner's changes the way the app does (asking for news every SYNC interval, when the
 * page comes back and at once when the link expires). A revoked or expired link (410) or an
 * unknown one (404) empties the screen: nothing of the plan stays on it (APP_REVOCAR).
 */

/** The token of the address («…/{token}»), or null when this is not a shared link */
export function shareTokenOf(path: string): string | null {
  const last = path.split('/').filter(Boolean).pop() ?? '';
  return SHARES.tokenPattern.test(last) ? last : null;
}

/** The link to give for a token: SHARE_BASE_URL, or https://{subdomain}.{this host}{this path}{token} */
export function shareLink(token: string): string {
  const cfg = getState().config?.share;
  if (cfg?.baseUrl) return `${cfg.baseUrl}/${token}`;
  const sub = cfg?.subdomain ?? SHARES.defaultSubdomain;
  const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  const host = location.host.startsWith(`${sub}.`) ? location.host : `${sub}.${location.host}`;
  return `${location.protocol}//${host}${base}${token}`;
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

export async function bootShare(token: string): Promise<void> {
  applyTheme(getState().prefs.theme);
  watchSystemTheme(() => getState().prefs.theme);
  applyTextSize(getState().prefs);
  watchTextSize(() => getState().prefs);
  startClock();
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
