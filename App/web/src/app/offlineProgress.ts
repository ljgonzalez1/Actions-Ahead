import { OPS } from '@plan/config';
import { applyOps, withinReplayWindow, type Intent, type IntentResponse, type Op, type PlanResponse, type VersionedRecord } from '@plan/core';
import { api, ApiError } from './api.ts';
import { accessOfflineQueue, deviceId, withOfflineReplayLease, type OfflineQueue } from './offline.ts';
import { ackTime, opTimes } from './http.ts';
import { newOpId } from './ops.ts';
import { applySnapshot, mergeRecords, planOf, rememberPlan, stateByKey } from './plan.ts';
import { getState, update } from './store.ts';
import type { AppState, PlanData } from './types.ts';

function matchesSnapshot(queue: OfflineQueue, s: AppState): boolean {
  return !queue.review && queue.anchor.epoch === s.offlineAnchor?.epoch && queue.anchor.planUid === s.meta?.planUid &&
    queue.base.seq === s.head?.seq && queue.base.hash === s.head?.hash;
}

function applyLocalEdit(data: PlanData, ops: readonly EditOp[]): PlanData | null {
  const local = planEdit(data.document, ops, {
    previous: data.definition, maxSteps: getState().config?.stepsMax ?? PLAN_LIMITS.steps,
  });
  return local.ok && local.load?.document && !Object.keys(local.edit.uidMap).length ? compile(local.load.document, local.issues) : null;
}

function showQueue(queue: OfflineQueue | null): void {
  const s = getState();
  const projection: Record<string, VersionedRecord> = {};
  if (s.conn !== 'live' && !queue?.review && queue?.base.seq === s.head?.seq && queue?.base.hash === s.head?.hash && queue?.anchor.planUid === s.meta?.planUid) {
    for (const item of queue?.entries ?? []) Object.assign(projection, item.projection);
  }
  update({ offlineCount: queue?.entries.length ?? 0, offlineReview: queue?.review ?? false, offlineProjection: projection });
}

export async function loadPendingProgress(): Promise<void> {
  const uid = getState().session?.uid;
  if (!uid) return;
  const queue = await accessOfflineQueue(uid).catch(() => null);
  if (getState().session?.uid === uid) showQueue(queue);
}

function nextCommand(s: AppState, before: OfflineQueue | null, entry: PendingOfflineCommand): OfflineQueue {
  const { offlineAnchor: anchor, head, meta } = s;
  if (!anchor || !head || !meta || !Number.isInteger(anchor.epoch) || anchor.planUid !== meta.planUid || anchor.device !== deviceId() ||
    (before && (!matchesSnapshot(before, s) || before.entries.length >= 1000))) throw new Error('Review existing offline changes first');
  return { anchor: before?.anchor ?? anchor, base: before?.base ?? head, rev: before?.rev ?? meta.rev, entries: [...(before?.entries ?? []), entry] };
}

function fieldsOf(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(keys.map((key) => [key, source[key] ?? null]));
}

/** Preserve the affected fields in the draft, including an explicit null for an absent field. */
function editContext(document: PlanDocument, ops: readonly EditOp[]): unknown[] {
  return ops.map((op) => {
    switch (op.op) {
      case 'plan.update': return fieldsOf(document.plan, Object.keys(op.set));
      case 'timeline.replace': return document.timeline ?? [];
      case 'line.update': return fieldsOf(findLine(document, op.uid)?.line, Object.keys(op.set));
      case 'step.update': return fieldsOf(findStep(document, op.uid)?.step, Object.keys(op.set));
      case 'step.move': return findStep(document, op.uid)?.line.uid ?? null;
      case 'line.reorder': return document.lines.map((line) => line.uid);
      case 'line.create': return op.uid ? findLine(document, op.uid)?.line.name ?? null : null;
      case 'step.create': return op.uid ? findStep(document, op.uid)?.step.title ?? null : null;
      case 'line.delete': return findLine(document, op.uid)?.line.name ?? null;
      case 'step.delete': return findStep(document, op.uid)?.step.title ?? null;
    }
  });
}

export async function queueOfflineEdit(ops: readonly EditOp[], lineTabs?: Record<string, string[]>): Promise<{ ok: boolean; uidMap: Record<string, string> }> {
  const s = getState();
  const uid = s.session?.uid;
  const identified = identifyOfflineEdits(ops);
  if (!uid || !s.data || !s.meta || s.session?.role !== 'user' || !isOfflineEdit(identified) || Object.keys(lineTabs ?? {}).length ||
    !applyLocalEdit(s.data, identified)) throw new ApiError(409, 'state-conflict', 'This edit needs a current connection');
  const { data, meta: { rev } } = s;
  const queue = await accessOfflineQueue(uid, (before) => {
    // Do not project a form against a different local draft from a second tab.
    if ((before?.entries.length ?? 0) !== s.offlineCount) throw new ApiError(409, 'state-conflict', 'The local draft changed in another tab');
    return nextCommand(s, before, { id: newOpId(), kind: 'edit', request: { rev, ops: identified }, original: editContext(data.document, identified) });
  });
  if (!queue || getState().session?.uid !== uid) return { ok: false, uidMap: {} };
  showQueue(queue);
  return { ok: true, uidMap: {} };
}

