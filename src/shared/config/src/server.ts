import { TIMEOUTS_MS } from './timeouts.ts';
import { DAY_S, HOUR_S, KIB, MINUTE_MS, SECOND_MS, YEAR_S } from './units.ts';

/**
 * Server tunables (deployment values such as the database or the domain live in .env).
 */

export const SERVER = {
  /** Default listen port inside the container */
  port: 3001,
  /** bcrypt work factor for stored passwords */
  bcryptCost: 11,
  /** «iss» claim of the session tokens */
  jwtIssuer: 'action-plan',
  /** Longest URL parameter accepted by the router */
  maxParamLength: 128,
  /** JSON bodies (edit operations, progress, preferences…); uploads of plans have their own limit */
  jsonBodyLimitBytes: 4096 * KIB,
  /*
   * The YAML of an upload is limited by MAX_UPLOAD_BYTES (default FILE_LIMITS.yamlBytes = 64 MiB =
   * 67 108 864 bytes, the sum of the UTF-8 bytes of every part, REQ_LIMIT_YAML). A JSON request that
   * carries it may take up to twice as much for the escaping; multipart carries the bytes as they are.
   */
  /** The request of an upload (JSON with every part) may be this many times the YAML limit */
  yamlRequestFactor: 2,
  /** Most bytes one character of a long text takes in a JSON body (a «\uXXXX» escape): the request for the assistant and its drafts */
  jsonBytesPerChar: 6,
  /** Header the gateway (nginx) adds to every request it forwards: requests without it are refused */
  gatewayHeader: 'x-gateway-key',
  /** File (shared volume) where the migrate service writes the gateway key when GATEWAY_SECRET is empty */
  gatewayKeyFile: '/run/gateway/key',
  /** Random bytes of a generated gateway key */
  gatewayKeyBytes: 32,
  /** Graceful stop: requests in flight get this long to finish (10 s × 1.3 = 13 s; Swarm's stop_grace_period is longer) */
  shutdownGraceMs: TIMEOUTS_MS.shutdownGrace,
  /** After an exception nobody handled, the time given to write and e-mail its report before exiting */
  crashExitDelayMs: 3000,
} as const;

/** Throttling (per client IP unless noted) */
export const RATE_LIMITS = {
  /** Failed logins (successful ones do not count) */
  loginFailures: { windowMs: 5 * MINUTE_MS, max: 10 },
  /** Wrong «current password» when changing it (per user) */
  passwordChange: { windowMs: 15 * MINUTE_MS, max: 5 },
  yamlUploads: { windowMs: MINUTE_MS, max: 10 },
  /** Per account: a step or a line can take 32 files of each kind  */
  attachmentUploads: { windowMs: MINUTE_MS, max: 180 },
  editOps: { windowMs: MINUTE_MS, max: 600 },
  adminWrites: { windowMs: MINUTE_MS, max: 120 },
  /** Account requests (registration form) */
  registrations: { windowMs: 60 * MINUTE_MS, max: 5 },
  /** Creating access tokens for apps (per user) */
  tokenCreations: { windowMs: 60 * MINUTE_MS, max: 20 },
  /** Synchronization checks (per user and IP) */
  syncChecks: { windowMs: MINUTE_MS, max: 240 },
  /** Documents for assistants (per user) */
  docxDownloads: { windowMs: MINUTE_MS, max: 20 },
  /** Questions about the result of changes (the app asks once a second while it waits; per user) */
  opChecks: { windowMs: MINUTE_MS, max: 600 },
  /** Views of shared links (the viewer asks for news every SYNC interval; per IP) */
  shareViews: { windowMs: MINUTE_MS, max: 240 },
  /** Shared links created (per user) */
  shareCreations: { windowMs: 60 * MINUTE_MS, max: 60 },
  /** Keys tracked before old ones are evicted */
  maxKeys: 5000,
} as const;

export const DATABASE = {
  /** Action Plan runs only on PostgreSQL (REQ_POSTGRES): the bundled main database is the «db» service */
  defaultPorts: { postgres: 5432 },
  defaultHosts: { postgres: 'db' },
  poolMaxDefault: 10,
  poolMaxLimit: 100,
  /** Startup: wait for the database this many times, this long apart */
  connectAttempts: 60,
  connectRetryMs: 2 * SECOND_MS,
  migrationTable: 'schema_migration',
  migrationLockTable: 'schema_migration_lock',
} as const;

