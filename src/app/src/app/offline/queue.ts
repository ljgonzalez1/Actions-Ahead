import { ATTACHMENT_KINDS, OFFLINE_SYNC } from '@plan/config';
import { applyOps, evaluatePlan, planIntent, type Intent, type NodeRecord, type VersionedRecord } from '@plan/core';
import { planEdit, type EditOp } from '@plan/core/edit';
import { commandTargets, offlineEditSupport, type OfflineCommand, type OfflineUpload } from '@plan/core/offline';
import { newOpId } from '../ops.ts';
import { compile, linesByKey, reproject, setProjector, type ConfirmedPlan, type Projector } from '../plan.ts';
import { getState, update } from '../store.ts';
import type { PlanData } from '../types.ts';
import { markDom } from './snapshot.ts';
import { scopeKey, vault, VaultError, type QueueEntry, type ReviewReason } from './vault.ts';

/**
 * The changes made without a connection (REQ_OFFLINE_QUEUE). Each one is checked here with the same
 * engine as the server, written to IndexedDB (with its identifier, account, plan, device, target,
 * base revision and epoch, format version and order) and only THEN shown, as a local change on top
 * of the confirmed copy. A write that fails (the device is full) throws: the editor stays open and
 * the person is told the change is still a draft. The queue survives reloads and closing the app,
 * and every tab of the same profile sees the same queue (a broadcast tells the others to read it).
 *
 * The queue of the open account and plan is mirrored in memory (`entries`, FIFO); the replay
 * (replay.ts) is the only one that removes entries, after the server confirmed them.
 */

export interface QueueScope {
  accountUid: string;
  planUid: string;
  deviceUuid: string;
}

let scope: QueueScope | null = null;
let entries: QueueEntry[] = [];
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;
/** Order of the next command (monotonic per scope, across reloads: the largest stored + 1) */
let nextOrder = 1;

export const activeScope = (): QueueScope | null => scope;
export const queueEntries = (): readonly QueueEntry[] => entries;
export const pendingCount = (): number => entries.length;

export function onQueueChange(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function publish(): void {
  markDom('offlinePending', String(entries.length));
  const s = getState();
  const conflict = entries.find((e) => e.status === 'conflict');
  const review = entries.find((e) => e.status === 'review');
  const queue = conflict ? 'conflict' : review ? 'review' : s.offline.queue === 'conflict' || s.offline.queue === 'review' ? 'idle' : s.offline.queue;
  update({ offline: { ...s.offline, pending: entries.length, queue, review: review?.review ?? (queue === 'review' ? s.offline.review : null) } });
  reproject();
  for (const l of listeners) l();
}

/** Reads the queue of the scope again (another tab changed it, or the scope opened) */
export async function reloadQueue(): Promise<void> {
  const sc = scope;
  if (!sc) return;
  const list = await (await vault()).listQueue(scopeKey(sc.accountUid, sc.planUid)).catch(() => entries);
  if (scope !== sc) return;
  entries = [...list].sort((a, b) => a.order - b.order);
  nextOrder = Math.max(nextOrder, (entries[entries.length - 1]?.order ?? 0) + 1);
  publish();
}

function broadcast(): void {
  try {
    channel?.postMessage({ type: 'queue', scope: scope ? scopeKey(scope.accountUid, scope.planUid) : null });
  } catch {
    /* closed */
  }
}

/** Opens the queue of an account and plan on this device (its projection is drawn from now on) */
export async function openQueue(next: QueueScope): Promise<void> {
  scope = next;
  entries = [];
  nextOrder = 1;
  setProjector(projectPending);
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(OFFLINE_SYNC.channel);
    channel.onmessage = (ev: MessageEvent<{ type?: string; scope?: string | null }>) => {
      if (ev.data?.type === 'queue' && scope && ev.data.scope === scopeKey(scope.accountUid, scope.planUid)) void reloadQueue();
    };
  }
  await reloadQueue();
}

/** Closes it (signing out, another account): nothing of it stays on the screen */
export function closeQueue(): void {
  scope = null;
  entries = [];
  setProjector(null);
  publish();
}

/** Why a change cannot be saved offline (it needs the connection) */
export type QueueRefusal = 'unsupported' | 'no-copy' | 'invalid' | 'full' | 'quota' | 'storage';

export class QueueError extends Error {
  override name = 'QueueError';
  constructor(
    public readonly reason: QueueRefusal,
    message: string,
  ) {
    super(message);
  }
}