export async function queueProgress(intent: Intent, ops: readonly Op[]): Promise<boolean> {
  const s = getState();
  const uid = s.session?.uid;
  const anchor = s.offlineAnchor;
  const head = s.head;
  const plan = planOf(s);
  const node = plan?.nodes[intent.nodeId];
  if (!uid || !node || !plan || !anchor || !head || !s.meta || anchor.planUid !== s.meta.planUid || anchor.device !== deviceId()) return false;
  try {
    const queue = await accessOfflineQueue(uid, (before) => {
      if (before && (before.review || before.entries.length >= 1000 || before.base.seq !== head.seq || before.base.hash !== head.hash || before.anchor.planUid !== anchor.planUid)) throw new Error('Review existing offline changes first');
      const current = { ...s.nodes };
      for (const entry of before?.entries ?? []) Object.assign(current, entry.projection);
      // Another tab may have added a change since this click was evaluated.
      const expected = s.offlineProjection[node.uid]?.version ?? s.nodes[node.uid]?.version ?? 0;
      if ((current[node.uid]?.version ?? 0) !== expected) throw new Error('The offline step changed');
      for (const op of ops) {
        const target = plan.nodes[op.nodeId];
        if (target && (current[target.uid]?.version ?? 0) !== (s.offlineProjection[target.uid]?.version ?? s.nodes[target.uid]?.version ?? 0)) throw new Error('The offline dependency changed');
      }
      const projected = applyOps(stateByKey(plan, current), ops, new Date().toISOString());
      const projection: Record<string, VersionedRecord> = {};
      for (const op of ops) {
        const target = plan.nodes[op.nodeId];
        const record = projected[op.nodeId];
        if (target && record) projection[target.uid] = { ...record, version: (current[target.uid]?.version ?? 0) + 1 };
      }
      const entry = { id: newOpId(), request: { intent: { ...intent, nodeId: node.uid }, version: expected }, projection };
      return { anchor: before?.anchor ?? anchor, base: before?.base ?? head, entries: [...(before?.entries ?? []), entry] };
    });
    if (!queue || getState().session?.uid !== uid) return false;
    showQueue(queue);
    return true;
  } catch {
    return false;
  }
}

/** Maximum observation period before settling an interrupted replay on the server.
 * This is based on the API's acknowledged limits, plus network/polling tolerance.
 * The stored timestamp uses the server clock, not the device clock.
 */
function runningWaitMs(): number {
  return Math.max(30_000, ackTime('minor') + (getState().config?.ops.flexMs ?? OPS.flexMs) + opTimes.pollWindowMs + 5_000);
}

async function requireReview(uid: string, id: string): Promise<void> {
  const stopped = await accessOfflineQueue(uid, (current) => current?.entries[0]?.id === id ? { ...current, review: true } : current);
  if (getState().session?.uid === uid) showQueue(stopped);
}

