import { AUTO_REPLAY_MAX_S, SECOND_MS } from '@plan/config';
import type { DevicePrefs } from './devicePrefs.ts';

/**
 * HTTP contract of the devices and of the reconciliation of offline changes (v0.8.3). Documented in
 * docs/v0.8.3/contracts/offline.md; the server side is backend/src/http/routes/{devices,sync}.ts.
 */

/** A device (installation or browser profile) registered by an account (AP2_DISPOSITIVO_UUID) */
export interface DeviceInfo {
  uuid: string;
  label: string | null;
  /** Kind of screen it said it was («phone», «desktop»…) */
  platform: string | null;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface DeviceRegisterResponse {
  device: DeviceInfo;
  /** Whether this request created the row (false: it existed already) */
  created: boolean;
  /** Synchronization epoch of the instance (changes prepared on another epoch go to review) */
  epoch: string;
}

export interface DevicesResponse {
  devices: DeviceInfo[];
}

/** The view preferences of a device for a plan; version 0: none stored yet */
export interface DevicePrefsRecord {
  version: number;
  data: DevicePrefs;
  updatedAt: string | null;
}

export interface DevicePrefsResponse {
  prefs: DevicePrefsRecord;
}

/**
 * What the server says of the anchor a client presents (the last confirmed access):
 *  fresh: verified and within the six hours · stale: verified, older than six hours ·
 *  missing: no anchor · invalid: not made by this server (signature) · scope: another account,
 *  device or plan · epoch: made before a restore (another generation of the data) · clock: the
 *  anchor is in the future of the server (an inconsistent clock).
 */
export type AnchorVerdict = 'fresh' | 'stale' | 'missing' | 'invalid' | 'scope' | 'epoch' | 'clock';

export interface SyncHelloResponse {
  /** UTC time of the server (the decision of the six hours uses this clock only) */
  serverTime: string;
  serverTimeMs: number;
  epoch: string;
  account: string;
  plan: { uid: string; rev: number; seq: number; hash: string };
  device: { uuid: string };
  compatible: { commandVersions: number[]; formatVersion: string; ready: boolean };
  /** The verdict on the anchor presented, and the time elapsed since it (server clock) */
  anchor: { verdict: AnchorVerdict; elapsedMs: number | null; confirmedAt: string | null };
  /** A new anchor for now: the client keeps it only once its queue is reconciled */
  next: AnchorToken;
}

/** A confirmed point of access, signed by the server (opaque for the client except these fields) */
export interface AnchorToken {
  token: string;
  serverTime: string;
  rev: number;
  epoch: string;
}

/** The six-hour rule: 0 ≤ elapsed ≤ 21 600 s, inclusive at both ends (server clock) */
export function withinReplayWindow(elapsedMs: number | null | undefined): boolean {
  return typeof elapsedMs === 'number' && Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs <= AUTO_REPLAY_MAX_S * SECOND_MS;
}
