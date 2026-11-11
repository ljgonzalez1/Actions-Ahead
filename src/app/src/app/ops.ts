import { OPS } from '@plan/config';
import type { OpInfo, OpResponse } from '@plan/core';
import { ackTime, ApiError, apiUrl, errorOf, noteContact, opTimes, readError, timeoutError, type AckSize } from './http.ts';

/**
 * Changes that can be asked about (APP_TIMEOUT_FRONTEND, APP_TIMEOUT_ROLLBACK).
 *
 * Every change carries an identifier of its own («X-Op-Id»). The app waits for its answer up to
 * the confirmation time (2.6 s minor, 39 s major by default); after that, or as soon as the answer is «in
 * progress» (202) or lost (a 502/503/504 of a proxy, a cut connection), it asks the API every
 * OPS_POLL_MS (1 s) whether the change was made, for OPS_POLL_WINDOW_MS more (13 s):
 *  · made → the real answer (kept by the API) is used, as if it had arrived in time;
 *  · failed → its error is shown;
 *  · unknown to the API (the request never arrived) → it is sent again with the same identifier
 *    (the API never applies one identifier twice);
 *  · the window ends → the app gives the change up: the API then says whether it was applied in
 *    the meantime (the confirmation is recovered, nothing is undone) or marks it so it is never
 *    applied (rolled back only then), and the person is told it was not made.
 * When even that answer is lost, the identifier is kept and asked about once the connection comes
 * back (reconcileOps): a change made after all is then brought in (the plan is synchronized).
 */

export type Outcome =
  /** The route's own answer */
  | { kind: 'answer'; body: unknown }
  /** The route's own error: the change was not made */
  | { kind: 'error'; error: ApiError }
  /** «In progress», or what the API knows of a change */
  | { kind: 'op'; op: OpInfo }
  /** No usable answer: the change may or may not have been made (`network`: the connection itself failed) */
  | { kind: 'lost'; network?: boolean };

export interface Attempt {
  outcome: Promise<Outcome>;
  /** When the request was completely sent (the confirmation time starts then) */
  sent: Promise<number>;
  abort: () => void;
}

/** Sending a change again when the API never received it (same identifier) */
const RESEND_MAX = 2;
/** Asking about a change, and giving it up, take at most this long (AP2_TIMEOUT_AUMENTAR: v7 8 s × 1.3 = 10.4 s) */
const ASK_TIMEOUT_MS = OPS.askTimeoutMs;

const isOpBody = (v: unknown): v is OpResponse => typeof v === 'object' && v !== null && 'op' in v && typeof (v as OpResponse).op?.status === 'string';

/** 32 random hexadecimal characters (crypto.randomUUID needs a secure context; this does not) */
export function newOpId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What an answer of a change means */
export async function outcomeOf(res: Response, path: string): Promise<Outcome> {
  if (res.status === 202) {
    let b: unknown = null;
    try {
      b = await res.json();
    } catch {
      b = null;
    }
    if (isOpBody(b)) {
      noteContact();
      return { kind: 'op', op: b.op };
    }
    return { kind: 'lost' };
  }
  if (res.ok) {
    noteContact();
    if (res.status === 204) return { kind: 'answer', body: undefined };
    try {
      return { kind: 'answer', body: await res.json() };
    } catch {
      // A page instead of data (a proxy in front): whether the change was made is unknown
      return { kind: 'lost' };
    }
  }
  const e = await readError(res, path);
  return e.ours ? { kind: 'error', error: e.error } : { kind: 'lost' };
}

let onApplied: (id: string) => void = () => undefined;
/** A change was applied but its answer was lost: the app brings the plan up to date */
export const setAppliedHandler = (h: (id: string) => void): void => {
  onApplied = h;
};

/** A change that was made, whose answer is not known (the app reloads the plan) */
export const appliedWithoutAnswer = () => new ApiError(200, 'op-applied', 'The change was made, but its answer was lost: the plan was brought up to date');

const CUT = 'connection-cut';
/**
 * The connection failed while sending a change and the caller asked not to wait (`failFast`): the
 * change may or may not have arrived. Its identifier is kept by the caller, which asks the server
 * for its receipt later (GET /api/ops/:id) and never applies it twice (v8 offline queue).
 */
export const connectionCut = () => new ApiError(0, 'unavailable', 'The connection was cut while sending the change', { detail: CUT }, true);
export const isConnectionCut = (e: unknown): boolean => e instanceof ApiError && e.extra.detail === CUT;

/** Changes in flight (sent and not settled yet): the offline queue waits for them (connected first) */
let inFlight = 0;
const idleWaiters = new Set<() => void>();
export const changesInFlight = (): number => inFlight;
/** Changes settled since the page started (the queue re-reads the plan when it moved) */
let settled = 0;
export const settledChanges = (): number => settled;
/** Resolves once no change of this page is in flight */
export function whenNoChangesInFlight(): Promise<void> {
  if (inFlight === 0) return Promise.resolve();
  return new Promise((resolve) => idleWaiters.add(resolve));
}
function settleFlight(): void {
  inFlight = Math.max(0, inFlight - 1);
  settled++;
  if (inFlight > 0) return;
  for (const w of [...idleWaiters]) w();
  idleWaiters.clear();
}

/**
 * The end of a change from what the API knows: its answer, its error, or null while it runs.
 * `final`: the window ended (a change applied without an answer kept counts as made).
 */
