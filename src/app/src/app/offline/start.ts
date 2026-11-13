import { OFFLINE_SYNC } from '@plan/config';
import type { PublicConfig, SessionResponse, SessionUser } from '@plan/core';
import { apiFetch, isErrorBody, noteSessionGrant } from '../http.ts';
import type { OfflineProblem } from '../types.ts';
import type { LocalStart } from './snapshot.ts';

/**
 * The start without trusting the network (REQ_OFFLINE_CONNECTION, REQ_LOAD_RENDER): while the
 * loading animation plays, the copy kept on the device is read and, in parallel, the server is
 * checked with bounded waits. `navigator.onLine`, a Wi-Fi change or the online/offline events are
 * only reasons to check; the API's own answers decide:
 *
 *  · ok           the API answered with the session (connected start)
 *  · auth         the API itself said «sign in» (401 with its own error body): definitive
 *  · denied       the API itself refused the account (403): definitive
 *  · unreachable  no answer, a timeout, a gateway error (offline · timeout · server)
 *  · captive      something else answered (a network portal, a proxy page): not the API
 *
 * A missing network alone is never a revocation: only `auth`/`denied` hide a kept copy.
 */

export type ServerCheck = { kind: 'ok'; user: SessionUser; config: PublicConfig | null } | { kind: 'auth' } | { kind: 'denied' } | { kind: 'unreachable'; cause: 'offline' | 'timeout' | 'server' } | { kind: 'captive' };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface Timed {
  res: Response | null;
  timedOut: boolean;
}

async function timed(fetchFn: FetchLike, url: string, timeoutMs: number): Promise<Timed> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { credentials: 'include', cache: 'no-store', headers: { 'X-Requested-With': 'plan' }, signal: ctrl.signal });
    return { res, timedOut: false };
  } catch {
    return { res: null, timedOut: ctrl.signal.aborted };
  } finally {
    clearTimeout(timer);
  }
}

