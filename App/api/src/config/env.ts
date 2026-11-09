import { ACK, DATABASE, FILES, IP_COUNTRY, JWT_SECRET_MIN, KB, LOGIN_PASSWORD_MAX, MAIL, MIB, OPS, PLAN_STEPS_DEFAULT, PROFILE_POLICY, SECOND_MS, SERVER, SESSION_DAYS_DEFAULT, SESSION_DAYS_MAX, SESSION_DAYS_MIN, SHARES, SYNC, USER_QUOTA_BYTES, USER_QUOTA_WARN_BYTES, USERNAME_POLICY } from '@plan/config';
import { adminUsernameProblems, cleanProfileText, profileProblems, type ProfileFields } from '@plan/core/policy';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseAllowedHosts, type AllowedHosts } from './hosts.ts';

/**
 * Deployment settings from environment variables (the project's single .env, shared by every
 * container). Tunables live in shared/config; here only what changes per installation (and the few
 * operational values the .env may override). An invalid value stops the start with a clear message.
 */

export type DbClient = 'postgres' | 'mysql' | 'mariadb';
export type DbSsl = 'off' | 'on' | 'require' | 'aws-rds';

export interface DbConfig {
  client: DbClient;
  /** Full URL (overrides the separate fields) */
  url: string | null;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl: DbSsl;
  /** Certificate authority (PEM file) used to verify the server */
  sslCa: string | null;
  poolMax: number;
}

export interface Credentials {
  username: string;
  password: string;
}

/** The object store of the files (S3-compatible): the bundled SeaweedFS container or an external service */
export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
  /** Prepended to every key («» or «something/») */
  prefix: string;
  timeoutMs: number;
}

export interface ServerConfig {
  host: string;
  port: number;
  version: string;
  /** The administrator: its username and password come from .env (written to the database at start) */
  admin: Credentials;
  /** First user, created once when it does not exist yet (its profile fields are optional here) */
  initialUser: (Credentials & { profile: Partial<ProfileFields> }) | null;
  /** Secret that signs sessions. null = generated once and kept in the database */
  jwtSecret: string | null;
  sessionDays: number;
  db: DbConfig;
  logLevel: string;
  /** Data folder: tasks.<user>.yaml backups, examples, schema */
  dataDir: string;
  publicUrl: string | null;
  allowedHosts: AllowedHosts;
  /** Requests come through a proxy (client container, CDN): trust X-Forwarded-* */
  trustProxy: boolean;
  vapid: { publicKey: string | null; privateKey: string | null; subject: string | null };
  /** Largest uploaded tasks.yaml (bytes) */
  /** Largest plan accepted on upload, in bytes (MAX_UPLOAD_KB × 1000; the sum of the files of a split plan) */
  maxUploadBytes: number;
  /** Steps a plan may have, «repeat» instances included (PLAN_STEPS_MAX) */
  maxSteps: number;
  /** File with IPv4 ranges → country (to suggest a language); null = only proxy headers */
  ipCountryFile: string | null;
  /** Acknowledgement deadlines of small and large changes (ms) */
  ack: { minorMs: number; majorMs: number };
  /** Changes that can be asked about (see OPS): early answer, flexibility, and the browser's polling */
  ops: { earlyReplyMs: number; flexMs: number; pollMs: number; pollWindowMs: number };
  /** How often clients ask for changes made elsewhere (ms) */
  syncIntervalMs: number;
  /** Storage per account and the usage that triggers the warning (bytes) */
  quota: { bytes: number; warnBytes: number };
  /** The sign-in screen offers to ask for an account */
  registration: boolean;
  /** Password reset by e-mail (prepared: needs a mail transport, off by default) */
  passwordReset: boolean;
  /** Origins allowed by CORS: «*» (any) or a list */
  corsOrigins: '*' | string[];
  /** Key the gateway (nginx) adds to every request (null: read from keyFile, or not checked) */
  gatewaySecret: string | null;
  gatewayKeyFile: string;
  /** The API refuses to start without a gateway key (set by compose.yaml: no way around the gateway) */
  gatewayRequired: boolean;
  /** Where the files are stored (required in production; without it, development keeps them in memory) */
  s3: S3Config | null;
  /**
   * Shared links (APP_COMPARTIR): SHARE_BASE_URL (the link is «that/{token}») or, when empty, the
   * subdomain SHARE_SUBDOMAIN added to the host the app is opened on («https://sub.{host}/{path}/{token}»)
   */
  share: { baseUrl: string | null; subdomain: string };
  /** E-mails about accounts through SMTP2Go (null: SMTP_USERNAME empty, nothing is sent) */
  mail: MailConfig | null;
}

