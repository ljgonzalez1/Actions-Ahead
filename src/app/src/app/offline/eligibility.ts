import type { Change } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { touchedByEdit, withinReplayWindow, type SyncHelloResponse } from '@plan/core/offline';
import type { QueueEntry, ReviewReason } from './vault.ts';

/**
 * Pure decisions of the reconciliation (section 3, «Connected priority and protocol»): whether a
 * queue may be replayed automatically, and on which base each command is sent. Nothing here reads
 * a clock or the network; the server's hello brings its time and its verdict on the anchor.
 */

export interface ReplayContext {
  accountUid: string;
  planUid: string;
  deviceUuid: string;
}

export type Eligibility = { ok: true; elapsedMs: number } | { ok: false; reason: ReviewReason; elapsedMs: number | null } | { ok: false; wait: true };

/**
 * Automatic replay only when everything matches: account, plan, device, the server is ready, every
 * command version is accepted, every command belongs to this scope and epoch, and the anchor was
 * verified by the server within six hours inclusive (0 ≤ elapsed ≤ 21 600 s, its own clock).
 */
export function decideReplay(hello: SyncHelloResponse, entries: readonly QueueEntry[], ctx: ReplayContext): Eligibility {
  if (hello.account !== ctx.accountUid) return { ok: false, reason: 'account', elapsedMs: null };
  if (hello.device.uuid !== ctx.deviceUuid) return { ok: false, reason: 'device', elapsedMs: null };
  if (hello.plan.uid !== ctx.planUid) return { ok: false, reason: 'plan', elapsedMs: null };
  // The deployment has not finished its migrations: wait (never write on a schema in change)
  if (!hello.compatible.ready) return { ok: false, wait: true };
  for (const e of entries) {
    if (e.accountUid !== ctx.accountUid || e.planUid !== ctx.planUid) return { ok: false, reason: 'scope', elapsedMs: null };
    if (e.deviceUuid !== ctx.deviceUuid) return { ok: false, reason: 'device', elapsedMs: null };
    if (!hello.compatible.commandVersions.includes(e.commandVersion)) return { ok: false, reason: 'version', elapsedMs: null };
    // A command without a known epoch cannot prove it belongs to this generation of the data
    if (e.baseEpoch !== hello.epoch) return { ok: false, reason: 'epoch', elapsedMs: null };
  }
  const a = hello.anchor;
  switch (a.verdict) {
    case 'missing':
      return { ok: false, reason: 'missing-anchor', elapsedMs: null };
    case 'invalid':
      return { ok: false, reason: 'invalid-anchor', elapsedMs: null };
    case 'scope':
      return { ok: false, reason: 'scope', elapsedMs: null };
    case 'epoch':
      return { ok: false, reason: 'epoch', elapsedMs: null };
    case 'clock':
      return { ok: false, reason: 'clock', elapsedMs: a.elapsedMs };
    case 'stale':
      return { ok: false, reason: 'stale', elapsedMs: a.elapsedMs };
    case 'fresh':
      // The rule is checked again here (never trust a verdict without its number)
      return withinReplayWindow(a.elapsedMs) && a.elapsedMs !== null ? { ok: true, elapsedMs: a.elapsedMs } : { ok: false, reason: 'stale', elapsedMs: a.elapsedMs };
  }
}

/** What this device itself applied while replaying (so its own changes never look like someone else's) */
export interface OwnChanges {
  /** Revisions of the plan made by replayed edits */
  revs: number[];
  /** Versions of step records raised by replayed progress: uid → [from, to] pairs */
  versions: Record<string, Array<[number, number]>>;
}

export const noOwnChanges = (): OwnChanges => ({ revs: [], versions: {} });

/**
 * The revision an edit is sent on. It was made on `baseRev`; when everything the server applied
 * since then is either this device's own replayed changes or other changes that touch nothing the
 * edit touches (checked with the change log), it is sent on the current revision. Otherwise it is
 * sent on its original base and the server decides (a conflict when the same thing changed).
 * `log`: the plan changes after the base (null when the log cannot tell: it was pruned or reset).
 */
export function editBase(entry: Pick<QueueEntry, 'baseRev'>, ops: readonly EditOp[], currentRev: number, own: OwnChanges, log: readonly Change[] | null): number {
  if (currentRev <= entry.baseRev) return entry.baseRev;
  const between: number[] = [];
  for (let r = entry.baseRev + 1; r <= currentRev; r++) between.push(r);
  const ownRevs = new Set(own.revs);
  if (between.every((r) => ownRevs.has(r))) return currentRev;
  if (!log) return entry.baseRev;
  const mine = touchedByEdit(ops);
  const seen = new Set<number>();
  for (const c of log) {
    if (c.kind !== 'plan') continue;
    if (c.rev <= entry.baseRev || c.rev > currentRev) continue;
    seen.add(c.rev);
    if (ownRevs.has(c.rev)) continue;
    // A whole plan replaced (an upload, a restore): its changes cannot be compared
    if (!c.ops) return entry.baseRev;
    for (const u of touchedByEdit(c.ops)) if (mine.has(u)) return entry.baseRev;
  }
  // Every revision in between must be accounted for (own or compared)
  return between.every((r) => ownRevs.has(r) || seen.has(r)) ? currentRev : entry.baseRev;
}

/**
 * The version a progress command is sent with. Made offline on the confirmed version `v` of the
 * step; when this device's own replayed progress raised that step from `v` to `w`, it continues
 * from `w` (repeatedly); a change by anyone else is never skipped (the server says conflict).
 */
export function intentVersion(uid: string, version: number, own: OwnChanges): number {
  let v = version;
  const chain = own.versions[uid] ?? [];
  for (let guard = 0; guard < chain.length + 1; guard++) {
    const next = chain.find(([from]) => from === v);
    if (!next) break;
    v = next[1];
  }
  return v;
}
