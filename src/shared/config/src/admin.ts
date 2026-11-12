import { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from './units.ts';

/**
 * Administration: requests for accounts, activity log, IP table and database trimming.
 */

/** Activity log shown to the administrator (text only, newest first) */
/**
 * The rolling activity log (AP2_LOG_RODANTE), one table for everybody: each account keeps its latest
 * `userKeep` actions (its own history); the administration (the administrator, the server and the
 * attempts without an account) keeps its latest `adminKeep`; the administrator sees those together
 * with the latest `adminPerUser` of every account. These are the defaults of ACTIVITY_LOG_USER_MAX,
 * ACTIVITY_LOG_ADMIN_MAX and ACTIVITY_LOG_ADMIN_PER_USER (.env).
 */
export const AUDIT_LOG = {
  userKeep: 700,
  adminKeep: 1000,
  adminPerUser: 200,
  /** Bounds of the values of .env */
  keepMin: 10,
  keepMax: 100_000,
  /** The administrator's log never sends more than this many entries at once (the newest) */
  viewMax: 50_000,
  detailMax: 300,
  pruneEveryMs: 5 * MINUTE_MS,
} as const;

/** Requests per IP address (counted in memory and written in batches by every API instance) */
export const IP_STATS = {
  flushEveryMs: 15 * SECOND_MS,
  /** Rows shown in the administration */
  listMax: 1000,
  /** Addresses not seen for this long are deleted */
  keepMs: 180 * DAY_MS,
  /** Accounts remembered per address */
  usersPerIp: 20,
  /** Addresses kept in memory between two writes (more are written at once) */
  memoryMax: 5000,
} as const;

/** Account requests (the registration form) */
export const REGISTRATION = {
  /** Requests waiting for approval (more are refused until the administrator answers) */
  pendingMax: 200,
  /** Requests per IP address and hour */
  perIpPerHour: 5,
} as const;

/** Database trimming (administration → Database) */
export const TRIM = {
  /** A preview can be applied for this long */
  previewTtlMs: 15 * MINUTE_MS,
  /** Push subscriptions that failed this many times in a row are removed */
  pushFailures: 5,
  /** Reminder marks older than this are removed */
  notificationsKeepMs: 60 * DAY_MS,
  /** Expired or used password resets and revoked tokens older than this are removed */
  credentialsKeepMs: 7 * DAY_MS,
  /** Items listed per category in the preview */
  sampleMax: 20,
} as const;

/** Interval of the background maintenance of every API instance */
export const MAINTENANCE_EVERY_MS = HOUR_MS;
