import { APP_VERSION, ERRORS } from '@plan/config';
import { BUILD_ID } from '../config.ts';
import { t } from '../i18n/index.ts';
import { copyText } from '../lib/files.ts';
import { apiInit, apiUrl, ensureApi } from './endpoint.ts';
import { openDialog, showSnack } from './ui.ts';

/**
 * Errors that nobody caught: a part of the screen that failed (the error boundaries), a promise
 * without a handler, a piece of code that could not be downloaded, a start that failed. Each layer
 * is the fallback of the one before:
 *  1. the console, always and first, with everything known (it depends on nothing else);
 *  2. a report to the API (POST /api/client-errors): the log of the server and, when the whole
 *     site failed, an e-mail to the administrator; a few per page, the same one not again for a while;
 *  3. the message of the app: a short notice in the person's language whose «Details» opens the
 *     technical text, for whoever fixes it (the error, where, the version, the stack, the reference);
 *  4. when the app cannot show it (the language or the interface are not there), the raw message
 *     in a plain notice of the page;
 *  5. and when not even that works, or the site cannot go on, a static error page that needs
 *     nothing else (showFatalPage).
 */

/** Where an error was caught (the error boundaries use app, area and window) */
export type ErrorScope = 'app' | 'area' | 'window' | 'global' | 'promise' | 'preload' | 'start' | 'fatal';

export interface ErrorRecord {
  name: string;
  message: string;
  stack: string;
  scope: ErrorScope;
  where: string;
  componentStack: string;
  at: string;
  /** The reference of the report in the log of the server (once it answered) */
  ref: string | null;
}

interface ReportOptions {
  scope?: ErrorScope;
  /** The components that rendered it (React), when known */
  componentStack?: string;
}

let lastAt = 0;
let lastText = '';
let reloadedForChunks = false;
let fatalShown = false;
let reportsSent = 0;
const reportedAt = new Map<string, number>();

/** The parts of anything that was thrown */
export function describeError(e: unknown): { name: string; message: string; stack: string } {
  if (e instanceof Error) return { name: e.name || 'Error', message: e.message || '(no message)', stack: e.stack ?? '' };
  let message: string;
  try {
    message = typeof e === 'string' ? e : (JSON.stringify(e) ?? String(e));
  } catch {
    message = String(e);
  }
  return { name: typeof e === 'string' ? 'Error' : typeof e, message, stack: '' };
}

const oneLine = (e: unknown): string => {
  const d = describeError(e);
  return `${d.name}: ${d.message}`;
};

/** Code of a newer version that the page cannot download any more: the page reloads once */
function isChunkError(e: unknown): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i.test(oneLine(e));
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

function recordOf(e: unknown, where: string, scope: ErrorScope, componentStack: string): ErrorRecord {
  const d = describeError(e);
  return { ...d, scope, where, componentStack, at: new Date().toISOString(), ref: null };
}

