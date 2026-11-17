import { MAIL_WAIT } from './timeouts.ts';
import { DAY_MS, HOUR_MS, MIB, MINUTE_MS, SECOND_MS } from './units.ts';

/**
 * Services: the object catalog of the file storage (S3), avatars, the mail settings of the
 * administration panel, the durable mail outbox and the password recovery. Deployment values
 * (the S3 endpoint, the key that encrypts stored secrets) live in .env; the SMTP server is
 * configured from the administration panel (REQ_MAIL_PANEL), never from .env.
 */

/**
 * Object keys (REQ_S3_KEYS_USER): «users/{userUid}/{folder}/{sha256}-{timestamp}.{ext}». The
 * timestamp is the UTC creation time with millisecond precision, «YYYYMMDDTHHmmssSSSZ» (for example
 * 20261109T214531123Z): it sorts as text, has no characters that need escaping and never repeats
 * for one user, hash and folder (a collision takes the next millisecond, see reserveAttempts).
 */
export const STORAGE_KEYS = {
  folders: { document: 'documents', thumbnail: 'thumbnails', avatar: 'avatars' },
  /** Timestamps tried for one object before the upload gives up (each one millisecond later) */
  reserveAttempts: 8,
  /** Uploads retried with a new timestamp when the store says the key already exists (If-None-Match) */
  publishAttempts: 3,
} as const;

/** Requests to the object store: limited retries with exponential backoff and jitter (REQ_S3_RECOVER) */
export const STORAGE_RETRY = {
  /** Retries of a transient failure (5xx, 429, timeout, network) after the first try */
  retries: 2,
  /** Base of the exponential backoff (the n-th retry waits a random time up to base × 2^n) */
  baseDelayMs: 250,
  /** Longest wait between two tries */
  maxDelayMs: 4 * SECOND_MS,
  /**
   * Transfers get the request timeout (S3_TIMEOUT_S) plus the time their bytes need at this slow
   * bandwidth, so a large file on a slow link is never cut as a «timeout» (at most maxTransferMs)
   */
  slowBytesPerSecond: 256 * 1024,
  maxTransferMs: 10 * 60 * SECOND_MS,
} as const;

/** The catalog of stored objects and their references (REQ_S3_REFERENCES, REQ_S3_TRIM) */
export const STORAGE_CATALOG = {
  /** A reservation older than this whose upload was never confirmed is an incomplete upload */
  pendingGraceMs: HOUR_MS,
  /** Objects found in the store but not in the catalog are only purge candidates after this long */
  strayGraceMs: HOUR_MS,
  /** Every API instance reconciles the catalog this often (idempotent; the work is shared by row locks) */
  reconcileEveryMs: 15 * MINUTE_MS,
  /** Pending deletions are retried this often, with this many tries at most */
  deletionRetryEveryMs: 5 * MINUTE_MS,
  deletionAttemptsMax: 10,
  /** A purge preview can be confirmed for this long */
  purgePreviewTtlMs: 15 * MINUTE_MS,
  /** Candidates listed in a preview (the rest are counted) */
  purgeListMax: 500,
  /** Objects handled by one purge */
  purgeBatchMax: 5000,
  /** Entries of the deletion log shown in the panel */
  logListMax: 200,
  /** Finished entries of the deletion log are kept this long */
  logKeepMs: 90 * DAY_MS,
} as const;

/**
 * Avatars (REQ_AVATAR_UPLOAD): the server decodes the picture (any of `formats`, checked by its
 * content, never by its name), rotates it as it was taken, crops the square chosen in the preview,
 * scales it to sizePx and writes a compact WebP without metadata.
 */
export const AVATAR = {
  /** Largest picture accepted before decoding it */
  maxInputBytes: 20 * MIB,
  /** Decoded width × height accepted at most (protection against decompression bombs) */
  maxInputPixels: 50_000_000,
  /** The shorter side must have at least this many pixels */
  minSidePx: 64,
  /** Side of the stored square */
  sizePx: 512,
  /** WebP quality of the stored square (compact: a profile picture, not a document) */
  quality: 82,
  /** Formats accepted (sharp names), recognised by the content of the file */
  formats: ['jpeg', 'png', 'webp', 'gif', 'heif', 'avif', 'tiff'] as const,
  /** What the file pickers offer */
  accept: 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif,image/tiff',
  /** Smallest crop side, as a fraction of the shorter side of the picture */
  minCropFraction: 0.1,
  /** A picture uploaded with a request for an account must be used by the request within this long */
  registrationTokenTtlMs: 2 * HOUR_MS,
  /** Pictures for requests per IP address and hour */
  registrationUploadsPerHour: 10,
  /** Avatar changes per account and minute (refused pictures count too: a person may try a few) */
  changesPerMinute: 20,
} as const;