/** SMTP_*, MAIL_FROM…: the mail server (SMTP2Go) and the sender (APP_SMTP_CONFIG) */
export interface MailConfig {
  host: string;
  port: number;
  /** starttls: plain connection that turns to TLS before signing in (required); tls: TLS from the start; none: only a relay on this machine */
  security: 'starttls' | 'tls' | 'none';
  username: string;
  password: string;
  /** The sender, verified in SMTP2Go */
  from: string;
  fromName: string | null;
  /** Where the requests for an account are announced (null: nowhere) */
  adminEmail: string | null;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Largest port number */
const PORT_MAX = 65_535;
/**
 * Bounds of MAX_UPLOAD_KB, in kilobytes of 1000 bytes: from 16 kB to 512 MB (512 000 kB). Above 64 MB,
 * raise GATEWAY_BODY_MAX too (twice the value, see SERVER.yamlRequestFactor)
 */
const UPLOAD_KB_MIN = 16;
const UPLOAD_KB_MAX = 512_000;
/** Bounds of PLAN_STEPS_MAX */
const STEPS_MIN = 1;
const STEPS_MAX = 16_777_216;
/** Largest storage quota accepted from .env, in MiB (v7: 1 TiB → 16 TiB) */
const QUOTA_MB_MAX = 16_777_216;
/** Folders above the working directory where data/ is looked for (development) */
const DATA_SEARCH_DEPTH = 8;

function int(v: string | undefined, def: number, min: number, max: number): number {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
}

/** S3_*: the object store of the files */
function s3Config(env: NodeJS.ProcessEnv): S3Config | null {
  const get = (k: string) => env[k]?.trim() ?? '';
  const endpoint = get('S3_ENDPOINT').replace(/\/+$/, '');
  const bucket = get('S3_BUCKET');
  const accessKey = get('S3_ACCESS_KEY');
  const secretKey = get('S3_SECRET_KEY');
  if (!endpoint && !bucket && !accessKey && !secretKey) {
    if (env['NODE_ENV'] === 'production') throw new ConfigError('S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY are required: the files are kept in an S3-compatible store (the bundled «s3» service, or AWS S3, R2…)');
    return null;
  }
  const missing = (['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'] as const).filter((k) => !get(k));
  if (missing.length) throw new ConfigError(`${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing: the four S3 settings go together`);
  if (!/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(endpoint)) throw new ConfigError(`S3_ENDPOINT=«${endpoint}» must be an address like http://s3:8333 or https://s3.us-east-1.amazonaws.com`);
  // Rules of bucket names (AWS): 3–63 lowercase letters, digits, «.» and «-», starting and ending with a letter or digit
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..')) throw new ConfigError(`S3_BUCKET=«${bucket}» is not a valid bucket name: 3 to 63 lowercase letters, digits, «.» or «-»`);
  for (const [k, v] of [['S3_ACCESS_KEY', accessKey], ['S3_SECRET_KEY', secretKey]] as const) {
    if (v.length > 256 || /[\s\u0000-\u001f\u007f]/.test(v)) throw new ConfigError(`${k} has spaces or invisible characters (or is too long)`);
  }
  const prefixRaw = get('S3_PREFIX').replace(/^\/+/, '');
  if (prefixRaw && !/^[A-Za-z0-9!_.*'()/-]{1,200}$/.test(prefixRaw)) throw new ConfigError(`S3_PREFIX=«${prefixRaw}» may only have letters, digits and ! _ . * ' ( ) / -`);
  const region = get('S3_REGION') || 'us-east-1';
  if (!/^[a-z0-9-]{2,40}$/.test(region)) throw new ConfigError(`S3_REGION=«${region}» is not a region (for example us-east-1, or auto for Cloudflare R2)`);
  return {
    endpoint,
    region,
    bucket,
    accessKey,
    secretKey,
    forcePathStyle: bool(env['S3_FORCE_PATH_STYLE'], true),
    prefix: prefixRaw && !prefixRaw.endsWith('/') ? `${prefixRaw}/` : prefixRaw,
    timeoutMs: int(env['S3_TIMEOUT_S'], 30, 5, 300) * 1000,
  };
}

function bool(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v.trim() === '') return def;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

function clientFrom(raw: string | undefined, url: string | null): DbClient {
  const v = (raw ?? '').trim().toLowerCase();
  if (/^(postgres|postgresql|pg|aurora-postgresql)$/.test(v)) return 'postgres';
  if (/^(mysql|aurora-mysql|aurora)$/.test(v)) return 'mysql';
  if (v === 'mariadb') return 'mariadb';
  if (v) throw new ConfigError(`DB_CLIENT=«${raw}» is not valid: use postgres, mysql or mariadb`);
  if (url?.startsWith('mysql')) return 'mysql';
  if (url?.startsWith('mariadb')) return 'mariadb';
  return 'postgres';
}

function sslFrom(raw: string | undefined): DbSsl {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v || /^(0|false|no|off|disable|disabled)$/.test(v)) return 'off';
  if (/^(aws|rds|aws-rds|amazon|amazon-rds)$/.test(v)) return 'aws-rds';
  if (/^(require|required|verify|verify-full|strict)$/.test(v)) return 'require';
  if (/^(1|true|yes|on|prefer)$/.test(v)) return 'on';
  throw new ConfigError(`DB_SSL=«${raw}» is not valid: use false, true, require or aws-rds`);
}

/** Looks for data/ upwards from the working directory (development) */
function findDataDir(from: string): string | null {
  let dir = resolve(from);
  for (let i = 0; i < DATA_SEARCH_DEPTH; i++) {
    const cand = join(dir, 'data');
    if (existsSync(join(cand, FILES.examplesDir)) || existsSync(join(cand, FILES.schemaDir))) return cand;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

declare const __APP_VERSION__: string | undefined;

function readVersion(): string {
  if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__) return __APP_VERSION__;
  try {
    const p = new URL('../../package.json', import.meta.url);
    return String((JSON.parse(readFileSync(p, 'utf8')) as { version?: string }).version ?? '5');
  } catch {
    return process.env['APP_VERSION'] ?? '5';
  }
}

function credentials(env: NodeJS.ProcessEnv, prefix: string, required: boolean, dev: Credentials | null): Credentials | null {
  const username = env[`${prefix}_USERNAME`]?.trim() ?? '';
  const password = env[`${prefix}_PASSWORD`] ?? '';
  if (!username && !password) {
    if (!required) return null;
    if (dev && env['NODE_ENV'] !== 'production') return dev;
    throw new ConfigError(`${prefix}_USERNAME and ${prefix}_PASSWORD are required`);
  }
  if (!username || !password) throw new ConfigError(`${prefix}_USERNAME and ${prefix}_PASSWORD go together: set both`);
  // The rules people follow do not apply to the names of .env (like the ones the administrator chooses)
  const problems = adminUsernameProblems(username);
  if (problems.length) throw new ConfigError(`${prefix}_USERNAME=«${username}» is not valid (${problems.join(', ')}): at most ${USERNAME_POLICY.maxLength} characters, no invisible characters and no double spaces`);
  if (password.length > LOGIN_PASSWORD_MAX) throw new ConfigError(`${prefix}_PASSWORD is too long (at most ${LOGIN_PASSWORD_MAX} characters)`);
  return { username, password };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const url = env['DATABASE_URL']?.trim() || null;
  const client = clientFrom(env['DB_CLIENT'], url);
  const sslCaFile = env['DB_SSL_CA_FILE']?.trim() || null;
  let sslCa: string | null = null;
  if (sslCaFile) {
    try {
      sslCa = readFileSync(sslCaFile, 'utf8');
    } catch {
      throw new ConfigError(`DB_SSL_CA_FILE: «${sslCaFile}» cannot be read`);
    }
  }
  const db: DbConfig = {
    client,
    url,
    host: env['DB_HOST']?.trim() || DATABASE.defaultHosts[client],
    port: int(env['DB_PORT'], DATABASE.defaultPorts[client], 1, PORT_MAX),
    database: env['DB_NAME']?.trim() || 'plan',
    user: env['DB_USER']?.trim() || 'plan',
    password: env['DB_PASSWORD'] ?? '',
    ssl: sslFrom(env['DB_SSL']),
    sslCa,
    poolMax: int(env['DB_POOL_MAX'], DATABASE.poolMaxDefault, 1, DATABASE.poolMaxLimit),
  };

  const admin = credentials(env, 'ADMIN', true, { username: 'admin', password: 'admin' }) as Credentials;
  const initialCreds = credentials(env, 'INITIAL_USER', false, null);
  if (initialCreds && initialCreds.username.toLowerCase() === admin.username.toLowerCase()) throw new ConfigError('INITIAL_USER_USERNAME must be different from ADMIN_USERNAME');
  let initialUser: ServerConfig['initialUser'] = null;
  if (initialCreds) {
    const field = (k: string) => cleanProfileText(env[`INITIAL_USER_${k}`] ?? '');
    const profile: Partial<ProfileFields> = {};
    const raw: ProfileFields = { firstNames: field('FIRST_NAMES'), lastNames: field('LAST_NAMES'), birthDate: field('BIRTH_DATE'), phone: field('PHONE'), email: field('EMAIL') };
    const problems = profileProblems(raw);
    for (const k of Object.keys(raw) as Array<keyof ProfileFields>) {
      if (!raw[k]) continue;
      if (problems[k]) throw new ConfigError(`INITIAL_USER_${k.replace(/([A-Z])/g, '_$1').toUpperCase()}=«${raw[k]}» is not valid (${problems[k]})`);
      profile[k] = raw[k];
    }
    initialUser = { ...initialCreds, profile };
  }

  const ackMinor = int(env['ACK_MINOR_MS'], ACK.minorMs, ACK.minMs, ACK.maxMs);
  const ackMajor = int(env['ACK_MAJOR_MS'], ACK.majorMs, ACK.minMs, ACK.maxMs);
  const syncS = int(env['SYNC_INTERVAL_S'], SYNC.intervalMs / SECOND_MS, SYNC.intervalMinMs / SECOND_MS, SYNC.intervalMaxMs / SECOND_MS);
  const quotaMb = int(env['STORAGE_QUOTA_MB'], Math.round(USER_QUOTA_BYTES / MIB), 1, QUOTA_MB_MAX);
  const warnMb = int(env['STORAGE_WARN_MB'], Math.round(USER_QUOTA_WARN_BYTES / MIB), 1, quotaMb);
  const corsRaw = (env['CORS_ORIGINS'] ?? '*').trim();
  const corsOrigins: '*' | string[] = corsRaw === '' || corsRaw === '*' ? '*' : corsRaw.split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
  for (const o of corsOrigins === '*' ? [] : corsOrigins) if (!/^https?:\/\/[^\s/]+$/.test(o) && !/^[a-z][a-z0-9+.-]*:\/\/[^\s]*$/.test(o)) throw new ConfigError(`CORS_ORIGINS: «${o}» is not an origin (scheme://host[:port])`);
  const gatewaySecret = env['GATEWAY_SECRET']?.trim() || null;
  if (gatewaySecret && gatewaySecret.length < JWT_SECRET_MIN) throw new ConfigError(`GATEWAY_SECRET must have at least ${JWT_SECRET_MIN} characters (or leave it empty to have one generated)`);
  // The gateway writes it into its configuration: only characters that cannot change its meaning
  if (gatewaySecret && !/^[A-Za-z0-9_-]+$/.test(gatewaySecret)) throw new ConfigError('GATEWAY_SECRET may only have letters A-Z, digits, «-» and «_»');
  const s3 = s3Config(env);

  const jwtSecret = env['JWT_SECRET']?.trim() || null;
  if (jwtSecret && jwtSecret.length < JWT_SECRET_MIN) throw new ConfigError(`JWT_SECRET must have at least ${JWT_SECRET_MIN} characters (or leave it empty to have one generated)`);

  const publicUrl = env['PUBLIC_URL']?.trim().replace(/\/+$/, '') || null;
  if (publicUrl && !/^https?:\/\/[^\s/]+/.test(publicUrl)) throw new ConfigError(`PUBLIC_URL=«${publicUrl}» must start with https:// (or http://)`);

  let allowedHosts: AllowedHosts;
  try {
    allowedHosts = parseAllowedHosts(env['ALLOWED_HOSTS']);
  } catch (e) {
    throw new ConfigError(`ALLOWED_HOSTS: ${e instanceof Error ? e.message : String(e)}`);
  }

  const ipFile = env['IP_COUNTRY_FILE']?.trim();
  return {
    host: env['HOST'] || '0.0.0.0',
    port: int(env['PORT'], SERVER.port, 1, PORT_MAX),
    version: readVersion(),
    admin,
    initialUser,
    jwtSecret,
    sessionDays: int(env['SESSION_DAYS'], SESSION_DAYS_DEFAULT, SESSION_DAYS_MIN, SESSION_DAYS_MAX),
    db,
    logLevel: env['LOG_LEVEL'] || 'info',
    dataDir: env['DATA_DIR'] ? resolve(env['DATA_DIR']) : (findDataDir(process.cwd()) ?? '/app/data'),
    publicUrl,
    allowedHosts,
    trustProxy: bool(env['TRUST_PROXY'], true),
    vapid: {
      publicKey: env['VAPID_PUBLIC_KEY']?.trim() || null,
      privateKey: env['VAPID_PRIVATE_KEY']?.trim() || null,
      subject: env['VAPID_SUBJECT']?.trim() || null,
    },
    maxUploadBytes: int(env['MAX_UPLOAD_KB'], SERVER.yamlUploadMaxKb, UPLOAD_KB_MIN, UPLOAD_KB_MAX) * KB,
    maxSteps: int(env['PLAN_STEPS_MAX'], PLAN_STEPS_DEFAULT, STEPS_MIN, STEPS_MAX),
    ipCountryFile: ipFile === '' ? null : resolve(ipFile ?? join(dirname(process.argv[1] ?? '.'), IP_COUNTRY.dataFile)),
    ack: { minorMs: ackMinor, majorMs: Math.max(ackMajor, ackMinor) },
    ops: {
      earlyReplyMs: int(env['OPS_EARLY_REPLY_MS'], OPS.earlyReplyMs, OPS.minMs, OPS.maxMs),
      flexMs: int(env['OPS_FLEX_MS'], OPS.flexMs, 0, OPS.maxMs),
      pollMs: int(env['OPS_POLL_MS'], OPS.pollMs, OPS.minMs, OPS.maxMs),
      pollWindowMs: int(env['OPS_POLL_WINDOW_MS'], OPS.pollWindowMs, OPS.minMs, OPS.maxMs),
    },
    syncIntervalMs: syncS * SECOND_MS,
    quota: { bytes: quotaMb * MIB, warnBytes: warnMb * MIB },
    registration: bool(env['REGISTRATION_ENABLED'], true),
    passwordReset: bool(env['PASSWORD_RESET_ENABLED'], false),
    corsOrigins,
    gatewaySecret,
    gatewayKeyFile: env['GATEWAY_KEY_FILE']?.trim() || SERVER.gatewayKeyFile,
    gatewayRequired: bool(env['GATEWAY_REQUIRED'], false),
    s3,
    share: shareConfig(env),
    mail: mailConfig(env),
  };
}

/**
 * The mail server (APP_SMTP_CONFIG). Off while SMTP_USERNAME is empty; once it is set, the rest must
 * be right (a missing password or sender stops the start with a clear message instead of failing
 * on the first e-mail). The password never leaves the server: it is not logged nor sent anywhere.
 */
function mailConfig(env: NodeJS.ProcessEnv): MailConfig | null {
  const username = env['SMTP_USERNAME']?.trim() ?? '';
  if (!username) return null;
  const host = (env['SMTP_HOST']?.trim() || MAIL.defaultHost).toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(host)) throw new ConfigError(`SMTP_HOST=«${host}» must be a host name (like ${MAIL.defaultHost})`);
  const port = int(env['SMTP_PORT'], MAIL.defaultPort, 1, PORT_MAX);
  const raw = (env['SMTP_SECURITY']?.trim().toLowerCase() || (port === 465 ? 'tls' : 'starttls')) as MailConfig['security'];
  if (!['starttls', 'tls', 'none'].includes(raw)) throw new ConfigError(`SMTP_SECURITY=«${raw}» must be starttls, tls or none`);
  // The SMTP password travels only over TLS, except to a relay on this same machine
  if (raw === 'none' && !['localhost', '127.0.0.1', '::1'].includes(host)) throw new ConfigError('SMTP_SECURITY=none is only allowed for a mail relay on this machine (SMTP_HOST=localhost): the password would travel unencrypted');
  const password = secretOf(env, 'SMTP_PASSWORD');
  if (!password) throw new ConfigError('SMTP_USERNAME is set but SMTP_PASSWORD is empty: write the password of the SMTP user of SMTP2Go (or leave SMTP_USERNAME empty to send no e-mail)');
  const from = env['MAIL_FROM']?.trim() ?? '';
  if (!PROFILE_POLICY.emailPattern.test(from)) throw new ConfigError(`MAIL_FROM=«${from}» must be an e-mail address verified as a sender in SMTP2Go (Sending → Verified Senders)`);
  const adminEmail = env['ADMIN_EMAIL']?.trim() || null;
  if (adminEmail && !PROFILE_POLICY.emailPattern.test(adminEmail)) throw new ConfigError(`ADMIN_EMAIL=«${adminEmail}» is not an e-mail address`);
  // A name of the sender without line breaks nor quotes (it goes into a header)
  const fromName = env['MAIL_FROM_NAME']?.replace(/[\r\n"<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAIL.subjectMax) || null;
  return { host, port, security: raw, username, password, from, fromName, adminEmail };
}

/** A secret from .env, or from the file it names (SMTP_PASSWORD_FILE: Docker secrets) */
function secretOf(env: NodeJS.ProcessEnv, name: string): string {
  const file = env[`${name}_FILE`]?.trim();
  if (file) {
    try {
      return readFileSync(file, 'utf8').trim();
    } catch {
      throw new ConfigError(`${name}_FILE=«${file}» cannot be read`);
    }
  }
  return env[name] ?? '';
}

/** SHARE_BASE_URL and SHARE_SUBDOMAIN (checked: a wrong value would print links that do not work) */
function shareConfig(env: NodeJS.ProcessEnv): ServerConfig['share'] {
  const baseUrl = env['SHARE_BASE_URL']?.trim().replace(/\/+$/, '') || null;
  if (baseUrl && !/^https?:\/\/[a-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~%/-]*)?$/i.test(baseUrl)) throw new ConfigError(`SHARE_BASE_URL=«${baseUrl}» must be an address like https://sub.example.com/plan (no query or fragment)`);
  const subdomain = (env['SHARE_SUBDOMAIN']?.trim().toLowerCase() || SHARES.defaultSubdomain).replace(/\.$/, '');
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) throw new ConfigError(`SHARE_SUBDOMAIN=«${subdomain}» must be one label of a domain name (letters, digits and «-»)`);
  return { baseUrl, subdomain };
}
