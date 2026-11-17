import type { AnchorToken } from '@plan/core/offline';
import { scopeKey, vault, type AnchorRecord } from './vault.ts';

/**
 * The anchor of the six-hour rule on this device (section 3, «Clock of the disconnection»):
 *  · while the device has authenticated access and nothing waits in its queue, it keeps the last
 *    point the server confirmed (server time, account, plan, device, revision, epoch, signed);
 *  · when it loses access or saves its first change offline, that point is frozen as the start of
 *    the episode (conservative: it may be earlier than the real cut, never later). Later pings, a
 *    failed attempt, new changes or a brief reconnection do not move it;
 *  · on reconnection the frozen point is presented to the server, which decides with its own clock;
 *  · only once the queue is empty (sent, or resolved by the person) is a new point kept.
 */

export interface AnchorScope {
  accountUid: string;
  planUid: string;
  deviceUuid: string;
}

export async function readAnchor(sc: AnchorScope): Promise<AnchorRecord | null> {
  const rec = await (await vault()).readAnchor(scopeKey(sc.accountUid, sc.planUid)).catch(() => null);
  // An anchor of another device (copied storage) never counts
  return rec && rec.deviceUuid === sc.deviceUuid && rec.accountUid === sc.accountUid ? rec : null;
}

/** The token to present on reconnection: the frozen start of the episode, else the last point */
export async function episodeToken(sc: AnchorScope): Promise<string | null> {
  const rec = await readAnchor(sc);
  return rec?.episode?.token ?? rec?.token ?? null;
}

/** Freezes the start of the episode (idempotent: an episode already frozen is never moved) */
export async function freezeEpisode(sc: AnchorScope): Promise<void> {
  const rec = await readAnchor(sc);
  if (!rec || rec.episode) return;
  await (await vault()).writeAnchor({ ...rec, episode: { token: rec.token, serverTime: rec.serverTime } }).catch(() => undefined);
}

/** A newly confirmed point (only when reconciled: the caller checks the queue is empty) */
export async function keepConfirmedAnchor(sc: AnchorScope, next: AnchorToken): Promise<AnchorRecord> {
  const rec: AnchorRecord = {
    scope: scopeKey(sc.accountUid, sc.planUid),
    accountUid: sc.accountUid,
    planUid: sc.planUid,
    deviceUuid: sc.deviceUuid,
    token: next.token,
    serverTime: next.serverTime,
    rev: next.rev,
    epoch: next.epoch,
    savedAt: new Date().toISOString(),
    episode: null,
  };
  await (await vault()).writeAnchor(rec);
  return rec;
}