/** Mail settings of the administration panel (REQ_MAIL_PANEL, REQ_MAIL_VERIFY) */
export const MAIL_SETTINGS = {
  /** SMTP2Go: mail.smtp2go.com, port 2525 with STARTTLS (required); any compatible server can be set */
  defaults: { host: 'mail.smtp2go.com', port: 2525, security: 'starttls' as const },
  hostMax: 253,
  userMax: 255,
  passwordMax: 512,
  fromNameMax: 120,
  /** Hosts where an SMTP connection without TLS is allowed (a relay on the same machine) */
  plainHosts: ['localhost', '127.0.0.1', '::1'] as readonly string[],
  /** The verification code sent by «Test» */
  code: { digits: 6, ttlMs: 15 * MINUTE_MS, attemptsMax: 5 },
  /** Test e-mails per hour (the whole instance) */
  testsPerHour: 20,
  /** Every API instance reads the settings again after this long (or at once when its revision changed) */
  cacheMs: 5 * SECOND_MS,
} as const;

/** The durable outbox of e-mails (REQ_MAIL_ACCOUNTS): one row per logical e-mail (a unique key) */
export const MAIL_OUTBOX = {
  /** Tries of a transient failure: the first and two retries */
  attemptsMax: 3,
  /** Wait before the n-th retry: a random time up to base × 2^n (at most retryMaxMs) */
  retryBaseMs: 5 * SECOND_MS,
  retryMaxMs: 5 * MINUTE_MS,
  /** A row being sent is leased this long; a lease that ran out means the result is unknown */
  leaseMs: 2 * MINUTE_MS,
  /** Every API instance looks for e-mails to send this often (and right after a change commits) */
  pollMs: 15 * SECOND_MS,
  batch: 20,
  /** E-mails one address receives in 24 hours at most */
  perAddressPerDay: 5,
  /** Kinds with a daily limit of their own (the error e-mails, ERROR_REPORTS): they neither take nor use the slots of an address */
  ownLimitKinds: ['error'] as readonly string[],
  /** Finished rows are kept this long (the panel lists the latest) */
  keepMs: 30 * DAY_MS,
  listMax: 100,
  /** The administration waits this long for the result of a test or a message (then it says «queued»; MAIL_WAIT) */
  waitForResultMs: MAIL_WAIT.apiMs,
} as const;

/** Messages written by the administrator to a user (REQ_MAIL_MESSAGES) */
export const ADMIN_MESSAGE = {
  subjectMax: 160,
  bodyMax: 10_000,
} as const;

/** Password recovery by e-mail (REQ_RECOVER_PASSWORD); see also PASSWORD_RESET */
export const PASSWORD_RECOVERY = {
  /** Requests per IP address and hour */
  perIpPerHour: 10,
  /** Confirmations (new password) per IP address and hour */
  confirmsPerIpPerHour: 20,
  /** The link: «{public URL}/#reset={token}» (a fragment never reaches a server nor a Referer header) */
  linkFragment: 'reset',
} as const;

/** Secrets stored in the database (the SMTP password) are encrypted with a key that is not in the database */
export const SECRETS = {
  /** SECRETS_KEY: at least this many characters */
  keyMinLength: 32,
  /** Where «migrate» writes a generated key when SECRETS_KEY is empty (a volume only backend services mount) */
  keyFile: '/run/plan-secrets/key',
  /** Random bytes of a generated key */
  generatedKeyBytes: 32,
} as const;

/**
 * Error reports: every error is written to the log; the important and critical ones are also
 * e-mailed to the administrator (the e-mail address of the administrator's profile) while e-mail is
 * enabled and verified, at most `dailyMax` a day for the whole installation (ERROR_MAIL_DAILY_MAX in
 * .env, which Administration → E-mail can override). The last e-mail allowed in a day says so.
 *  · important: an unexpected failure of a request (a 500), or the whole site that failed in a browser
 *  · critical:  an exception or a rejected promise that nobody handled in a server process
 *  · minor:     anything else (written to the log only)
 * The same error (its name, message and first frame) is e-mailed at most once every `repeatMs`.
 */
export const ERROR_REPORTS = {
  dailyMaxDefault: 10,
  dailyMaxMin: 0,
  dailyMaxMax: 1000,
  repeatMs: 30 * MINUTE_MS,
  /** Characters of each part kept in a report (the stack, the message) */
  messageMax: 2000,
  stackMax: 8000,
  /** Reports from browsers: per address and hour, and the most kept per process in memory */
  clientPerIpPerHour: 30,
  clientBodyMaxBytes: 16 * 1024,
  /** The setting saved by the administration (overrides the .env value until restored) */
  settingKey: 'error-mail-daily-max',
} as const;
