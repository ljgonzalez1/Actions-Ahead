export const OFFLINE_REPLAY_LIMIT_MS = 6 * 60 * 60 * 1000;
export const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface OfflineAnchor {
  at: number;
  token: string;
  device: string;
  planUid: string;
  epoch: number;
}

export interface OfflineWrite {
  anchor: OfflineAnchor;
  seq: number;
  hash: string;
}

export function withinReplayWindow(confirmedAt: number, serverNow: number): boolean {
  return Number.isSafeInteger(confirmedAt) && Number.isSafeInteger(serverNow) && serverNow >= confirmedAt && serverNow - confirmedAt <= OFFLINE_REPLAY_LIMIT_MS;
}