async function reconcile(uid: string, snapshot: PlanResponse, stillOwn: () => Promise<boolean>): Promise<void> {
  let queue = await accessOfflineQueue(uid);
  while (queue && getState().session?.uid === uid && getState().conn === 'live') {
    if (!(await stillOwn())) return;
    showQueue(queue);
    if (queue.review) return;
    const item = queue.entries[0];
    if (!item) break;
    let receipt;
    try {
      receipt = await api.operation(item.id);
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'op-unknown')) return;
    }
    if (getState().session?.uid !== uid) return;
    let answer: IntentResponse | undefined;
    let confirmed: PlanResponse | undefined;
    const valid = snapshot.serverNow !== undefined && withinReplayWindow(queue.anchor.at, snapshot.serverNow) &&
      snapshot.document.plan.uid === queue.anchor.planUid && queue.anchor.device === deviceId();
    try {
      if (receipt?.status === 'done' && receipt.result) answer = receipt.result as IntentResponse;
      else if (receipt?.status === 'applied') {
        // The commit is durable, but its answer may still be in flight or have been lost.
        // Give the worker a bounded chance to publish `done` before rebuilding from
        // authoritative server state. Never resend an already applied operation.
        const serverNow = snapshot.serverNow;
        if (valid && serverNow !== undefined) {
          if (item.appliedSince === undefined) {
            queue = await accessOfflineQueue(uid, (current) => {
              const first = current?.entries[0];
              return current && first?.id === item.id
                ? { ...current, entries: [{ ...first, appliedSince: serverNow }, ...current.entries.slice(1)] }
                : current;
            });
            if (getState().session?.uid === uid) showQueue(queue);
            return;
          }
          if (Number.isSafeInteger(item.appliedSince) && item.appliedSince <= serverNow && serverNow - item.appliedSince < runningWaitMs()) return;
        }
        // A committed change without a saved answer must be recovered from a fresh
        // snapshot, including after the six-hour offline replay window expires.
        const fresh = await api.plan();
        confirmed = fresh;
        if (getState().session?.uid !== uid || getState().conn !== 'live') return;
        // An applied receipt proves that the request committed, not that its intended
        // change succeeded. Do not discard a queued action until the fresh state also
        // confirms its projected versions (or leave it for explicit review).
        if (fresh.seq <= queue.base.seq ||
          fresh.document.plan.uid !== queue.anchor.planUid ||
          Object.entries(item.projection).some(([nodeId, projected]) => (fresh.nodes[nodeId]?.version ?? 0) < projected.version)) {
          await requireReview(uid, item.id);
          return;
        }
      }
      else if (receipt?.status === 'running') {
        const serverNow = snapshot.serverNow;
        if (valid && serverNow !== undefined) {
          const observed = item.runningSince;
          if (observed === undefined) {
            // Keep the first sighting across reloads and tabs; a stopped worker cannot block forever.
            queue = await accessOfflineQueue(uid, (current) => {
              const first = current?.entries[0];
              return current && first?.id === item.id
                ? { ...current, entries: [{ ...first, runningSince: serverNow }, ...current.entries.slice(1)] }
                : current;
            });
            if (getState().session?.uid === uid) showQueue(queue);
            return;
          }
          // An invalid/future timestamp must never reset the wait indefinitely.
          if (!Number.isSafeInteger(observed) || observed > serverNow) {
            await requireReview(uid, item.id);
            return;
          }
          if (serverNow - observed < runningWaitMs()) return;
        }
        // Expired (including the six-hour offline window) or stuck. The server's row lock
        // makes this atomic with commit: a completed change is recovered, not applied twice.
        if (!(await stillOwn())) return;
        const settled = await api.abandonOperation(item.id);
        if (settled.status === 'done' && settled.result) answer = settled.result as IntentResponse;
        else {
          await requireReview(uid, item.id);
          return;
        }
      }
      else if (!receipt && valid) {
        const head = getState().head;
        if (head?.seq === queue.base.seq && head.hash === queue.base.hash) {
          if (!(await stillOwn())) return;
          answer = await api.replayIntent(item.request, { anchor: queue.anchor, ...queue.base }, item.id);
        }
      }
    } catch (error) {
      // A failed settlement is uncertain; never resend the same change with another ID.
      // An applied operation is already committed: a failed snapshot fetch must not
      // falsely put it into review. A later reconciliation can try the fetch again.
      if (receipt?.status === 'applied') return;
      if (!(error instanceof ApiError) || error.network || error.status >= 500) {
        if (receipt?.status !== 'running') return;
      }
    }
    if (getState().session?.uid !== uid) return;
    if (confirmed) {
      const fresh = confirmed;
      if (!queue || queue.entries[0]?.id !== item.id) return;
      if (!applySnapshot(fresh)) {
        await requireReview(uid, item.id);
        return;
      }
      rememberPlan();
      queue = await accessOfflineQueue(uid, (current) => {
        if (!current || current.entries[0]?.id !== item.id) return current;
        const entries = current.entries.slice(1);
        // `applied` proves only the first write committed. The fresh head can
        // include unrelated plan edits, which do not bump unchanged node-state
        // versions. Never give unsent entries that newer head as their baseline:
        // the original conflict boundary must be reviewed explicitly.
        return entries.length ? { ...current, entries, review: true } : null;
      });
      snapshot = fresh;
      continue;
    }
    if (!answer || !Object.keys(answer.records).length) {
      await requireReview(uid, item.id);
      return;
    }
    const committed = answer;
    mergeRecords(committed.records);
    const head = getState().head;
    if (!head || head.seq < committed.seq) update({ head: { seq: committed.seq, hash: committed.hash } });
    rememberPlan();
    queue = await accessOfflineQueue(uid, (current) => {
      if (!current || current.entries[0]?.id !== item.id) return current;
      const entries = current.entries.slice(1);
      return entries.length ? { ...current, base: { seq: committed.seq, hash: committed.hash }, entries } : null;
    });
  }
  if (getState().session?.uid === uid) showQueue(queue);
}

let running: Promise<void> | undefined;

export function replayPendingProgress(snapshot: PlanResponse): void {
  const uid = getState().session?.uid;
  if (!uid || running) return;
  const run = (owned: () => Promise<boolean>) => reconcile(uid, snapshot, owned);
  const job = navigator.locks
    ? navigator.locks.request(`action-plan-offline-${uid}`, { ifAvailable: true }, (lock) => lock ? withOfflineReplayLease(uid, run) : undefined)
    : withOfflineReplayLease(uid, run);
  running = job.catch(() => undefined).finally(() => { running = undefined; });
}

export async function copyPendingProgress(): Promise<void> {
  const uid = getState().session?.uid;
  if (!uid) return;
  const queue = await accessOfflineQueue(uid);
  if (queue) await navigator.clipboard.writeText(JSON.stringify(queue.entries.map(({ id, request }) => ({ id, ...request })), null, 2));
}

export async function discardPendingProgress(): Promise<void> {
  const uid = getState().session?.uid;
  if (!uid || running) return;
  await accessOfflineQueue(uid, () => null);
  if (getState().session?.uid === uid) showQueue(null);
}
