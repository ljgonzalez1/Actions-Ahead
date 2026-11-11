import { V8_TIMEOUTS_MS } from './timeouts.ts';
import { HOUR_S, KIB, MINUTE_MS, SECOND_MS } from './units.ts';

/**
 * Working without a connection (v8, section 3 of the specification): the copy of the plan kept on
 * the device, the queue of changes made offline, the six-hour rule, the identity of the device and
 * its own view preferences. Every value here is a tunable of the program (not of an installation),
 * except AUTO_REPLAY_MAX_S, which is an explicit condition of the specification.
 */

/**
 * Longest period without confirmed access (server clock) after which the changes saved offline
 * are still sent automatically: six hours, inclusive (0 ≤ elapsed ≤ 21 600 s). Longer, or not
 * verifiable: the queue goes to review (AP2_OFFLINE_SINCRONIZAR).
 */
export const AUTO_REPLAY_MAX_S = 6 * HOUR_S;

export const OFFLINE_SYNC = {
  /** IndexedDB database of the offline copy, the queue, the anchors and the device preferences */
  dbName: 'action-plan-v8-offline',
  /** Schema of that database (raised with a tested, non-destructive upgrade) */
  dbVersion: 1,
  /** Format of a stored snapshot (the UI reads only formats it knows; an unknown one is kept, not used) */
  snapshotFormat: 1,
  /** Format of a queued command (the server accepts the versions it lists in the hello) */
  commandVersion: 1,
  /** Commands kept per account and plan (the oldest are never dropped: new ones are refused) */
  queueMax: 2000,
  /** Writes of the confirmed copy are grouped (at most one every…) */
  snapshotDebounceMs: 1500,
  /** The start: a bounded check of the network (GET /api/ping), in parallel with the local copy (v7 ping 4 s × 1.3) */
  bootPingTimeoutMs: V8_TIMEOUTS_MS.clientPing,
  /** The start: the session check (GET /api/auth/me) and the configuration (v7 8 s × 1.3, as asking for a change) */
  bootSessionTimeoutMs: V8_TIMEOUTS_MS.clientOpAsk,
  /** The start never waits longer than this for a usable view or an actionable error (v7 20 s × 1.3) */
  bootWatchdogMs: V8_TIMEOUTS_MS.clientBootWatchdog,
  /** A local copy is read within this time or counted as unreadable (a stuck IndexedDB of some browsers) */
  localReadTimeoutMs: 8 * SECOND_MS,
  /** While connected and reconciled, the server's time anchor is refreshed this often */
  anchorRefreshMs: MINUTE_MS,
  /** Waiting for connected changes of the same scope before sending the next queued one */
  connectedWaitMs: 250,
  /** The queue is tried again after a transient failure (doubling up to the maximum) */
  retryMinMs: 2 * SECOND_MS,
  retryMaxMs: 2 * MINUTE_MS,
  /** Lease of the single sender per scope when the browser has no Web Locks */
  leaseMs: 15 * SECOND_MS,
  leaseRenewMs: 5 * SECOND_MS,
  /** Names of the locks (Web Locks API) and of the broadcast channel between tabs */
  lockPrefix: 'action-plan:replay:',
  channel: 'action-plan:offline',
  /** View preferences of the device: grouped writes and the largest record accepted */
  devicePrefsDebounceMs: 800,
  devicePrefsMaxBytes: 64 * KIB,
  /** Once the site is ready, the splash leaves within this long even mid-cycle (AP2_CARGA_RENDER) */
  splashExitMaxMs: 700,
} as const;

/** Devices of an account (AP2_DISPOSITIVO_UUID) */
export const DEVICES = {
  /** Lowercase UUID v4, as crypto.randomUUID() makes it */
  uuidPattern: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  /** Devices one account may register (old installations can be removed from the list) */
  maxPerAccount: 200,
  labelMax: 80,
  /** Requests with «X-Device-Id» resolve the owner once per instance and keep it this long */
  ownerCacheMs: 10 * MINUTE_MS,
  ownerCacheMax: 5000,
  /** Header that carries the device on the requests that use it */
  header: 'x-device-id',
  /** Header with the synchronization epoch a write was prepared on (AP2_OFFLINE_SINCRONIZAR) */
  epochHeader: 'x-sync-epoch',
} as const;
