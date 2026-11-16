import { FORMAT_VERSION, OFFLINE_SYNC } from '@plan/config';
import type { Change, EditResponse, IntentResponse, SyncResponse, VersionedRecord } from '@plan/core';
import { planEdit } from '@plan/core/edit';
import type { SyncHelloResponse } from '@plan/core/offline';
import { currentDevice, registerDevice, setKnownEpoch } from '../device.ts';
import { ApiError, errorOf } from '../http.ts';
import { isConnectionCut, newOpId, settledChanges, whenNoChangesInFlight } from '../ops.ts';
import { applyDocument, confirmedPlan, mergeRecords } from '../plan.ts';
import { getState, update } from '../store.ts';
import { advanceHead, checkNow, reloadSnapshot } from '../sync.ts';
import { episodeToken, keepConfirmedAnchor } from './anchor.ts';
import { decideReplay, editBase, intentVersion, noOwnChanges, type OwnChanges } from './eligibility.ts';
import { withScopeLock } from './locks.ts';
import { activeScope, dropFromMirror, markReview, queueEntries, reloadQueue, saveEntries, type QueueScope } from './queue.ts';
import { buildSnapshot, setPersistEpoch } from './snapshot.ts';
import { readReceipt, requestJson, sendCommand } from './transport.ts';
import { scopeKey, vault, type ConflictInfo, type QueueEntry, type ReviewReason } from './vault.ts';

/**
 * Sending the changes saved offline (REQ_OFFLINE_SYNC, REQ_OFFLINE_CONFLICT), following
 * section 3 «Connected priority and reconciliation protocol»:
 *
 *  1. Connected changes first: the queue waits while any change of the app is in flight, and reads
 *     the plan again after one settled, before sending its next command.
 *  2. Eligibility before writing: an authenticated hello; account, plan, device, epoch, command
 *     versions and the anchor (verified by the server within six hours) must all match. Otherwise
 *     the queue goes to review (it is never sent automatically).
 *  3. One by one, in order (FIFO per account and plan), a single sender across tabs, each command
 *     with its own identifier and preconditions (base revision or version). A lost answer is
 *     recovered with its receipt (GET /api/ops/:id) or by sending the same identifier again.
 *  4. Stop at the first conflict: it keeps its place and the ones after it; the rest of the app
 *     stays usable. The person corrects (a new command on the current revision), reviews or
 *     discards it (with confirmation).
 *  5. Atomic local end: the command leaves the queue in the same IndexedDB transaction that writes
 *     the new confirmed copy. Once the queue is empty, a new confirmed point is kept.
 * A command never skips a check because it was written earlier, the network came back or it is
 * within the six hours.
 *
 * Every wait (a receipt, writing the queue, the request itself) can end after another account or
 * plan was opened on this device. The scope the run started in is checked again after each one:
 * when it changed, the answer is never merged into the plan on the screen, its copy or its queue.
 * The command keeps the state it was written with before its request left («sending», uncertain)
 * in its own scope, and its receipt settles it when that account opens its queue again (it is never
 * sent twice).
 */

export type ReplayResult = 'empty' | 'done' | 'conflict' | 'review' | 'waiting' | 'elsewhere' | 'offline' | 'auth';
/** `left`: another scope opened while the command was on its way (it is settled later, in its own scope) */
type Sent = 'applied' | 'conflict' | 'review' | 'transient' | 'auth' | 'left';

let running: Promise<ReplayResult> | null = null;
let own: OwnChanges = noOwnChanges();
/** The scope whose changes `own` holds (another account or plan starts from none) */
let ownScope: QueueScope | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let backoffMs: number = OFFLINE_SYNC.retryMinMs;
let anchorTimer: ReturnType<typeof setInterval> | null = null;

function setQueueState(queue: 'idle' | 'syncing' | 'waiting' | 'elsewhere'): void {
  update((s) => {
    const sticky = queueEntries().some((e) => e.status === 'conflict') ? 'conflict' : queueEntries().some((e) => e.status === 'review') ? 'review' : null;
    return { offline: { ...s.offline, queue: sticky ?? (queueEntries().length ? queue : 'idle') } };
  });
}

