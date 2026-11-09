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
  /**
   * Default upper bound of an uploaded plan, in kilobytes of 1000 bytes (MAX_UPLOAD_KB overrides it):
   * 64 000 kB = 64 000 000 bytes = 64 MB (≈ 61.04 MiB). A plan split in several files counts the sum of
   * the UTF-8 bytes of every part. The request that carries them (JSON) may take up to twice as much,
   * for the escaping of quotes and line breaks: GATEWAY_BODY_MAX (128 000 000 bytes) leaves that room.
   */
  yamlUploadMaxKb: 64_000,
  /** The request of an upload (JSON with every part) may be this many times the YAML limit */
  yamlRequestFactor: 2,
  /** A preview token (upload → confirm) is valid this long */
  uploadTokenTtlMs: 30 * MINUTE_MS,
  /** Delay that groups several quick changes into a single write of tasks.<user>.yaml */
  yamlBackupDebounceMs: 400,
  /** Header the gateway (nginx) adds to every request it forwards: requests without it are refused */
  gatewayHeader: 'x-gateway-key',
  /** File (shared volume) where the migrate service writes the gateway key when GATEWAY_SECRET is empty */
  gatewayKeyFile: '/run/gateway/key',
  /** Random bytes of a generated gateway key */
  gatewayKeyBytes: 32,
  /** Graceful stop: requests in flight get this long to finish */
  shutdownGraceMs: 10 * SECOND_MS,
  /** Activity entries returned per request */
  activityPageMax: 200,
  activityPageDefault: 50,
  /** Activity entries kept per user (older ones are pruned) */
  activityKeepPerUser: 5000,
} as const;

/** Throttling (per client IP unless noted) */
export const RATE_LIMITS = {
  /** Failed logins (successful ones do not count) */
  loginFailures: { windowMs: 5 * MINUTE_MS, max: 10 },
  /** Wrong «current password» when changing it (per user) */
  passwordChange: { windowMs: 15 * MINUTE_MS, max: 5 },
  yamlUploads: { windowMs: MINUTE_MS, max: 10 },
  /** Per account: a step or a line can take 32 files of each kind (v7: 60 → 180 a minute) */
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
  defaultPorts: { postgres: 5432, mysql: 3306, mariadb: 3306 },
  defaultHosts: { postgres: 'db', mysql: 'mysql', mariadb: 'mariadb' },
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
  /** The health check gives the storage this long to answer */
  healthTimeoutMs: 3 * SECOND_MS,
} as const;

export const FILES = {
  /** Backup of each user's plan, rewritten after every change ({username} is replaced) */
  userBackup: 'tasks.{username}.yaml',
  /** Folder where the backups of deleted users are moved */
  trashDir: 'trash',
  examplesDir: 'examples',
  schemaDir: 'schema',
  schemaFile: 'tasks.schema.json',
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
 * Read-only links to some tabs of a plan (APP_COMPARTIR, APP_LECTURA, APP_REVOCAR). The link is
 * https://{subdomain}.{host of the app}/{path of the app}/{token}, or SHARE_BASE_URL/{token} when set
 * (the deployment must route that host to the gateway and list it in ALLOWED_HOSTS).
 */
export const SHARES = {
  /** Exactly 16 lowercase letters and digits, drawn with crypto (36^16 ≈ 7.9·10^24) */
  tokenLength: 16,
  tokenAlphabet: 'abcdefghijklmnopqrstuvwxyz0123456789',
  tokenPattern: /^[a-z0-9]{16}$/,
  /** Subdomain of the link when SHARE_BASE_URL is not set (SHARE_SUBDOMAIN) */
  defaultSubdomain: 'sub',
  /** Links an account keeps (revoked ones included) */
  maxPerUser: 100,
  labelMax: 80,
  /** The tabs chosen: «*» is the whole plan */
  allTabs: '*',
  /** «last seen» is written at most this often per link */
  seenEveryMs: MINUTE_MS,
} as const;

/**
 * E-mails about accounts through SMTP2Go (APP_SMTP_CONFIG, APP_CORREOS): a request received (to
 * the person and to ADMIN_EMAIL), an account approved, an account created by the administrator.
 * The SMTP user, its password and the verified sender come from .env; without them nothing is sent.
 */
export const MAIL = {
  defaultHost: 'mail.smtp2go.com',
  /** SMTP2Go: 2525, 8025, 587 or 80 with STARTTLS; 465 with TLS from the start */
  defaultPort: 2525,
  connectionTimeoutMs: 10 * SECOND_MS,
  greetingTimeoutMs: 10 * SECOND_MS,
  socketTimeoutMs: 30 * SECOND_MS,
  /** A message that fails for a passing reason is tried again, waiting a little more each time */
  retries: 2,
  retryDelayMs: 5 * SECOND_MS,
  /** E-mails one address receives in a day at most (the request form must not become a way to send mail to others) */
  perRecipientPerDay: 5,
  /** Longest subject (characters) */
  subjectMax: 160,
} as const;
