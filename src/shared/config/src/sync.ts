import { V8_TIMEOUTS_MS } from './timeouts.ts';
import { DAY_MS, MINUTE_MS, SECOND_MS } from './units.ts';

/**
 * Changes, acknowledgements and synchronization between the devices of an account.
 *
 * Nothing is changed while offline: every change waits for the server's acknowledgement and is
 * applied only when it arrives. A change that is not acknowledged in time is reported as failed
 * and is not applied (the server discards it too: it never commits after the deadline).
 * The values below are defaults; ACK_MINOR_MS, ACK_MAJOR_MS and SYNC_INTERVAL_S in .env replace them.
 */
export const ACK = {
  /** Small changes: checking a step, editing a field, moving a line, a tab… (v7 2 s × 1.3 = 2.6 s) */
  minorMs: V8_TIMEOUTS_MS.ackMinor,
  /** Large changes: replacing the plan with a YAML, restoring a backup, deleting many things (v7 30 s × 1.3 = 39 s) */
  majorMs: V8_TIMEOUTS_MS.ackMajor,
  /** The server stops this long before the client gives up (network round trip) */
  serverMarginMs: 400,
  /** Bounds accepted from .env */
  minMs: 500,
  maxMs: 5 * MINUTE_MS,
} as const;

export const SYNC = {
  /** The client asks for changes made elsewhere at least this often */
  intervalMs: 30 * SECOND_MS,
  /** Bounds accepted from .env (the check must happen at least once a minute) */
  intervalMinMs: 5 * SECOND_MS,
  intervalMaxMs: MINUTE_MS,
  /** Changes kept per account to answer «what changed since…» (older ones force a full reload) */
  keepPerUser: 500,
  keepMs: 30 * DAY_MS,
  /** Most changes sent in one answer (more: the client reloads everything) */
  maxPerAnswer: 200,
  /** How often old changes are pruned */
  pruneEveryMs: 10 * MINUTE_MS,
} as const;

/**
 * Changes that can be asked about (APP_TIMEOUT_BACKEND / _FRONTEND / _ROLLBACK). Every change sends
 * an identifier of its own («X-Op-Id»). The API keeps the result of each one, so:
 *  · a change still running after `earlyReplyMs` is answered «in progress» (202), before the
 *    gateway's idle read of 13 s cuts the request (GATEWAY_PROXY_TIMEOUT), and carries on;
 *  · the browser asks for its result every `pollMs` until its confirmation time plus `pollWindowMs`
 *    have passed, also when the answer was lost (a 504 of a proxy, a cut connection);
 *  · the API gives a change its confirmation time (ACK) plus `flexMs` before it fails it: it is then
 *    rolled back and never applied later;
 *  · a retry with the same identifier never applies a change twice (it gets the result kept);
 *  · when the window ends without a result, the browser gives the change up: if it was applied
 *    meanwhile, the API says so (the confirmation is recovered, nothing is undone); if not, it is
 *    marked as given up and is never applied (rolled back only then).
 * OPS_EARLY_REPLY_MS, OPS_FLEX_MS, OPS_POLL_MS and OPS_POLL_WINDOW_MS in .env replace these values.
 */
export const OPS = {
  /** v7 8 s × 1.3 = 10.4 s: still below the gateway's idle read of 13 s (GATEWAY_PROXY_TIMEOUT) */
  earlyReplyMs: V8_TIMEOUTS_MS.opsEarlyReply,
  /** v7 10 s × 1.3 = 13 s */
  flexMs: V8_TIMEOUTS_MS.opsFlex,
  /** An interval, not a timeout: unchanged (1 s) */
  pollMs: SECOND_MS,
  /** v7 10 s × 1.3 = 13 s (at least flexMs) */
  pollWindowMs: V8_TIMEOUTS_MS.opsPollWindow,
  /** The browser asks for the result of a change, or gives it up, waiting this long for each answer (v7 8 s × 1.3 = 10.4 s) */
  askTimeoutMs: V8_TIMEOUTS_MS.clientOpAsk,
  /** PostgreSQL lock_timeout while a change is given up (v7 5 s × 1.3 = 6.5 s, below askTimeoutMs) */
  abandonLockMs: V8_TIMEOUTS_MS.dbAbandonLock,
  /** Bounds accepted from .env */
  minMs: 200,
  maxMs: 5 * MINUTE_MS,
  /** Results kept (asked about only during the window: a day is plenty) */
  keepMs: DAY_MS,
  /** A result larger than this is not kept (the browser reloads the plan instead) */
  resultMaxBytes: 4 * 1024 * 1024,
  /** Identifiers sent by the browser */
  idPattern: /^[A-Za-z0-9-]{8,64}$/,
} as const;

/**
 * Connection with the server (APP_PING_CONEXION, APP_AVISO_CONEXION): a very light request
 * (GET /api/ping, 204, no database) every `pingMs` while the app is open. Without any answer of the
 * server for `lostAfterMs`, the app says «Lost connection with the server»; with the first answer
 * after that, «Connection with the server recovered» (for `recoveredShowMs`), and it brings itself
 * up to date (changes made elsewhere and the result of changes it did not hear about).
 */
export const CONNECTION = {
  pingMs: 5 * SECOND_MS,
  /** v7 4 s × 1.3 = 5.2 s */
  pingTimeoutMs: V8_TIMEOUTS_MS.clientPing,
  lostAfterMs: 30 * SECOND_MS,
  recoveredShowMs: 5 * SECOND_MS,
  /** Hidden tab: one ping every so often is enough */
  hiddenPingMs: 30 * SECOND_MS,
} as const;