/** The fields of a step before an edit (kept with the command: the comparison of a conflict) */
function fieldsBefore(data: PlanData, ops: readonly EditOp[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const op of ops) {
    if (op.op !== 'step.update') continue;
    const step = data.document.lines.flatMap((l) => l.steps).find((st) => st.uid === op.uid) as unknown as Record<string, unknown> | undefined;
    for (const k of Object.keys(op.set)) out[`${op.uid}.${k}`] = step ? (step[k] ?? null) : null;
  }
  return out;
}

function recordBefore(nodes: Record<string, VersionedRecord>, uid: string): Record<string, unknown> {
  const r = nodes[uid];
  return { [`${uid}.checked`]: r?.checked ?? false, [`${uid}.choice`]: r?.choice ?? null, [`${uid}.value`]: r?.value ?? null, [`${uid}.failedAck`]: r?.failedAck ?? null, [`${uid}.checklist`]: r?.checklist ?? [] };
}

/** What the command would do on what the screen shows now (the same checks as the server) */
function checkLocally(cmd: OfflineCommand): void {
  const s = getState();
  if (!s.data) throw new QueueError('no-copy', 'There is no copy of the plan on this device');
  if (cmd.kind === 'edit') {
    const support = offlineEditSupport(cmd.ops);
    if (!support.ok) throw new QueueError('unsupported', `This change needs the connection (${support.reason})`);
    const r = planEdit(s.data.document, cmd.ops, { previous: s.data.definition, maxSteps: Number.POSITIVE_INFINITY, now: new Date(s.nowMs) });
    if (!r.ok) throw new QueueError('invalid', 'The change leaves the plan inconsistent');
    return;
  }
  const plan = s.data.plan;
  if (cmd.kind === 'upload') {
    // The step or line exists in the copy, and the file still fits next to the ones it has and the ones waiting
    const exists = cmd.ownerKind === 'line' ? plan.lanes.some((l) => l.uid === cmd.owner) : !!plan.uidToId[cmd.owner];
    if (!exists) throw new QueueError('invalid', 'The step or line does not exist');
    const have = s.attachments.filter((a) => a.owner === cmd.owner && a.kind === cmd.fileKind).length + pendingUploads(cmd.owner).filter((u) => u.fileKind === cmd.fileKind).length;
    if (have >= ATTACHMENT_KINDS[cmd.fileKind].maxPerOwner) throw new QueueError('invalid', 'No room for another file of this kind');
    return;
  }
  const key = plan.uidToId[cmd.intent.nodeId];
  if (!key) throw new QueueError('invalid', 'The step does not exist');
}

/** What is known before an upload: how many files of its kind the step or line had */
function filesBefore(cmd: OfflineUpload): Record<string, unknown> {
  return { [`${cmd.owner}.files`]: getState().attachments.filter((a) => a.owner === cmd.owner && a.kind === cmd.fileKind).length };
}

/**
 * Saves a command made offline. It is written to the device first; only then is it drawn (and
 * counted as pending). Throws a QueueError when it cannot be kept (the caller keeps the form).
 */
export async function enqueue(cmd: OfflineCommand, opts: { opId?: string; uncertain?: boolean; replaces?: string | null; epoch?: string | null } = {}): Promise<QueueEntry> {
  const sc = scope;
  const s = getState();
  if (!sc || !s.meta || !s.data) throw new QueueError('no-copy', 'There is no copy of the plan on this device');
  checkLocally(cmd);
  const before = cmd.kind === 'edit' ? fieldsBefore(s.data, cmd.ops) : cmd.kind === 'upload' ? filesBefore(cmd) : recordBefore(s.nodes, cmd.intent.nodeId);
  const entry: QueueEntry = {
    opId: opts.opId ?? newOpId(),
    scope: scopeKey(sc.accountUid, sc.planUid),
    accountUid: sc.accountUid,
    planUid: sc.planUid,
    deviceUuid: sc.deviceUuid,
    order: nextOrder++,
    commandVersion: OFFLINE_SYNC.commandVersion,
    command: cmd,
    targets: commandTargets(cmd),
    baseRev: s.meta.rev,
    baseHead: s.head ? { ...s.head } : null,
    baseEpoch: opts.epoch ?? null,
    createdAt: new Date().toISOString(),
    status: 'pending',
    attempts: opts.uncertain ? 1 : 0,
    uncertain: opts.uncertain ?? false,
    previousOpIds: [],
    conflict: null,
    review: null,
    replaces: opts.replaces ?? null,
    before,
  };
  try {
    await (await vault()).addCommand(entry);
  } catch (e) {
    nextOrder--;
    if (e instanceof VaultError) throw new QueueError(e.kind === 'quota' ? 'quota' : e.kind === 'full' ? 'full' : 'storage', e.message);
    throw new QueueError('storage', e instanceof Error ? e.message : String(e));
  }
  if (scope !== sc) return entry;
  entries = [...entries, entry];
  broadcast();
  publish();
  return entry;
}

