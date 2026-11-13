import { ACK, OPS, PLAN_LIMITS } from '@plan/config';
import { applyOps, withinReplayWindow, type Head, type Intent, type Op, type PlanResponse, type VersionedRecord } from '@plan/core';
import { findLine, findStep, type PlanDocument } from '@plan/core/file';
import { identifyOfflineEdits, isOfflineEdit, planEdit, type EditOp } from '@plan/core/edit';
import { api, ApiError } from './api.ts';
import { authRequestGeneration } from './http.ts';
import { accessOfflineQueue, deviceId, settleOfflineCommand, type OfflineQueue, type OfflineReviewReason, type PendingOfflineCommand } from './offline.ts';
import { decideOfflineReceipt, newerHead } from './offlineReceipt.ts';
import { connectedOperationsPending, newOpId } from './ops.ts';
import { applySnapshot, compile, planOf, stateByKey } from './plan.ts';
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
  const base = s.offlineBaseData ?? s.data;
  let data = base;
  let review = queue?.review ?? false;
  if (s.conn !== 'live' && queue && matchesSnapshot(queue, s)) {
    for (const item of queue.entries) {
      if (item.kind !== 'edit') {
        Object.assign(projection, item.projection);
        continue;
      }
      const next = data && applyLocalEdit(data, item.request.ops);
      if (!next) {
        data = base;
        review = true;
        for (const uid of Object.keys(projection)) delete projection[uid];
        break;
      }
      data = next;
    }
  }
  update({ data, offlineBaseData: data !== base ? base : null, offlineCount: queue?.entries.length ?? 0, offlineReview: review, offlineProjection: projection });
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
  const plan = planOf(s);
  const node = plan?.nodes[intent.nodeId];
  if (!uid || !node || !plan) return false;
  try {
    const queue = await accessOfflineQueue(uid, (before) => {
      if ((before?.entries.length ?? 0) !== s.offlineCount) throw new Error('The local draft changed in another tab');
      const current = { ...s.nodes };
      for (const entry of before?.entries ?? []) if (entry.kind !== 'edit') Object.assign(current, entry.projection);
      const expected = s.offlineProjection[node.uid]?.version ?? s.nodes[node.uid]?.version ?? 0;
      const projected = applyOps(stateByKey(plan, current), ops, new Date().toISOString());
      const projection: Record<string, VersionedRecord> = {};
      for (const op of ops) {
        const target = plan.nodes[op.nodeId];
        const record = projected[op.nodeId];
        if (target && record) projection[target.uid] = { ...record, version: (current[target.uid]?.version ?? 0) + 1 };
      }
      return nextCommand(s, before, {
        id: newOpId(), request: { intent: { ...intent, nodeId: node.uid }, version: expected },
        original: current[node.uid] ?? null, projection,
      });
    });
    if (!queue || getState().session?.uid !== uid) return false;
    showQueue(queue);
    return true;
  } catch {
    return false;
  }
}

async function markForReview(uid: string, id: string, reason: OfflineReviewReason): Promise<void> {
  const stopped = await accessOfflineQueue(uid, (current) => current?.entries[0]?.id === id ? { ...current, review: true, reason } : current);
  if (getState().session?.uid === uid) showQueue(stopped);
}