function settle<T>(id: string, op: OpInfo, final: boolean): (() => T) | null {
  switch (op.status) {
    case 'done':
      if (op.result !== null && op.httpStatus !== null && op.httpStatus < 300) return () => op.result as T;
      return () => {
        onApplied(id);
        throw appliedWithoutAnswer();
      };
    case 'applied':
      if (!final) return null;
      return () => {
        onApplied(id);
        throw appliedWithoutAnswer();
      };
    case 'failed':
      return () => {
        throw errorOf(op.httpStatus ?? 500, op.result);
      };
    case 'abandoned':
      return () => {
        throw new ApiError(409, 'op-abandoned', 'The change was given up, so it was not applied', {}, true);
      };
    case 'running':
      return null;
  }
}

async function ask(path: string, method: 'GET' | 'POST'): Promise<Outcome | { kind: 'unknown' }> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), ASK_TIMEOUT_MS);
  try {
    const res = await fetch(apiUrl(path), {
      method,
      credentials: 'include',
      headers: { 'X-Requested-With': 'plan', ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      body: method === 'POST' ? '{}' : undefined,
      cache: 'no-store',
      signal: ctrl.signal,
    });
    if (res.status === 404) {
      const e = await readError(res, path);
      if (e.ours && e.error.code === 'op-unknown') return { kind: 'unknown' };
      return { kind: 'lost' };
    }
    if (!res.ok) {
      await readError(res, path);
      return { kind: 'lost' };
    }
    const b: unknown = await res.json();
    noteContact();
    return isOpBody(b) ? { kind: 'op', op: b.op } : { kind: 'lost' };
  } catch {
    return { kind: 'lost' };
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise<null>((r) => window.setTimeout(() => r(null), Math.max(0, ms)));

/** Changes given up while the server could not be reached (asked about again later) */
const unresolved = new Set<string>();

/**
 * Runs a change: `start` sends it (again, with the same identifier, when the API never got it;
 * `canResend` false for files, which the person sends again).
 */
export async function runOp<T>(id: string, size: AckSize, start: () => Attempt, canResend: boolean, opts: { failFast?: boolean } = {}): Promise<T> {
  inFlight++;
  try {
    return await runTracked<T>(id, size, start, canResend, opts.failFast ?? false);
  } finally {
    settleFlight();
  }
}

async function runTracked<T>(id: string, size: AckSize, start: () => Attempt, canResend: boolean, failFast: boolean): Promise<T> {
  const ackMs = ackTime(size);
  let current: Attempt | null = start();
  let pending: Promise<Outcome> | null = current.outcome;
  // The confirmation time starts once the request was sent (an upload may take long)
  const first = await Promise.race([current.sent, pending.then(() => Date.now())]);
  const end = first + ackMs + opTimes.pollWindowMs;
  let askFrom = first + ackMs;
  let resends = 0;
  try {
    for (;;) {
      const now = Date.now();
      if (now >= end) break;
      const wakeAt = Math.min(Math.max(askFrom, now), end);
      const o = pending ? await Promise.race([pending, sleep(wakeAt - now)]) : await sleep(wakeAt - now);
      if (o) {
        pending = null;
        if (o.kind === 'answer') return o.body as T;
        // The connection itself failed and the caller keeps the identifier: no waiting, no giving up
        if (o.kind === 'lost' && o.network && failFast) {
          current = null;
          throw connectionCut();
        }
        if (o.kind === 'error') throw o.error;
        if (o.kind === 'op') {
          const done = settle<T>(id, o.op, false);
          if (done) return done();
        }
        // In progress, or lost: ask from now on
        askFrom = Math.min(askFrom, Date.now());
        continue;
      }
      if (Date.now() < askFrom) continue;
      const p = await ask(`/api/ops/${encodeURIComponent(id)}`, 'GET');
      if (p.kind === 'op') {
        const done = settle<T>(id, p.op, false);
        if (done) return done();
      } else if (p.kind === 'unknown' && !pending && canResend && resends < RESEND_MAX && Date.now() + ackMs < end) {
        // The request never arrived: sent again, with the same identifier
        resends++;
        current = start();
        pending = current.outcome;
      }
      askFrom = Date.now() + opTimes.pollMs;
    }
    // The window ended: the change is given up, unless it was made in the meantime
    current?.abort();
    const g = await ask(`/api/ops/${encodeURIComponent(id)}/abandon`, 'POST');
    if (g.kind === 'op') {
      const done = settle<T>(id, g.op, true);
      if (done) return done();
    } else unresolved.add(id);
    throw timeoutError();
  } finally {
    if (pending) current?.abort();
  }
}

/**
 * Once the connection is back: the changes given up without the API hearing it are given up
 * now; any that was made after all is reported (the plan is brought up to date). Returns how many.
 */
export async function reconcileOps(): Promise<number> {
  let made = 0;
  for (const id of [...unresolved]) {
    const g = await ask(`/api/ops/${encodeURIComponent(id)}/abandon`, 'POST');
    if (g.kind === 'lost') continue;
    unresolved.delete(id);
    if (g.kind === 'op' && (g.op.status === 'done' || g.op.status === 'applied')) {
      made++;
      onApplied(id);
    }
  }
  return made;
}

export const unresolvedOps = (): number => unresolved.size;

/** The offline queue keeps this identifier (it asks for its receipt itself): not given up here */
export const forgetUnresolved = (id: string): void => void unresolved.delete(id);
