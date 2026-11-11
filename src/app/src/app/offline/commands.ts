import type { EditResponse, IntentRequest, IntentResponse } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { offlineEditSupport } from '@plan/core/offline';
import { currentDevice, setKnownEpoch } from '../device.ts';
import { ApiError, errorOf, timeoutError, type AckSize } from '../http.ts';
import { forgetUnresolved, isConnectionCut, newOpId } from '../ops.ts';
import { getState } from '../store.ts';
import { freezeEpisode } from './anchor.ts';
import { activeScope, enqueue, QueueError } from './queue.ts';
import { reconcileQueue } from './replay.ts';
import { readReceipt, sendCommand } from './transport.ts';
import type { QueueEntry } from './vault.ts';

/**
 * Changes of the plan from the interface: sent at once while connected, or saved in the offline
 * queue (AP2_OFFLINE_COLA) when the server cannot be reached and the change can be checked with the
 * copy kept on the device (fields of a step, progress). Everything else needs the connection and
 * says so; the form stays open with what was typed.
 *
 * «Volver a intentar» (the request «Permitir volver a intentar una edición fallida»): a change
 * that failed is remembered with its identifier and its base. Sending the same change again first
 * asks the server what happened to the first attempt (GET /api/ops/:id): applied → its answer is
 * used (never applied twice); still unknown → the same identifier again; given up → a new one on
 * the same base.
 */

export type Submitted<T> = { kind: 'sent'; value: T } | { kind: 'queued'; entry: QueueEntry };

const NEEDS_CONNECTION = 'needs-connection';
/** A change that cannot be saved offline (it needs the server) */
export const needsConnection = (why: string) => new ApiError(0, 'unavailable', `This change needs the connection (${why})`, { detail: NEEDS_CONNECTION, params: { reason: why } }, true);
export const isNeedsConnection = (e: unknown): boolean => e instanceof ApiError && e.extra.detail === NEEDS_CONNECTION;

/** The app knows it has no connection now (a copy on the screen, the monitor, the browser) */
export function knownOffline(): boolean {
  const s = getState();
  return (typeof navigator !== 'undefined' && navigator.onLine === false) || s.conn === 'offline' || s.offline.source === 'local';
}

interface Attempted {
  key: string;
  opId: string;
  /** The revision (edits) or version (progress) the first attempt was made on */
  base: number;
  /** The outcome is not known: it may have been applied */
  uncertain: boolean;
}

/** The last failed attempt of each kind (the retry of the same change finds it) */
const failed: { edit: Attempted | null; intent: Attempted | null } = { edit: null, intent: null };

const uncertainError = (e: unknown): boolean => isConnectionCut(e) || (e instanceof ApiError && (e.code === 'ack-timeout' || (e.network && e.code !== 'op-abandoned')));

/** What the server knows of the earlier attempt: its answer, or how to send it again */
async function settlePrior<T>(prior: Attempted): Promise<{ done: T } | { opId: string; base: number }> {
  if (!prior.uncertain) return { opId: newOpId(), base: prior.base };
  const rc = await readReceipt(prior.opId);
  if (rc.kind === 'lost') throw timeoutError();
  if (rc.kind === 'unknown') return { opId: prior.opId, base: prior.base };
  const op = rc.op;
  if (op.status === 'done') {
    if (op.httpStatus !== null && op.httpStatus < 300 && op.result !== null) return { done: op.result as T };
    throw errorOf(op.httpStatus ?? 500, op.result);
  }
  if (op.status === 'failed') throw errorOf(op.httpStatus ?? 500, op.result);
  if (op.status === 'applied') throw new ApiError(200, 'op-applied', 'The change was made, but its answer was lost: the plan was brought up to date');
  if (op.status === 'running') throw timeoutError();
  // Given up by the server: never applied, a new identifier on the same base
  return { opId: newOpId(), base: prior.base };
}

async function queueOrThrow(entryOf: () => Promise<QueueEntry>): Promise<Submitted<never>> {
  const sc = activeScope();
  if (sc) await freezeEpisode(sc);
  const entry = await entryOf();
  return { kind: 'queued', entry };
}