/**
 * A run belongs to the scope it started in: its lock, its hello (epoch and verdict) and its own
 * changes are that account's and plan's. Signing out, or opening another account or plan, stops it
 * before it sends anything more (the queue in memory is then the other scope's).
 */
const sameScope = (sc: QueueScope): boolean => activeScope() === sc;

/** The server can be asked now: a confirmed connected session showing the server's plan */
function canSend(): boolean {
  const s = getState();
  return s.session?.role === 'user' && s.offline.source === 'server' && s.conn !== 'offline' && !s.share;
}

function scheduleRetry(): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void reconcileQueue();
  }, backoffMs);
  backoffMs = Math.min(OFFLINE_SYNC.retryMaxMs, backoffMs * 2);
}

/** Sends what is waiting (one run at a time in this tab; one tab at a time per scope) */
export function reconcileQueue(): Promise<ReplayResult> {
  running ??= run().finally(() => {
    running = null;
  });
  return running;
}

async function run(): Promise<ReplayResult> {
  const sc = activeScope();
  if (!sc || !canSend()) return 'offline';
  if (ownScope !== sc) {
    own = noOwnChanges();
    ownScope = sc;
  }
  if (!queueEntries().length) {
    await refreshAnchor(sc).catch(() => undefined);
    return 'empty';
  }
  const head = queueEntries()[0];
  if (head?.status === 'conflict') return 'conflict';
  if (head?.status === 'review') return 'review';
  const locked = await withScopeLock(scopeKey(sc.accountUid, sc.planUid), () => replayLocked(sc));
  if (!locked.acquired) {
    setQueueState('elsewhere');
    // The other tab's broadcasts bring the result; this one looks again later
    scheduleRetry();
    return 'elsewhere';
  }
  return locked.value;
}

async function hello(sc: QueueScope, pending: number): Promise<SyncHelloResponse> {
  const body = { device: sc.deviceUuid, plan: sc.planUid, anchor: await episodeToken(sc), commandVersion: OFFLINE_SYNC.commandVersion, formatVersion: FORMAT_VERSION, pending };
  try {
    return await requestJson<SyncHelloResponse>('POST', '/api/sync/hello', body);
  } catch (e) {
    // A device the server does not know (cleared, or never registered): registered, then asked again
    if (e instanceof ApiError && e.code === 'device-unknown') {
      await registerDevice(sc.accountUid);
      return requestJson<SyncHelloResponse>('POST', '/api/sync/hello', body);
    }
    throw e;
  }
}

/** The failure of a request of the reconciliation that is not a command */
function stopOn(e: unknown): Promise<ReplayResult> | ReplayResult {
  if (e instanceof ApiError && e.status === 401) return 'auth';
  if (e instanceof ApiError && (e.code === 'device-forbidden' || e.status === 403)) return markReview('permission').then(() => 'review' as const);
  scheduleRetry();
  setQueueState('waiting');
  return 'waiting';
}