async function jsonOf(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

const GATEWAY = new Set([502, 503, 504]);

/**
 * Checks the server: the light ping (GET /api/ping, 204 without a session) and the session
 * (GET /api/auth/session: 200 with the account or { user: null }, so a visit before signing in
 * leaves no failed request in the console) in parallel, each with its own bound. The configuration
 * comes after a valid session (it never blocks the decision).
 */
export async function checkServer(fetchFn: FetchLike = (u, i) => apiFetch(u, i), opts: { pingTimeoutMs?: number; sessionTimeoutMs?: number } = {}): Promise<ServerCheck> {
  const pingTimeout = opts.pingTimeoutMs ?? OFFLINE_SYNC.bootPingTimeoutMs;
  const sessionTimeout = opts.sessionTimeoutMs ?? OFFLINE_SYNC.bootSessionTimeoutMs;
  const [ping, me] = await Promise.all([timed(fetchFn, '/api/ping', pingTimeout), timed(fetchFn, '/api/auth/session', sessionTimeout)]);
  const pingOk = !!ping.res && (ping.res.status === 204 || ping.res.status === 200) && !ping.res.redirected;
  const meRes = me.res;
  if (meRes && !meRes.redirected) {
    const body = await jsonOf(meRes);
    if (meRes.ok && body && typeof body === 'object' && 'user' in body) {
      const user = (body as SessionResponse).user;
      if (user && typeof user.uid === 'string' && typeof user.role === 'string') {
        // The keys of a session kept for another origin are renewed (REQ_API_CHAIN)
        noteSessionGrant(body);
        const cfg = await timed(fetchFn, '/api/config', sessionTimeout);
        const config = cfg.res?.ok ? ((await jsonOf(cfg.res)) as PublicConfig | null) : null;
        return { kind: 'ok', user, config: config && typeof config === 'object' && 'version' in config ? config : null };
      }
    }
    // No session: the API's own answer ({ user: null }), or the 401 of an API that only knows /api/auth/me
    if (meRes.ok && body && typeof body === 'object' && 'user' in body && (body as { user: unknown }).user === null) return { kind: 'auth' };
    // Only the API's own error body is an answer about the session
    if (meRes.status === 401 && isErrorBody(body)) return { kind: 'auth' };
    if (meRes.status === 403 && isErrorBody(body)) return { kind: 'denied' };
    if (GATEWAY.has(meRes.status)) return { kind: 'unreachable', cause: 'server' };
    // A page, a redirect or a body that is not the API's: a portal or a proxy in between
    if (!isErrorBody(body)) return { kind: 'captive' };
    return { kind: 'unreachable', cause: 'server' };
  }
  if (meRes?.redirected) return { kind: 'captive' };
  if (ping.res && !pingOk && !GATEWAY.has(ping.res.status)) return { kind: 'captive' };
  if (ping.res && GATEWAY.has(ping.res.status)) return { kind: 'unreachable', cause: 'server' };
  if (pingOk) return { kind: 'unreachable', cause: me.timedOut ? 'timeout' : 'server' };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { kind: 'unreachable', cause: 'offline' };
  return { kind: 'unreachable', cause: ping.timedOut || me.timedOut ? 'timeout' : 'offline' };
}

/** A promise bounded in time (the fallback after `ms`) */
export function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/* ───────────── The race of the start ───────────── */

export type LocalCopy = Extract<LocalStart, { kind: 'copy' }>;

/** What the start does on the screen (session.ts gives the real effects; the tests give fakes) */
export interface StartEffects {
  readLocal: () => Promise<LocalStart>;
  checkServer: () => Promise<ServerCheck>;
  /** Puts the local copy on the screen (session from the copy, its plan, view and queue) */
  restoreLocal: (local: LocalCopy) => Promise<void>;
  /** The connected start; `network`: the plan could not be downloaded (the copy, if any, stays) */
  startOnline: (check: Extract<ServerCheck, { kind: 'ok' }>) => Promise<'ok' | 'network' | 'auth'>;
  /** Hides everything of the account on the screen */
  clearView: () => void;
  /** The sign-in screen (auth) or the refusal (denied); `pending`: changes kept for that account */
  signedOut: (kind: 'auth' | 'denied', pending: number) => void;
  /** Nothing to show: the cause and «try again» */
  showProblem: (p: OfflineProblem) => void;
  /** A copy is on the screen and the server cannot be reached */
  markOffline: () => void;
  /** The first usable view or actionable error is there: the splash may leave */
  ready: () => void;
  /** The account of the copy on the screen (null: none) and its pending changes */
  shownAccount: () => string | null;
  pending: () => number;
  watchdogMs: number;
  setTimer: (fn: () => void, ms: number) => () => void;
}

/** Why there is nothing to show, from what the device has and what the network said */
export function problemOf(local: LocalStart, server: ServerCheck | null): OfflineProblem {
  if (server?.kind === 'denied') return 'denied';
  if (local.kind === 'evicted') return 'evicted';
  if (local.kind === 'corrupt') return 'corrupt';
  if (local.kind === 'incompatible') return 'incompatible';
  if (server?.kind === 'captive') return 'captive';
  if (local.kind === 'none') return 'first-visit';
  return 'unreachable';
}

export type StartOutcome = 'online' | 'local' | 'signed-out' | 'problem';

/**
 * The start (REQ_LOAD_RENDER, REQ_OFFLINE_CONNECTION): the local copy and the server in parallel.
 *  · The copy goes on the screen as soon as it is read, unless a definitive answer of the API came
 *    first (sign in, denied) — a late or failed network answer never takes it away.
 *  · A valid session: the connected start (the server's plan replaces the copy; another account's
 *    copy is hidden first). If the plan cannot be downloaded, the copy stays (or the cause shows).
 *  · Sign in / denied (the API's own answer): the copy is hidden; its pending changes stay private.
 *  · The watchdog only turns «nothing yet» into an actionable error; a copy read later still shows.
 */
export async function orchestrateStart(fx: StartEffects): Promise<StartOutcome> {
  let decided = false;
  let restoreStarted = false;
  let localShown = false;
  let isReady = false;
  const ready = (): void => {
    if (isReady) return;
    isReady = true;
    fx.ready();
  };
  const localP = fx.readLocal().catch((): LocalStart => ({ kind: 'unavailable' }));
  const restoring = localP.then(async (local) => {
    if (local.kind !== 'copy' || decided) return false;
    restoreStarted = true;
    try {
      await fx.restoreLocal(local);
    } catch {
      return false;
    }
    localShown = true;
    ready();
    return true;
  });
  const cancelWatchdog = fx.setTimer(() => {
    if (isReady || localShown) return;
    fx.showProblem('slow');
    ready();
  }, fx.watchdogMs);
  try {
    let server: ServerCheck;
    try {
      server = await fx.checkServer();
    } catch {
      server = { kind: 'unreachable', cause: 'server' };
    }
    decided = server.kind === 'ok' || server.kind === 'auth' || server.kind === 'denied';
    if (restoreStarted) await restoring;
    if (server.kind === 'ok') {
      const shown = fx.shownAccount();
      if (shown && shown !== server.user.uid) {
        fx.clearView();
        localShown = false;
      }
      const r = await fx.startOnline(server);
      if (r === 'ok') return 'online';
      if (r === 'auth') {
        fx.clearView();
        fx.signedOut('auth', 0);
        return 'signed-out';
      }
      // The plan could not be downloaded: the copy (already shown, or read now) stays
      const local = await localP;
      if (localShown || fx.shownAccount() === server.user.uid) {
        fx.markOffline();
        return 'local';
      }
      if (local.kind === 'copy' && local.record.accountUid === server.user.uid) {
        try {
          await fx.restoreLocal(local);
          fx.markOffline();
          return 'local';
        } catch {
          /* the cause below */
        }
      }
      fx.showProblem(problemOf(local, { kind: 'unreachable', cause: 'server' }));
      return 'problem';
    }
    if (server.kind === 'auth' || server.kind === 'denied') {
      const pending = fx.pending();
      if (localShown || fx.shownAccount()) fx.clearView();
      fx.signedOut(server.kind, pending);
      return 'signed-out';
    }
    // Unreachable, or a portal answering instead of the API
    const local = await localP;
    if (await restoring) localShown = true;
    if (localShown) {
      fx.markOffline();
      return 'local';
    }
    fx.showProblem(problemOf(local, server));
    return 'problem';
  } finally {
    cancelWatchdog();
    ready();
  }
}