async function reconcile(uid: string, initial: PlanResponse): Promise<void> {
  const generation = authRequestGeneration();
  const active = () => getState().session?.uid === uid && generation === authRequestGeneration();
  let queue = await accessOfflineQueue(uid);
  let snapshot = initial;
  while (queue && active() && getState().conn === 'live') {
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
    if (!active()) return;
    const current = getState();
    const sameEpoch = snapshot.document.plan.uid === queue.anchor.planUid && snapshot.offlineAnchor?.epoch === queue.anchor.epoch;
    const sameScope = sameEpoch && snapshot.serverNow !== undefined && queue.anchor.device === deviceId();
    const eligible = sameScope && withinReplayWindow(queue.anchor.at, snapshot.serverNow!);
    const wait = (current.config?.ackMajorMs ?? ACK.majorMs) + (current.config?.ops.flexMs ?? OPS.flexMs) + (current.config?.ops.pollWindowMs ?? OPS.pollWindowMs);
    let decision = decideOfflineReceipt(receipt, queue.base, eligible, wait, item.kind === 'edit');
    if (decision.kind === 'wait') return;
    if (decision.kind === 'abandon') {
      try {
        receipt = await api.abandonOperation(item.id);
        decision = decideOfflineReceipt(receipt, queue.base, false, wait, item.kind === 'edit');
        if (decision.kind === 'wait') return;
      } catch {
        decision = { kind: 'review' };
      }
    }
    if (!active()) return;
    let answer: (Head & { rev?: number }) | undefined;
    try {
      if (decision.kind === 'confirm' && sameEpoch) answer = decision.head;
      else if (decision.kind === 'send') {
        if (connectedOperationsPending()) return;
        const head = getState().head;
        const scope = { anchor: queue.anchor, ...queue.base };
        if (item.kind === 'edit') {
          answer = await api.replayEdit({ ...item.request, rev: queue.rev ?? item.request.rev }, scope, item.id);
        } else if (head?.seq === queue.base.seq && head.hash === queue.base.hash) {
          const result = await api.replayIntent(item.request, scope, item.id);
          if (Object.keys(result.records).length) answer = result;
        }
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.network || error.status >= 500 || error.code === 'op-applied') return;
    }
    if (!active()) return;
    if (!newerHead(answer, queue.base)) {
      const reason = !sameScope ? 'incompatible' : !eligible ? 'expired' : receipt && receipt.status !== 'failed' ? 'unconfirmed' : 'conflict';
      await markForReview(uid, item.id, reason);
      return;
    }
    snapshot = await api.plan();
    const s = getState();
    if (s.session?.uid !== uid || !active()) return;
    if (snapshot.document.plan.uid !== queue.anchor.planUid || snapshot.offlineAnchor?.epoch !== queue.anchor.epoch) {
      await markForReview(uid, item.id, 'incompatible');
      return;
    }
    if (snapshot.seq < answer.seq || (snapshot.seq === answer.seq && snapshot.seqHash !== answer.hash) || !compile(snapshot.document, snapshot.issues)) return;
    const savedAt = Date.now();
    queue = await settleOfflineCommand(
      { user: s.session, plan: snapshot, device: s.device, prefs: s.prefs, savedAt },
      item.id, { seq: answer.seq, hash: answer.hash }, answer.rev ?? queue.rev ?? snapshot.rev,
    );
    const latest = getState();
    if (!active()) return;
    if (snapshot.seq >= (latest.head?.seq ?? 0)) applySnapshot(snapshot);
    update({ offlineSavedAt: savedAt });
  }
  if (active()) showQueue(queue);
}

let running: Promise<void> | undefined;

export function replayPendingProgress(snapshot: PlanResponse): void {
  const uid = getState().session?.uid;
  if (!uid || running) return;
  const run = () => reconcile(uid, snapshot);
  const job = navigator.locks ? navigator.locks.request(`action-plan-offline-${uid}`, { ifAvailable: true }, (lock) => lock ? run() : undefined) : run();
  running = job.catch(() => undefined).finally(() => { running = undefined; });
}

export async function copyPendingProgress(): Promise<void> {
  const uid = getState().session?.uid;
  if (!uid) return;
  const queue = await accessOfflineQueue(uid);
  if (queue) await navigator.clipboard.writeText(JSON.stringify(queue.entries.map(({ id, kind, request }) => ({ id, kind: kind ?? 'progress', ...request })), null, 2));
}

export async function readPendingReview() {
  const { session, data, nodes } = getState();
  if (session?.role !== 'user') return null;
  const queue = await accessOfflineQueue(session.uid);
  const first = queue?.entries[0];
  if (!queue || !first || session.uid !== getState().session?.uid) return null;
  const ops = first.kind === 'edit' ? first.request.ops : null;
  const targetOp = ops?.find((op) => 'uid' in op);
  const target = first.kind !== 'edit' ? first.request.intent.nodeId : targetOp && 'uid' in targetOp ? targetOp.uid : undefined;
  const step = target && data ? data.plan.uidToId[target] : undefined;
  return {
    id: first.id, reason: queue.reason ?? 'conflict', remaining: queue.entries.length,
    step, title: step ? data?.plan.nodes[step]?.title : undefined,
    original: first.original,
    current: first.kind === 'edit' ? data && ops ? editContext(data.document, ops) : null : nodes[first.request.intent.nodeId] ?? null,
    proposed: first.kind === 'edit' ? first.request.ops : first.projection[first.request.intent.nodeId] ?? first.request.intent,
  };
}

export async function discardPendingProgress(id: string): Promise<boolean> {
  const uid = getState().session?.uid;
  if (!uid || running) return false;
  const remove = async (): Promise<boolean> => {
    let removed = false;
    const next = await accessOfflineQueue(uid, (queue) => {
      if (queue?.entries[0]?.id !== id) return queue;
      removed = true;
      const entries = queue.entries.slice(1);
      return entries.length ? { ...queue, entries, review: true } : null;
    });
    if (getState().session?.uid !== uid) return false;
    showQueue(next);
    return removed;
  };
  return navigator.locks ? navigator.locks.request(`action-plan-offline-${uid}`, { ifAvailable: true }, (lock) => lock ? remove() : false) : remove();
}