async function replayLocked(sc: QueueScope): Promise<ReplayResult> {
  if (!sameScope(sc)) return 'offline';
  setQueueState('syncing');
  // Another tab may have sent some meanwhile
  await reloadQueue();
  if (!sameScope(sc)) return 'offline';
  if (!queueEntries().length) {
    await refreshAnchor(sc).catch(() => undefined);
    setQueueState('idle');
    return 'empty';
  }
  // 1) Connected changes first (never interrupted)
  await whenNoChangesInFlight();
  if (!sameScope(sc)) return 'offline';
  // 2) The hello: the server's clock, its epoch and its verdict on the anchor
  let h: SyncHelloResponse;
  try {
    h = await hello(sc, queueEntries().length);
  } catch (e) {
    if (!sameScope(sc)) return 'offline';
    return stopOn(e);
  }
  if (!sameScope(sc)) return 'offline';
  setKnownEpoch(h.epoch);
  setPersistEpoch(h.epoch);
  const toCheck = queueEntries().filter((e) => !e.approved && e.status !== 'conflict');
  const verdict = decideReplay(h, toCheck, sc);
  if (!verdict.ok) {
    if ('wait' in verdict) {
      scheduleRetry();
      setQueueState('waiting');
      return 'waiting';
    }
    await markReviewOf(toCheck, verdict.reason);
    update((s) => ({ offline: { ...s.offline, queue: 'review', review: verdict.reason, reviewElapsedMs: verdict.elapsedMs } }));
    if (!queueEntries()[0]?.approved) return 'review';
  }
  // 3) The confirmed copy up to date (what other devices did)
  try {
    await checkNow();
  } catch {
    /* checked again before each command */
  }
  let seen = settledChanges();
  // 4) One by one
  for (;;) {
    if (!sameScope(sc)) return 'offline';
    const e = queueEntries()[0];
    if (!e) break;
    if (e.status === 'conflict') return 'conflict';
    if (e.status === 'review' && !e.approved) return 'review';
    await whenNoChangesInFlight();
    if (!canSend()) {
      setQueueState('waiting');
      return 'waiting';
    }
    // A connected change settled in between: the base is re-read before the next command
    if (settledChanges() !== seen) {
      await checkNow().catch(() => undefined);
      seen = settledChanges();
    }
    // The waits above may have let another scope in (signed out, another account or plan), or
    // another tab changed the queue: the head is read again
    if (!sameScope(sc)) return 'offline';
    const head = queueEntries()[0];
    if (!head || head.opId !== e.opId || head.status !== e.status || head.approved !== e.approved) continue;
    const r = await sendEntry(head, h.epoch, sc);
    if (r === 'left') return 'offline';
    seen = settledChanges();
    if (r === 'applied') {
      backoffMs = OFFLINE_SYNC.retryMinMs;
      continue;
    }
    if (r === 'conflict') {
      setQueueState('idle');
      return 'conflict';
    }
    if (r === 'review') return 'review';
    if (r === 'auth') return 'auth';
    scheduleRetry();
    setQueueState('waiting');
    return 'waiting';
  }
  // 5) Reconciled: a new confirmed point, and the replay forgets its own changes
  if (!sameScope(sc)) return 'offline';
  own = noOwnChanges();
  await refreshAnchor(sc).catch(() => undefined);
  update((s) => ({ offline: { ...s.offline, queue: 'idle', review: null, reviewElapsedMs: null } }));
  return 'done';
}

async function markReviewOf(list: readonly QueueEntry[], reason: ReviewReason): Promise<void> {
  if (list.length === queueEntries().length) {
    await markReview(reason);
    return;
  }
  await saveEntries(list.map((e) => ({ ...e, status: 'review' as const, review: reason })));
}

/** A new confirmed point of access, only when nothing waits (else the frozen episode is kept) */
export async function refreshAnchor(sc: QueueScope | null = activeScope()): Promise<void> {
  if (!sc || !sameScope(sc) || queueEntries().length || !canSend()) return;
  const h = await hello(sc, 0);
  // Another scope meanwhile: its queue and its anchor are not this one's
  if (!sameScope(sc)) return;
  setKnownEpoch(h.epoch);
  setPersistEpoch(h.epoch);
  if (queueEntries().length) return;
  await keepConfirmedAnchor(sc, h.next);
}

/** While connected and reconciled, the anchor is refreshed now and then */
export function startAnchorRefresh(): void {
  if (anchorTimer !== null) return;
  anchorTimer = setInterval(() => void refreshAnchor().catch(() => undefined), OFFLINE_SYNC.anchorRefreshMs);
}

export function stopReplay(): void {
  if (anchorTimer !== null) clearInterval(anchorTimer);
  anchorTimer = null;
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
  own = noOwnChanges();
  ownScope = null;
  backoffMs = OFFLINE_SYNC.retryMinMs;
}

/* ───────────── One command ───────────── */

/** The plan changes after a head (null: the log cannot tell, it was pruned or reset) */
async function logSince(head: { seq: number; hash: string } | null): Promise<Change[] | null> {
  if (!head) return null;
  try {
    const r = await requestJson<SyncResponse>('GET', `/api/sync?seq=${head.seq}&hash=${encodeURIComponent(head.hash)}`);
    return r.reset ? null : (r.changes ?? []);
  } catch {
    return null;
  }
}