/** Writes changes of entries (status, conflict, a new identifier…) and draws them */
export async function saveEntries(changedEntries: QueueEntry[]): Promise<void> {
  if (!changedEntries.length) return;
  const v = await vault();
  await v.commit({ put: changedEntries });
  const byId = new Map(changedEntries.map((e) => [e.opId, e]));
  entries = entries.map((e) => byId.get(e.opId) ?? e);
  broadcast();
  publish();
}

/** Removes entries from the mirror after their removal was committed in the vault (replay.ts) */
export function dropFromMirror(opIds: readonly string[]): void {
  const gone = new Set(opIds);
  entries = entries.filter((e) => !gone.has(e.opId));
  broadcast();
  publish();
}

/** Discards entries (the person confirmed it): removed from the device for good */
export async function discardEntries(opIds: readonly string[]): Promise<void> {
  await (await vault()).commit({ remove: [...opIds] });
  dropFromMirror(opIds);
}

/** Every entry to review, with the reason the server or the checks gave */
export async function markReview(reason: ReviewReason): Promise<void> {
  await saveEntries(entries.filter((e) => e.status !== 'review' || e.review !== reason).map((e) => ({ ...e, status: 'review' as const, review: reason })));
}

/** The files waiting on this device to be uploaded to a step or a line, in their order */
export function pendingUploads(owner: string): Array<OfflineUpload & { opId: string; status: QueueEntry['status'] }> {
  return entries.flatMap((e) => (e.command.kind === 'upload' && e.command.owner === owner ? [{ ...e.command, opId: e.opId, status: e.status }] : []));
}

/* ───────────── The projection: confirmed copy + pending changes ───────────── */

function intentNodeKey(data: PlanData, intent: Intent): string | null {
  return data.plan.uidToId[intent.nodeId] ?? null;
}

/**
 * The plan drawn on the screen: the confirmed copy with every pending command applied in order
 * (edits with the editor's own function, progress with the engine), each change marked as local.
 * A command that no longer applies to a newer confirmed copy is skipped here (its conflict shows
 * when it is sent).
 */
export const projectPending: Projector = (c: ConfirmedPlan, nowMs: number) => {
  if (!entries.length || !c.data) return null;
  let data: PlanData = c.data;
  let nodes: Record<string, VersionedRecord> = c.response.nodes;
  const localUids: Record<string, true> = {};
  const now = new Date(nowMs);
  for (const e of entries) {
    const cmd = e.command;
    if (cmd.kind === 'edit') {
      const r = planEdit(data.document, cmd.ops, { previous: data.definition, maxSteps: Number.POSITIVE_INFINITY, now });
      if (!r.ok || !r.load?.document) continue;
      const next = compile(r.load.document, data.issues);
      if (!next) continue;
      data = next;
    } else if (cmd.kind === 'intent') {
      const key = intentNodeKey(data, cmd.intent);
      if (!key) continue;
      const byKey: Record<string, NodeRecord> = {};
      for (const [uid, rec] of Object.entries(nodes)) {
        const k = data.plan.uidToId[uid];
        if (k) byKey[k] = rec;
      }
      const ev = evaluatePlan(data.plan, byKey, now, linesByKey(data.plan, getState().lines));
      const res = planIntent(data.plan, ev, { ...cmd.intent, nodeId: key } as Intent);
      if (res.rejected || !res.ops.length) continue;
      const next = applyOps(byKey, res.ops, e.createdAt);
      nodes = { ...nodes };
      for (const op of res.ops) {
        const node = data.plan.nodes[op.nodeId];
        const rec = next[op.nodeId];
        // The version stays the confirmed one: the next change made here is based on it too
        if (node && rec) nodes[node.uid] = { ...rec, version: c.response.nodes[node.uid]?.version ?? 0 };
      }
    }
    for (const t of e.targets) localUids[t] = true;
  }
  return { data, nodes, localUids };
};

/** Tests: start again */
export function resetQueueForTests(): void {
  scope = null;
  entries = [];
  nextOrder = 1;
  listeners.clear();
  try {
    channel?.close();
  } catch {
    /* closed */
  }
  channel = null;
  setProjector(null);
}
