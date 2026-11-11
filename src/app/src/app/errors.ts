import { ERRORS } from '@plan/config';
import { t } from '../i18n/index.ts';
import { getState, update } from './store.ts';
import { showSnack } from './ui.ts';

/**
 * Errors that nobody caught (a view that failed, a promise without a handler, a piece of code
 * that could not be downloaded). They are written to the console and the person sees one short
 * message; the same error is not repeated, and a burst of errors never floods the screen.
 */

let lastAt = 0;
let lastText = '';
let reloadedForChunks = false;

function text(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  try {
    return typeof e === 'string' ? e : JSON.stringify(e);
  } catch {
    return String(e);
  }
}

/** Code of a newer version that the page cannot download any more: the page reloads once */
function isChunkError(e: unknown): boolean {
  const s = text(e);
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i.test(s);
}

export function reloadForNewVersion(): boolean {
  if (reloadedForChunks) return false;
  try {
    const at = Number(sessionStorage.getItem(ERRORS.chunkReloadKey) ?? 0);
    // Only once in a while: a site that really lacks a file must not reload forever
    if (Date.now() - at < ERRORS.chunkReloadEveryMs) return false;
    sessionStorage.setItem(ERRORS.chunkReloadKey, String(Date.now()));
  } catch {
    /* storage blocked: reload anyway, once per page */
  }
  reloadedForChunks = true;
  location.reload();
  return true;
}

export function reportError(e: unknown, where = ''): void {
  const s = text(e);
  console.error(`[plan] ${where ? `${where.split('\n')[0]}: ` : ''}${s}`, e, where.includes('\n') ? where : '');
  if (isChunkError(e) && reloadForNewVersion()) return;
  const now = Date.now();
  if (s === lastText && now - lastAt < ERRORS.repeatQuietMs) return;
  if (now - lastAt < ERRORS.minGapMs) return;
  lastAt = now;
  lastText = s;
  try {
    showSnack(t().crash.snack, undefined, 'error');
  } catch {
    /* the language is not loaded yet: the console has it */
  }
}

/** Installed once at start: errors and rejections nobody handled */
export function installErrorHandlers(): void {
  window.addEventListener('error', (ev) => {
    // Errors of resources (an image that failed) have no «error» object: they are not ours to report
    if (ev.error) reportError(ev.error, 'window');
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r: unknown = ev.reason;
    // Requests that failed already showed their own message
    if (r && typeof r === 'object' && 'code' in r && 'status' in r) return;
    reportError(r, 'promise');
  });
  // Vite: a piece of code of an older version is gone (the site was updated meanwhile)
  window.addEventListener('vite:preloadError', (ev) => {
    ev.preventDefault();
    if (!reloadForNewVersion()) reportError((ev as Event & { payload?: unknown }).payload ?? new Error('preload'), 'preload');
  });
}

/**
 * The start never waits forever: when the site has not finished starting after a while (a server
 * that does not answer, a stalled connection), the splash leaves and the screen offers to try again.
 */
export function startBootWatchdog(): void {
  window.setTimeout(() => {
    if (getState().boot === 'ready') return;
    console.warn('[plan] The start took too long: showing the screen to try again');
    update({ boot: 'ready', session: null, conn: 'offline' });
    window.__splash?.done();
  }, ERRORS.bootWatchdogMs);
}