async function requestOf(e: QueueEntry): Promise<{ path: string; body: unknown }> {
  const cmd = e.command;
  if (cmd.kind === 'edit') {
    const current = getState().meta?.rev ?? e.baseRev;
    const needLog = current > e.baseRev && !Array.from({ length: current - e.baseRev }, (_, i) => e.baseRev + 1 + i).every((r) => own.revs.includes(r));
    const rev = editBase(e, cmd.ops, current, own, needLog ? await logSince(e.baseHead) : null);
    return { path: '/api/plan/edit', body: { rev, ops: cmd.ops } };
  }
  return { path: '/api/state/intent', body: { version: intentVersion(cmd.intent.nodeId, cmd.version, own), intent: cmd.intent } };
}

/**
 * A new identifier for a command the server gave up (it was never applied: safe to send again). The
 * entry is rewritten in its own scope (by its identifier); the queue on the screen is read again only
 * while that scope is still the open one.
 */
async function renewId(e: QueueEntry, sc: QueueScope): Promise<QueueEntry> {
  const next: QueueEntry = { ...e, opId: newOpId(), previousOpIds: [...e.previousOpIds, e.opId], uncertain: false, status: 'pending' };
  await (await vault()).commit({ remove: [e.opId], put: [next] });
  if (sameScope(sc)) await reloadQueue();
  return next;
}

async function sendEntry(entry: QueueEntry, epoch: string, sc: QueueScope): Promise<Sent> {
  let e = entry;
  // An answer may have been lost: what the server knows of it first (never applied twice)
  if (e.uncertain) {
    const rc = await readReceipt(e.opId);
    if (!sameScope(sc)) return 'left';
    if (rc.kind === 'lost') return 'transient';
    if (rc.kind === 'op') {
      const op = rc.op;
      if (op.status === 'done') return op.httpStatus !== null && op.httpStatus < 300 ? applied(e, op.result, sc) : failed(e, errorOf(op.httpStatus ?? 500, op.result), sc);
      if (op.status === 'applied') return applied(e, null, sc);
      if (op.status === 'failed') return failed(e, errorOf(op.httpStatus ?? 500, op.result), sc);
      if (op.status === 'running') return 'transient';
      e = await renewId(e, sc);
      if (!sameScope(sc)) return 'left';
    }
  }
  const sending: QueueEntry = { ...e, status: 'sending', attempts: e.attempts + 1, uncertain: true };
  // Written before the request leaves: a reload (or another account opened) in between asks for its receipt first
  await saveEntries([sending]);
  if (!sameScope(sc)) return 'left';
  const req = await requestOf(sending);
  if (!sameScope(sc)) return 'left';
  try {
    const body = await sendCommand<unknown>('POST', req.path, req.body, { opId: sending.opId, size: 'minor', device: sending.deviceUuid, epoch: sending.baseEpoch ?? epoch, failFast: true });
    // The answer arrived after another account or plan opened: kept for the receipt of its own scope
    if (!sameScope(sc)) return 'left';
    return await applied(sending, body, sc);
  } catch (err) {
    if (!sameScope(sc)) return 'left';
    if (isConnectionCut(err) || (err instanceof ApiError && err.code === 'ack-timeout')) return 'transient';
    if (err instanceof ApiError && err.code === 'op-applied') return applied(sending, null, sc);
    if (err instanceof ApiError && err.code === 'op-abandoned') {
      await renewId(sending, sc);
      return 'transient';
    }
    return failed(sending, err, sc);
  }
}

const isIntentResponse = (v: unknown): v is IntentResponse => typeof v === 'object' && v !== null && 'records' in v;
const isEditResponse = (v: unknown): v is EditResponse => typeof v === 'object' && v !== null && 'rev' in v && 'uidMap' in v;

/**
 * Confirmed: the copy takes the server's result; the command leaves the queue with it, atomically.
 * Only while the scope of the run is the open one: the plan on the screen, its copy and its queue are
 * that scope's (after a wait that let another scope in, nothing is touched: `left`).
 */