/** The file storage (S3-compatible: the bundled «s3» service or an external one) */
export const STORAGE = {
  /** «migrate» waits for the storage this many times, this long apart (the «s3» service may still be starting) */
  readyAttempts: 30,
  readyRetryMs: 2 * SECOND_MS,
  /** The health check gives the storage this long to answer (3 s × 1.3 = 3.9 s) */
  healthTimeoutMs: TIMEOUTS_MS.s3Health,
  /** One request to the storage, when S3_TIMEOUT_S is not set (30 s × 1.3 = 39 s) */
  requestTimeoutS: TIMEOUTS_MS.s3Request / SECOND_MS,
  /** Bounds of S3_TIMEOUT_S (seconds) */
  requestTimeoutMinS: 5,
  requestTimeoutMaxS: 300,
} as const;

/**
 * Where the plan format lives in the repository (all relative to its root, the folder above src/):
 * the example plans, one folder per language, the JSON Schema and the format manual.
 */
export const FILES = {
  examplesDir: 'examples',
  schemaDir: 'schema',
  schemaFile: 'tasks.schema.json',
  formatManual: 'docs/format.md',
} as const;

export const NOTIFICATIONS = {
  /** How often due reminders are looked for */
  tickMs: MINUTE_MS,
  /** Reminders older than this are skipped (e.g. after the server was down) */
  staleMs: 30 * MINUTE_MS,
  /** A push subscription is removed after this many consecutive failures */
  maxFailures: 5,
  /** Time-to-live of a push message at the push service */
  ttlSeconds: HOUR_S,
  /** One request to a push service (10 s × 1.3 = 13 s) */
  pushTimeoutMs: TIMEOUTS_MS.pushRequest,
  /** Push services the server agrees to talk to */
  pushHosts: [/(^|\.)googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)windows\.com$/],
} as const;

export const HTTP_CACHE = {
  /** Attachments are immutable (a new upload gets a new uid) */
  attachmentMaxAgeS: YEAR_S,
  /** Prompt templates and YAML downloads */
  downloadMaxAgeS: 0,
  /** Locale hint (country of the IP) */
  localeHintMaxAgeS: DAY_S,
} as const;

/**
 * Country of the visitor (to suggest a language). Proxies and CDNs that know it send one of these
 * headers; without them, the server looks the IP up in the bundled CC0 table (IPv4).
 */
export const IP_COUNTRY = {
  headers: ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-appengine-country', 'fastly-geo-country', 'x-country-code', 'x-geo-country'],
  /** File (inside the server image) with «first,last,country» IPv4 ranges, gzip-compressed */
  dataFile: 'ipv4-country.csv.gz',
} as const;

/** Push and email-like texts include at most this many characters of a step title */
export const NOTIFY_TITLE_MAX = 120;

/**
 * Read-only links to some tabs of a plan (REQ_SHARE, REQ_READ, REQ_REVOKE).
 * (REQ_SHARE_PATH): the link is {PUBLIC_APP_URL}/shr/{token}, on the same host as the site
 * (the gateway sends /shr/ to the site, which opens the read-only view; the data comes from the
 * public read API /api/share/{token}).
 */
export const SHARES = {
  /** Exactly 16 lowercase letters and digits, drawn with crypto (36^16 ≈ 7.9·10^24) */
  tokenLength: 16,
  tokenAlphabet: 'abcdefghijklmnopqrstuvwxyz0123456789',
  tokenPattern: /^[a-z0-9]{16}$/,
  /** Path of the shared views on the host of the site (reserved for them: REQ_SHARE_PATH) */
  routePrefix: '/shr',
  /** Links an account keeps (revoked ones included) */
  maxPerUser: 100,
  labelMax: 80,
  /** The tabs chosen: «*» is the whole plan */
  allTabs: '*',
  /** «last seen» is written at most this often per link */
  seenEveryMs: MINUTE_MS,
} as const;

/**
 * E-mails about accounts through SMTP2Go (REQ_SMTP_CONFIG, REQ_EMAILS): a request received (to
 * the person and to ADMIN_EMAIL), an account approved, an account created by the administrator.
 * The SMTP user, its password and the verified sender come from .env; without them nothing is sent.
 */
export const MAIL = {
  defaultHost: 'mail.smtp2go.com',
  /** SMTP2Go: 2525, 8025, 587 or 80 with STARTTLS; 465 with TLS from the start */
  defaultPort: 2525,
  /** 10 s, 10 s and 30 s × 1.3 (REQ_TIMEOUT_INCREASE) */
  connectionTimeoutMs: TIMEOUTS_MS.smtpConnection,
  greetingTimeoutMs: TIMEOUTS_MS.smtpGreeting,
  socketTimeoutMs: TIMEOUTS_MS.smtpSocket,
  /** A message that fails for a passing reason is tried again, waiting a little more each time */
  retries: 2,
  retryDelayMs: 5 * SECOND_MS,
  /** E-mails one address receives in a day at most (the request form must not become a way to send mail to others) */
  perRecipientPerDay: 5,
  /** Longest subject (characters) */
  subjectMax: 160,
} as const;