/** An edit of the plan (base revision: the confirmed one) */
export async function submitEdit(ops: EditOp[], opts: { size: AckSize; lineTabs?: Record<string, string[]> }): Promise<Submitted<EditResponse>> {
  const s = getState();
  const meta = s.meta;
  if (!meta) throw needsConnection('no-plan');
  const support = offlineEditSupport(ops);
  const queueable = support.ok && !opts.lineTabs && activeScope() !== null && s.data !== null;
  const epoch = currentDevice()?.epoch ?? null;
  if (knownOffline()) {
    if (!queueable) throw needsConnection(support.ok ? 'tabs' : support.reason);
    return queueOrThrow(() => enqueue({ kind: 'edit', ops }, { epoch }));
  }
  const key = JSON.stringify([ops, opts.lineTabs ?? null]);
  const prior = failed.edit?.key === key ? failed.edit : null;
  let opId = newOpId();
  let base = meta.rev;
  if (prior) {
    const settled = await settlePrior<EditResponse>(prior);
    if ('done' in settled) {
      failed.edit = null;
      return { kind: 'sent', value: settled.done };
    }
    opId = settled.opId;
    base = settled.base;
  }
  try {
    const value = await sendCommand<EditResponse>('POST', '/api/plan/edit', { rev: base, ops, ...(opts.lineTabs ? { lineTabs: opts.lineTabs } : {}) }, { opId, size: opts.size, device: registeredDevice(), epoch, failFast: queueable });
    failed.edit = null;
    return { kind: 'sent', value };
  } catch (e) {
    if (queueable && (uncertainError(e) || (e instanceof ApiError && e.code === 'op-abandoned'))) {
      // Kept on the device with the same identifier when it may have arrived (its receipt decides later)
      const uncertain = uncertainError(e);
      if (uncertain) forgetUnresolved(opId);
      failed.edit = null;
      const r = await queueOrThrow(() => enqueue({ kind: 'edit', ops }, uncertain ? { opId, uncertain: true, epoch } : { epoch }));
      void reconcileQueue();
      return r;
    }
    // A restore on the server: the next attempt is a new change on the new generation
    failed.edit = onEpochChange(e) ? null : { key, opId, base, uncertain: uncertainError(e) };
    throw e;
  }
}

/** Progress of a step (base: the version of its record) */
export async function submitIntent(req: IntentRequest): Promise<Submitted<IntentResponse>> {
  const s = getState();
  const queueable = activeScope() !== null && s.data !== null;
  const epoch = currentDevice()?.epoch ?? null;
  if (knownOffline()) {
    if (!queueable) throw needsConnection('no-copy');
    return queueOrThrow(() => enqueue({ kind: 'intent', intent: req.intent, version: req.version }, { epoch }));
  }
  const key = JSON.stringify(req);
  const prior = failed.intent?.key === key ? failed.intent : null;
  let opId = newOpId();
  let version = req.version;
  if (prior) {
    const settled = await settlePrior<IntentResponse>(prior);
    if ('done' in settled) {
      failed.intent = null;
      return { kind: 'sent', value: settled.done };
    }
    opId = settled.opId;
    version = settled.base;
  }
  try {
    const value = await sendCommand<IntentResponse>('POST', '/api/state/intent', { ...req, version }, { opId, size: 'minor', device: registeredDevice(), epoch, failFast: queueable });
    failed.intent = null;
    return { kind: 'sent', value };
  } catch (e) {
    if (queueable && (uncertainError(e) || (e instanceof ApiError && e.code === 'op-abandoned'))) {
      const uncertain = uncertainError(e);
      if (uncertain) forgetUnresolved(opId);
      failed.intent = null;
      const r = await queueOrThrow(() => enqueue({ kind: 'intent', intent: req.intent, version: req.version }, uncertain ? { opId, uncertain: true, epoch } : { epoch }));
      void reconcileQueue();
      return r;
    }
    failed.intent = onEpochChange(e) ? null : { key, opId, base: version, uncertain: uncertainError(e) };
    throw e;
  }
}

/** The device header only once the server knows it (a failed registration never blocks a change) */
const registeredDevice = (): string | null => {
  const d = currentDevice();
  return d?.registered ? d.uuid : null;
};

/**
 * The data was restored on the server (another epoch): the new epoch is learned from the answer and
 * the plan is read again (the change is told to the person; trying again uses the new generation).
 */
function onEpochChange(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.code !== 'epoch-mismatch') return false;
  const epoch = e.extra.params?.['epoch'];
  if (typeof epoch === 'string') setKnownEpoch(epoch);
  void import('../sync.ts').then((m) => m.reloadSnapshot()).catch(() => undefined);
  return true;
}

/** Whether an error of a submission is worth «Volver a intentar» (not a refusal of the rules) */
export function retryable(e: unknown): boolean {
  if (e instanceof QueueError) return e.reason === 'quota' || e.reason === 'storage' || e.reason === 'full';
  if (!(e instanceof ApiError)) return false;
  if (isNeedsConnection(e)) return true;
  return e.network || e.status === 0 || e.status === 429 || e.status >= 500 || e.code === 'ack-timeout' || e.code === 'op-abandoned' || e.code === 'unavailable';
}

/** Tests: forget the failed attempts */
export function resetCommandsForTests(): void {
  failed.edit = null;
  failed.intent = null;
}