async function applied(e: QueueEntry, body: unknown, sc: QueueScope): Promise<Sent> {
  if (!sameScope(sc)) return 'left';
  const cmd = e.command;
  if (cmd.kind === 'edit') {
    const c = confirmedPlan();
    if (isEditResponse(body) && !body.merged && !Object.keys(body.uidMap).length && c) {
      const local = planEdit(c.response.document, cmd.ops, { previous: c.data?.definition ?? null, maxSteps: Number.POSITIVE_INFINITY });
      if (local.ok && local.load?.document) applyDocument(local.load.document, body.rev);
      else await reloadSnapshot();
    } else await reloadSnapshot();
    if (!sameScope(sc)) return 'left';
    if (isEditResponse(body)) {
      own.revs.push(body.rev);
      advanceHead(body);
    } else await checkNow().catch(() => undefined);
  } else if (isIntentResponse(body)) {
    // The server's rules said no (late, an input needed, not available any more): not applied
    if (body.needsLateConfirm || body.needsInput || !Object.keys(body.records).length) return conflictOf(e, body.needsLateConfirm ? 'needs-late-confirm' : body.needsInput ? 'needs-input' : (body.msg?.code ?? 'rejected'), sc);
    const before = confirmedPlan()?.response.nodes ?? {};
    for (const [uid, rec] of Object.entries(body.records)) (own.versions[uid] ??= []).push([before[uid]?.version ?? 0, (rec as VersionedRecord).version]);
    mergeRecords(body.records);
    advanceHead(body);
  } else await checkNow().catch(() => undefined);
  if (!sameScope(sc)) return 'left';
  const snapshot = buildSnapshot();
  await (await vault()).commit({ remove: [e.opId], ...(snapshot ? { snapshot } : {}) });
  if (sameScope(sc)) dropFromMirror([e.opId]);
  return 'applied';
}

const CONFLICT_CODES = new Set(['plan-conflict', 'state-conflict', 'step-not-found', 'line-not-found', 'plan-invalid', 'not-found', 'checklist-pending', 'checklist-invalid', 'invalid-body']);

/** The server answered with an error: what it means for the queue (only while the run's scope is the open one) */
async function failed(e: QueueEntry, err: unknown, sc: QueueScope): Promise<Sent> {
  if (!sameScope(sc)) return 'left';
  if (!(err instanceof ApiError)) return conflictOf(e, 'unknown', sc);
  // The server answered with an error of its own: the command was not applied
  const notApplied: QueueEntry = { ...e, status: 'pending', uncertain: false };
  if (err.status === 401) {
    await saveEntries([notApplied]);
    return 'auth';
  }
  if (err.code === 'epoch-mismatch') {
    await markReview('epoch');
    if (!sameScope(sc)) return 'left';
    update((s) => ({ offline: { ...s.offline, queue: 'review', review: 'epoch', reviewElapsedMs: null } }));
    return 'review';
  }
  if (err.code === 'device-forbidden' || err.code === 'forbidden' || err.status === 403) {
    await markReview('permission');
    if (!sameScope(sc)) return 'left';
    update((s) => ({ offline: { ...s.offline, queue: 'review', review: 'permission', reviewElapsedMs: null } }));
    return 'review';
  }
  if (err.code === 'device-unknown') {
    await saveEntries([notApplied]);
    // The device is registered with the session of its own account only
    if (!sameScope(sc)) return 'left';
    await registerDevice(e.accountUid).catch(() => undefined);
    return 'transient';
  }
  if (CONFLICT_CODES.has(err.code) || (err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429)) return conflictOf(e, err.code, sc);
  await saveEntries([notApplied]);
  return 'transient';
}

/** The values of the same fields as the server has them now */
function serverValues(e: QueueEntry): Record<string, unknown> {
  const c = confirmedPlan();
  const out: Record<string, unknown> = {};
  const steps = c?.response.document.lines.flatMap((l) => l.steps) ?? [];
  for (const key of Object.keys(e.before)) {
    const dot = key.indexOf('.');
    const uid = key.slice(0, dot);
    const field = key.slice(dot + 1);
    if (e.command.kind === 'edit') {
      const step = steps.find((s) => s.uid === uid) as unknown as Record<string, unknown> | undefined;
      out[key] = step ? (step[field] ?? null) : undefined;
    } else {
      const rec = c?.response.nodes[uid] as unknown as Record<string, unknown> | undefined;
      out[key] = rec ? (rec[field] ?? null) : null;
    }
  }
  return out;
}

