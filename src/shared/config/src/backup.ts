import { HOUR_MS, MIB, MINUTE_MS, SECOND_MS } from './units.ts';

/**
 * PostgreSQL backup (AP2_BACKUP_SYNC, AP2_BACKUP_RESTAURAR, AP2_BACKUP_RECLONAR, AP2_BACKUP_ALERTAS,
 * AP2_BACKUP_CORREO, AP2_BACKUP_TOGGLE): the backup worker («node server.mjs backup», its own
 * container) and the administration panel. The connection to the backup database and the three
 * timings that change per installation come from .env (BACKUP_*); everything else is tuned here.
 */
export const BACKUP = {
  /** Idle interval after the last observed commit before a batch is applied (BACKUP_DEBOUNCE_MS) */
  debounceMsDefault: 5 * SECOND_MS,
  debounceMsMin: 100,
  debounceMsMax: 10 * MINUTE_MS,
  /**
   * Anti-starvation cap under sustained load (BACKUP_MAX_WAIT_MS, empty or 0 = off): a batch is
   * applied once the oldest pending change waited this long, even if commits keep arriving. It
   * must be at least the idle interval, so it never changes the behaviour at rest.
   */
  maxWaitMsMax: 24 * HOUR_MS,
  /** Interval between two e-mails about the same stall (BACKUP_ALERT_INTERVAL_H) */
  alertIntervalHDefault: 6,
  alertIntervalHMin: 1,
  alertIntervalHMax: 168,
  /** Connections of the worker to the backup database (and of each API replica, for retention) */
  poolMax: 4,

  /** How often the worker looks for new commits and admin requests */
  pollMs: 500,
  /** How often the worker writes its heartbeat (and renews its lease) */
  heartbeatMs: 5 * SECOND_MS,
  /** A worker without a heartbeat for this long is reported as not running */
  workerStaleMs: 30 * SECOND_MS,
  /** Lease of the worker that applies batches (another worker takes over after it) */
  leaseMs: 30 * SECOND_MS,
  /** File touched on every heartbeat (the container health check reads its age) */
  heartbeatFile: '/tmp/plan-backup.alive',

  /** Source transactions, journal rows and bytes of row images per batch (a transaction is never split) */
  batchMaxTxns: 1000,
  batchMaxRows: 5000,
  batchMaxBytes: 32 * MIB,
  /** Journal rows read at once from the main database */
  journalPageRows: 1000,
  /** Rows per statement when a batch, a clone or a restore writes rows */
  statementRows: 500,
  statementBytes: 8 * MIB,

  /** Retry of a batch that failed for a passing reason (backup unreachable): doubles up to the max */
  retryTransientMinMs: 2 * SECOND_MS,
  retryTransientMaxMs: MINUTE_MS,
  /** Automatic retry of a batch blocked by an incompatibility (the admin can retry at once) */
  retryIncompatibleMs: 5 * MINUTE_MS,
  /** An unreachable backup becomes a stall (panel «blocked», e-mails) after this long */
  unreachableGraceMs: 5 * MINUTE_MS,
  /** A stall resolved this recently is shown as «recovered» */
  recoveredShowMs: 24 * HOUR_MS,

  /** Alerts: how often the queue is looked at, attempts per interval, a «sending» claim given up after */
  alertCheckMs: 15 * SECOND_MS,
  alertMaxAttempts: 5,
  alertSendingStaleMs: 10 * MINUTE_MS,
  /** The sign-in check of the mail server is reused for this long */
  mailVerifyCacheMs: 10 * MINUTE_MS,

  /** Write barrier of a restore: lease renewed while it runs, Retry-After given to clients, cache of each replica */
  barrierLeaseMs: 30 * SECOND_MS,
  barrierRetryAfterS: 30,
  barrierCacheMs: SECOND_MS,
  /** Lock wait of the DDL of the capture (installing or removing triggers) and attempts */
  captureLockTimeoutMs: 2 * SECOND_MS,
  captureAttempts: 10,
  /** Lock wait of the switch of a restore (it waits for the queries running on the tables) */
  switchLockTimeoutMs: 30 * SECOND_MS,
  switchAttempts: 3,

  /** Characters of a key value shown in the panel (the rest is hidden) */
  recordPreviewChars: 8,
  /** Incidents and tasks listed in the panel */
  historyRows: 10,

  /** Schemas: live copy and staging of the backup database; candidate and return point of a restore in the main database */
  schemas: {
    live: 'plan_backup',
    staging: 'plan_backup_staging',
    candidate: 'plan_restore_candidate',
    returnPoint: 'plan_restore_return',
  },
  /**
   * Advisory locks (two-key form, first key «PLN8»): `order` serializes the commit sequence of the
   * capture, `barrier` is held exclusively by a restore while every other session needs it shared to
   * commit a write.
   */
  lockKeys: { space: 0x504c4e38, order: 1, barrier: 2 },
  /** SQLSTATE raised by the capture when a write tries to commit during a restore */
  maintenanceSqlState: 'PM503',
} as const;
