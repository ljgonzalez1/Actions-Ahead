import { DEVICES, UI_TIMING } from '@plan/config';
import type { OpInfo, OpResponse } from '@plan/core';
import { ackTime, ApiError, apiFetch, errorFrom, noteContact, offlineError, type AckSize } from '../http.ts';
import { outcomeOf, runOp, type Attempt, type Outcome } from '../ops.ts';

/**
 * Requests of the offline layer (devices, device preferences, the hello, the commands of the
 * queue). Commands go through the same machinery as every change of the app (ops.ts: X-Op-Id,
 * confirmation time, questions about a late or lost answer, never applied twice), with the
 * identifier chosen by the caller (the queue keeps it) and the headers of the device and epoch.
 */

export interface CommandContext {
  opId: string;
  size: AckSize;
  /** Device that wrote it (X-Device-Id) */
  device?: string | null;
  /** Epoch it was prepared on (X-Sync-Epoch): another epoch is refused by the server */
  epoch?: string | null;
  /** A cut connection ends the attempt at once (the caller keeps the command and asks later) */
  failFast?: boolean;
}

/** Headers of the device and epoch, when known */
function syncHeaders(device?: string | null, epoch?: string | null): Record<string, string> {
  const h: Record<string, string> = {};
  if (device) h[DEVICES.header] = device;
  if (epoch) h[DEVICES.epochHeader] = epoch;
  return h;
}

function fetchAttempt(method: string, path: string, headers: Record<string, string>, payload: string | Blob | undefined): Attempt {
  const ctrl = new AbortController();
  const outcome = apiFetch(path, { method, headers, body: payload, cache: 'no-store', signal: ctrl.signal }).then(
    (res) => outcomeOf(res, path),
    (): Outcome => ({ kind: 'lost', network: !ctrl.signal.aborted }),
  );
  return { outcome, sent: Promise.resolve(Date.now()), abort: () => ctrl.abort() };
}

/** Sends a change with its own identifier (a retry with the same one is never applied twice) */
export function sendCommand<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body: unknown, ctx: CommandContext): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.reject(offlineError());
  const headers: Record<string, string> = { 'X-Requested-With': 'plan', 'X-Ack-Timeout': String(ackTime(ctx.size)), 'X-Op-Id': ctx.opId, ...syncHeaders(ctx.device, ctx.epoch) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  return runOp<T>(ctx.opId, ctx.size, () => fetchAttempt(method, path, headers, payload), true, { failFast: ctx.failFast ?? false });
}

/**
 * Sends a file of a step or a line kept by the queue: the raw file with its name in «X-File-Name», with
 * its own identifier (a retry with the same one is never applied twice: the server knows it by its bytes)
 */
export function sendFile<T>(path: string, file: Blob, name: string, ctx: CommandContext): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.reject(offlineError());
  const headers: Record<string, string> = {
    'X-Requested-With': 'plan',
    'X-Ack-Timeout': String(ackTime(ctx.size)),
    'X-Op-Id': ctx.opId,
    'X-File-Name': encodeURIComponent(name),
    'Content-Type': file.type || 'application/octet-stream',
    ...syncHeaders(ctx.device, ctx.epoch),
  };
  return runOp<T>(ctx.opId, ctx.size, () => fetchAttempt('POST', path, headers, file), true, { failFast: ctx.failFast ?? false });
}

export type Receipt = { kind: 'op'; op: OpInfo } | { kind: 'unknown' } | { kind: 'lost' };

/** What the server knows of a change (GET /api/ops/:id): asked before sending again a command whose answer was lost */
export async function readReceipt(opId: string, timeoutMs: number = UI_TIMING.requestTimeoutMs): Promise<Receipt> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await apiFetch(`/api/ops/${encodeURIComponent(opId)}`, { headers: { 'X-Requested-With': 'plan' }, cache: 'no-store', signal: ctrl.signal });
    if (res.status === 404) {
      const e = await errorFrom(res, '/api/ops');
      return e.code === 'op-unknown' ? { kind: 'unknown' } : { kind: 'lost' };
    }
    if (!res.ok) {
      await errorFrom(res, '/api/ops');
      return { kind: 'lost' };
    }
    const b = (await res.json()) as OpResponse;
    noteContact();
    return b && typeof b.op?.status === 'string' ? { kind: 'op', op: b.op } : { kind: 'lost' };
  } catch {
    return { kind: 'lost' };
  } finally {
    clearTimeout(timer);
  }
}

/** A request that is not a change (reads, idempotent writes of the device): bounded in time */
export async function requestJson<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, opts: { timeoutMs?: number; device?: string | null } = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? UI_TIMING.requestTimeoutMs);
  const headers: Record<string, string> = { 'X-Requested-With': 'plan', ...syncHeaders(opts.device, null) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await apiFetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store', signal: ctrl.signal });
  } catch {
    throw new ApiError(0, 'unavailable', ctrl.signal.aborted ? 'The server took too long to answer' : 'The server cannot be reached', {}, true);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw await errorFrom(res, path);
  noteContact();
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, 'server-error', 'The server answered something unexpected', {}, true);
  }
}