function localValues(e: QueueEntry): Record<string, unknown> {
  const cmd = e.command;
  const out: Record<string, unknown> = {};
  if (cmd.kind === 'edit') {
    for (const op of cmd.ops) if (op.op === 'step.update') for (const [k, v] of Object.entries(op.set)) out[`${op.uid}.${k}`] = v ?? null;
    return out;
  }
  const { nodeId, type } = cmd.intent;
  out[`${nodeId}.intent`] = type;
  if ('value' in cmd.intent) out[`${nodeId}.value`] = cmd.intent.value ?? null;
  if ('option' in cmd.intent) out[`${nodeId}.choice`] = cmd.intent.option;
  if ('item' in cmd.intent) out[`${nodeId}.checklist`] = `${cmd.intent.item}:${cmd.intent.done ? 'done' : 'todo'}`;
  return out;
}

/** The first conflict: it keeps its place (and the ones after it); the person decides */
async function conflictOf(e: QueueEntry, code: string, sc: QueueScope): Promise<Sent> {
  // The server's current values, to compare (the plan is read again first)
  await checkNow().catch(() => undefined);
  if (!sameScope(sc)) return 'left';
  const conflict: ConflictInfo = { code, base: e.before, local: localValues(e), server: serverValues(e), at: new Date().toISOString() };
  await saveEntries([{ ...e, status: 'conflict', uncertain: false, conflict }]);
  update((s) => ({ offline: { ...s.offline, queue: 'conflict' } }));
  return 'conflict';
}

/* ───────────── What the person decides ───────────── */

/**
 * Sends a command again on the current revision (after a conflict or a review): a NEW command with
 * a new identifier, approved by the person, that replaces the earlier one at the same place (which
 * is kept as `replaces` for traceability). It is checked again first, on the current plan.
 */
export async function resendOnCurrent(opId: string): Promise<'queued' | 'invalid' | 'missing'> {
  const e = queueEntries().find((x) => x.opId === opId);
  const c = confirmedPlan();
  const s = getState();
  if (!e || !c || !s.meta) return 'missing';
  const cmd = e.command;
  if (cmd.kind === 'edit') {
    const check = planEdit(c.response.document, cmd.ops, { previous: c.data?.definition ?? null, maxSteps: Number.POSITIVE_INFINITY, now: new Date(s.nowMs) });
    if (!check.ok) return 'invalid';
  } else if (!c.data?.plan.uidToId[cmd.intent.nodeId]) return 'invalid';
  const device = currentDevice();
  const next: QueueEntry = {
    ...e,
    opId: newOpId(),
    command: cmd.kind === 'edit' ? cmd : { ...cmd, version: c.response.nodes[cmd.intent.nodeId]?.version ?? 0 },
    baseRev: s.meta.rev,
    baseHead: s.head ? { ...s.head } : null,
    baseEpoch: device?.epoch ?? e.baseEpoch,
    status: 'pending',
    attempts: 0,
    uncertain: false,
    conflict: null,
    review: null,
    replaces: e.opId,
    approved: true,
    previousOpIds: [...e.previousOpIds, e.opId],
  };
  await (await vault()).commit({ remove: [e.opId], put: [next] });
  await reloadQueue();
  void reconcileQueue();
  return 'queued';
}

/** Every command in review, approved on the current revision (one by one, still checked by the server) */
export async function resendAllOnCurrent(): Promise<number> {
  let n = 0;
  for (const e of [...queueEntries()]) if (e.status === 'review' || e.status === 'conflict') if ((await resendOnCurrent(e.opId)) === 'queued') n++;
  return n;
}

/** Tests: start again */
export function resetReplayForTests(): void {
  stopReplay();
  running = null;
}