/** The text for whoever fixes it (English, like the log of the server): everything known, nothing secret */
export function developerText(r: ErrorRecord): string {
  const frames = r.stack
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith(`${r.name}: `))
    .slice(0, ERRORS.stackLines);
  const components = r.componentStack
    .split('\n')
    .filter((l) => l.trim())
    .slice(0, ERRORS.componentLines);
  let page = '';
  let agent = '';
  try {
    page = location.pathname;
    agent = navigator.userAgent;
  } catch {
    /* no page (tests) */
  }
  return [
    `${r.name}: ${r.message}`,
    `Where: ${r.scope}${r.where && r.where !== r.scope ? ` (${r.where})` : ''}`,
    `Action Plan ${APP_VERSION}, build ${BUILD_ID}`,
    `Page: ${page || '/'}`,
    `When: ${r.at}`,
    r.ref ? `Reference: ${r.ref} (the log of the server has it too)` : '',
    frames.length ? `Stack:\n${frames.join('\n')}` : '',
    components.length ? `Components:\n${components.join('\n')}` : '',
    agent ? `Browser: ${agent}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Layer 2: the report to the API (never throws, never waits for anything) */
async function sendReport(r: ErrorRecord): Promise<void> {
  const key = `${r.scope}|${r.name}|${r.message}`;
  const now = Date.now();
  const seen = reportedAt.get(key);
  if (reportsSent >= ERRORS.reportsPerPage || (seen !== undefined && now - seen < ERRORS.reportRepeatMs)) return;
  reportsSent++;
  reportedAt.set(key, now);
  try {
    let page = '';
    try {
      page = location.pathname;
    } catch {
      /* no page */
    }
    const body = JSON.stringify({ name: r.name, message: r.message, stack: r.stack, scope: r.scope, where: r.where, page, build: BUILD_ID, version: APP_VERSION });
    // The report carries the session: only to an address of the API that passed its checks (REQ_API_CHAIN)
    await ensureApi();
    const res = await fetch(apiUrl('/api/client-errors'), apiInit({ method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }));
    if (res.ok) r.ref = ((await res.json()) as { ref?: string }).ref ?? null;
  } catch {
    /* offline, or the API is the problem: the console has it */
  }
}

/** The app is on the screen (its root rendered something, and no error page replaced it) */
function appOnScreen(): boolean {
  try {
    return !fatalShown && (document.getElementById('root')?.childElementCount ?? 0) > 0;
  } catch {
    return false;
  }
}

/** The technical text of an error in the dialog of errors (with «Copy») */
export function openErrorDetails(r: ErrorRecord): void {
  const m = t();
  openDialog({ kind: 'error', title: m.crash.title, hint: m.crash.hint, error: { code: 'unknown', params: {}, message: `${r.name}: ${r.message}`, detail: developerText(r) } });
}

/** Layer 3: the notice of the app, with «Details» */
function niceNotice(r: ErrorRecord): boolean {
  if (!appOnScreen()) return false;
  try {
    const m = t();
    showSnack(m.crash.snack, { label: m.common.details, run: () => openErrorDetails(r) }, 'error');
    return true;
  } catch {
    return false;
  }
}

/** Layer 4: the raw message in a plain notice of the page (inline styles: the CSS may be missing) */
function rawNotice(r: ErrorRecord): boolean {
  try {
    document.querySelector('.raw-error-notice')?.remove();
    const box = document.createElement('div');
    box.className = 'raw-error-notice';
    box.setAttribute('role', 'alert');
    box.style.cssText =
      'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border-radius:12px;background:#8c1d18;color:#fff;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);max-height:40vh;overflow:auto';
    const text = document.createElement('pre');
    text.style.cssText = 'margin:0;flex:1;white-space:pre-wrap;word-break:break-word;font:inherit';
    text.textContent = `${r.name}: ${r.message}`;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close');
    close.style.cssText = 'border:0;background:transparent;color:inherit;font-size:20px;line-height:1;cursor:pointer;padding:0 4px';
    close.addEventListener('click', () => box.remove());
    box.append(text, close);
    document.body.appendChild(box);
    window.setTimeout(() => box.remove(), ERRORS.rawNoticeMs);
    return true;
  } catch {
    return false;
  }
}

/** The texts of the error page, even without the language */
function fatalTexts(): { title: string; body: string; reload: string; reset: string; details: string; copy: string; copied: string } {
  try {
    const m = t();
    return { title: m.crash.fatalTitle, body: m.crash.fatalBody, reload: m.crash.fatalReload, reset: m.crash.fatalReset, details: m.crash.fatalDetails, copy: m.common.copy, copied: m.common.copied };
  } catch {
    return {
      title: 'Action Plan could not go on',
      body: 'Your plan is safe on the server. Reload the page to continue; if this page comes back, reload everything (the app is downloaded again; changes not sent yet stay on this device).',
      reload: 'Reload',
      reset: 'Reload everything',
      details: 'Technical details',
      copy: 'Copy',
      copied: 'Copied',
    };
  }
}

/** «Reload everything» of the error page: the copies of the site and its service worker go (the offline data stays) */
async function resetAndReload(): Promise<void> {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch {
    /* no Cache API */
  }
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(regs.map((reg) => reg.unregister()));
  } catch {
    /* no service worker */
  }
  location.reload();
}

/**
 * Layer 5: a static error page in place of the whole site (plain DOM and inline styles; it follows
 * the theme of the device). Its technical details can be read and copied.
 */
export function showFatalPage(e: unknown, details?: string): void {
  try {
    console.error('[plan] The site cannot go on:', e);
  } catch {
    /* no console */
  }
  try {
    window.__splash?.done();
  } catch {
    /* no splash */
  }
  fatalShown = true;
  let technical = '';
  try {
    technical = details ?? developerText(recordOf(e, 'fatal', 'fatal', ''));
  } catch {
    technical = String(e);
  }
  try {
    const x = fatalTexts();
    const dark = document.documentElement.dataset['theme'] === 'dark' || (document.documentElement.dataset['theme'] !== 'light' && window.matchMedia?.('(prefers-color-scheme: dark)').matches === true);
    const fg = dark ? '#e6e6ee' : '#1c1c22';
    const bg = dark ? '#121218' : '#f4f4f9';
    const card = dark ? '#1d1d26' : '#ffffff';
    const muted = dark ? '#b4b4c4' : '#55586a';
    const page = document.createElement('main');
    page.className = 'fatal-error-page';
    page.setAttribute('role', 'alert');
    page.style.cssText = `position:fixed;inset:0;z-index:2147483646;overflow:auto;display:grid;place-items:center;padding:24px;background:${bg};color:${fg};font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif`;
    const box = document.createElement('div');
    box.style.cssText = `max-width:560px;width:100%;background:${card};border-radius:18px;padding:28px 24px;box-shadow:0 8px 32px rgba(0,0,0,${dark ? '.5' : '.12'})`;
    const h = document.createElement('h1');
    h.style.cssText = 'margin:0 0 10px;font-size:1.35rem;line-height:1.3';
    h.textContent = x.title;
    const p = document.createElement('p');
    p.style.cssText = `margin:0 0 20px;color:${muted}`;
    p.textContent = x.body;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin:0 0 18px';
    const button = (label: string, filled: boolean, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = `border:${filled ? '0' : `1px solid ${muted}`};border-radius:999px;padding:10px 20px;font:600 15px/1 inherit;cursor:pointer;background:${filled ? '#2f5bd3' : 'transparent'};color:${filled ? '#fff' : fg}`;
      b.addEventListener('click', run);
      return b;
    };
    row.append(
      button(x.reload, true, () => location.reload()),
      button(x.reset, false, () => void resetAndReload()),
    );
    const more = document.createElement('details');
    const summary = document.createElement('summary');
    summary.style.cssText = 'cursor:pointer;font-weight:600';
    summary.textContent = x.details;
    const pre = document.createElement('pre');
    pre.style.cssText = `margin:12px 0;padding:12px;border-radius:10px;background:${bg};white-space:pre-wrap;word-break:break-word;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;max-height:40vh;overflow:auto`;
    pre.textContent = technical;
    const copy = button(x.copy, false, () => {
      void copyText(technical).then((ok) => {
        if (ok) copy.textContent = x.copied;
      });
    });
    more.append(summary, pre, copy);
    box.append(h, p, row, more);
    page.append(box);
    document.body.replaceChildren(page);
    document.title = x.title;
  } catch {
    // Not even that: plain text
    try {
      document.body.textContent = `Action Plan could not go on. Reload the page.\n\n${technical}`;
    } catch {
      /* nothing else can be done */
    }
  }
}

/**
 * Reports an error nobody caught. `where` says where it happened (a component, «start»…); the
 * scope decides how loud it is (app and start errors are e-mailed to the administrator).
 */
export function reportError(e: unknown, where = '', opts: ReportOptions = {}): void {
  const scope: ErrorScope = opts.scope ?? (['app', 'area', 'window', 'global', 'promise', 'preload', 'start', 'fatal'].includes(where) ? (where as ErrorScope) : 'global');
  const componentStack = opts.componentStack ?? '';
  // 1. The console, whatever happens next
  try {
    console.error(`[plan] ${where ? `${where}: ` : ''}${oneLine(e)}`, e, componentStack);
  } catch {
    /* no console */
  }
  let r: ErrorRecord;
  try {
    if (isChunkError(e) && reloadForNewVersion()) return;
    r = recordOf(e, where, scope, componentStack);
    // 2. The server
    void sendReport(r);
  } catch {
    r = { name: 'Error', message: String(e), stack: '', scope, where, componentStack, at: '', ref: null };
  }
  // The error page is on the screen already: the console and the server are enough
  if (fatalShown) return;
  // The site cannot go on: the error page
  if (scope === 'fatal' || (scope === 'start' && !appOnScreen())) {
    showFatalPage(e, safeDeveloperText(r));
    return;
  }
  // 3. Once: the same error, or a burst of errors, does not flood the screen
  const now = Date.now();
  const text = oneLine(e);
  if (text === lastText && now - lastAt < ERRORS.repeatQuietMs) return;
  if (now - lastAt < ERRORS.minGapMs) return;
  lastAt = now;
  lastText = text;
  if (niceNotice(r)) return;
  // 4. The raw message; 5. the error page
  if (!rawNotice(r)) showFatalPage(e, safeDeveloperText(r));
}

function safeDeveloperText(r: ErrorRecord): string {
  try {
    return developerText(r);
  } catch {
    return `${r.name}: ${r.message}`;
  }
}

/** Installed once at start: errors and rejections nobody handled */
export function installErrorHandlers(): void {
  window.addEventListener('error', (ev) => {
    // Errors of resources (an image that failed) have no «error» object: they are not ours to report
    if (ev.error) reportError(ev.error, 'global');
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

/** Only for the tests: start again as a new page */
export function resetErrorsForTests(): void {
  lastAt = 0;
  lastText = '';
  reloadedForChunks = false;
  fatalShown = false;
  reportsSent = 0;
  reportedAt.clear();
}
