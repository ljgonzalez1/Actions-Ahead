import { ACK, API_ROUTE, AUDIT_LOG, DATABASE, FILE_LIMITS, FILES, IP_COUNTRY, JWT_SECRET_MIN, LOGIN_PASSWORD_MAX, MIB, OPS, PLAN_STEPS_DEFAULT, SECOND_MS, SECRETS, SERVER, SESSION_DAYS_DEFAULT, SESSION_DAYS_MAX, SESSION_DAYS_MIN, SHARES, STORAGE, SYNC, USER_QUOTA_BYTES, USER_QUOTA_WARN_BYTES, USERNAME_POLICY, normalizeApiBasePath, parseApiAddresses } from '@plan/config';
import { adminUsernameProblems, cleanProfileText, profileProblems, type ProfileFields } from '@plan/core/policy';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadBackupConfig, type BackupConfig } from '../backup/config.ts';
import { isHostAllowed, parseAllowedHosts, type AllowedHosts } from './hosts.ts';

/**
 * Deployment settings from environment variables (the project's single .env, shared by every
 * container). Tunables live in shared/config; here only what changes per installation (and the few
 * operational values the .env may override). An invalid value stops the start with a clear message.
 */

/** v0.8.1 (AP2_POSTGRES): PostgreSQL is the only supported engine, for the main and the backup database */
export type DbClient = 'postgres';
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

/** The object store of the files (S3-compatible): the bundled versitygw container or an external service (AWS S3, MinIO, R2…) */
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
  /** «If-None-Match» on writes and «If-Match» on deletes (S3_CONDITIONAL_WRITES): auto = the self-check finds out */
  conditional: 'auto' | 'on' | 'off';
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
  /** Data folder: examples and schema (read only; v0.8.1 writes no plan copies there) */
  dataDir: string;
  /** PUBLIC_APP_URL: the public address of the site (links of e-mails and shared links, AP2_URL_SERVICIOS) */
  publicUrl: string | null;
  /**
   * PUBLIC_API_URL (AP2_API_CADENA): the addresses browsers try for the API, in this order: «self»
   * (the address the site is opened on) and origins (scheme://host[:port]). Default: ['self'].
   * The administration may replace the list (AP2_RED_PANEL, services/network.ts).
   */
  apiAddresses: string[];
  /** API_BASE_PATH (AP2_API_RUTA): the public path of the API on every address («/api/»); only in .env */
  apiBasePath: string;
  /** SameSite of the session cookie (SESSION_COOKIE_SAMESITE); the app on another origin uses «Authorization: Bearer» instead */
  cookieSameSite: CookieSameSite;
  /**
   * Origins that may call the API from a browser WITH the session cookie (CORS with credentials
   * needs exact origins): the site's (PUBLIC_APP_URL) plus every origin listed in CORS_ORIGINS
   */
  credentialedOrigins: string[];
  /** Combinations that work but deserve a look (logged at start) */
  warnings: string[];
  allowedHosts: AllowedHosts;
  /** Requests come through a proxy (client container, CDN): trust X-Forwarded-* */
  trustProxy: boolean;
  vapid: { publicKey: string | null; privateKey: string | null; subject: string | null };
  /** Largest YAML accepted on upload, in bytes (MAX_UPLOAD_BYTES; the sum of the files of a split plan, AP2_LIMITE_YAML) */
  maxUploadBytes: number;
  /**
   * Largest request body the transport carries (GATEWAY_BODY_MAX, shared with the gateway): the API's own
   * copy of that limit, so a multipart upload past it is refused as «request-too-large» (AP2_LIMITE_NGINX)
   */
  transportMaxBytes: number;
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
  /** The rolling activity log (AP2_LOG_RODANTE): ACTIVITY_LOG_USER_MAX, ACTIVITY_LOG_ADMIN_MAX, ACTIVITY_LOG_ADMIN_PER_USER */
  activityLog: { userKeep: number; adminKeep: number; adminPerUser: number };
  /** Origins allowed by CORS: «*» (any) or a list */
  corsOrigins: '*' | string[];
  /** Key the gateway (nginx) adds to every request (null: read from keyFile, or not checked) */
  gatewaySecret: string | null;
  gatewayKeyFile: string;
  /** The API refuses to start without a gateway key (set by compose.yml: no way around the gateway) */
  gatewayRequired: boolean;
  /** Where the files are stored (required in production; without it, development keeps them in memory) */
  s3: S3Config | null;
  /**
   * Shared links (AP2_COMPARTIR_RUTA): «{PUBLIC_APP_URL}/shr/{token}», on the same host as the site.
   * null (PUBLIC_APP_URL empty): the site builds the link with the address it is opened on.
   */
  share: { baseUrl: string | null };
  /**
   * The key that encrypts the secrets kept in the database (the SMTP password of the mail panel,
   * AP2_CORREO_PANEL): SECRETS_KEY, or the file SECRETS_KEY_FILE that «migrate» writes once. v0.8.1 has
   * no mail settings in .env: the administration panel configures e-mail.
   */
  secrets: { key: string | null; keyFile: string };
  /** The backup PostgreSQL and its timings (AP2_BACKUP_SYNC); null: BACKUP_* empty, the feature is unavailable */
  backup: BackupConfig | null;
}

export type CookieSameSite = 'lax' | 'strict' | 'none';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Largest port number */
const PORT_MAX = 65_535;
/**
 * Bounds of MAX_UPLOAD_BYTES (AP2_LIMITE_YAML): from 16 000 bytes to 512 MiB. The default is the v0.8.1 limit
 * of 64 MiB = 67 108 864 bytes (FILE_LIMITS.yamlBytes).
 * Above 64 MiB raise GATEWAY_BODY_MAX too (twice the value, for a JSON upload: SERVER.yamlRequestFactor).
 */
const UPLOAD_BYTES_MIN = 16_000;
const UPLOAD_BYTES_MAX = 512 * 1024 * 1024;
/** GATEWAY_BODY_MAX: bytes, or a number with k, m or g (binary, as nginx reads it); default 128 MiB */
const TRANSPORT_DEFAULT_BYTES = 134_217_728;
const TRANSPORT_MIN_BYTES = 1024 * 1024;

/** GATEWAY_BODY_MAX as nginx reads it (bytes, or k / m / g binary multiples) */
export function parseBodySize(raw: string | undefined, fallback: number): number {
  const m = /^\s*(\d{1,12})\s*([kKmMgG])?\s*$/.exec(raw ?? '');
  if (!m) return fallback;
  const unit = (m[2] ?? '').toLowerCase();
  const n = Number(m[1]) * (unit === 'k' ? 1024 : unit === 'm' ? 1024 * 1024 : unit === 'g' ? 1024 * 1024 * 1024 : 1);
  return Number.isSafeInteger(n) && n >= TRANSPORT_MIN_BYTES ? n : fallback;
}

/** Bounds of PLAN_STEPS_MAX */
const STEPS_MIN = 1;
const STEPS_MAX = 16_777_216;
/** Largest storage quota accepted from .env, in MiB  */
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
    // AP2_TIMEOUT_AUMENTAR: 39 s by default (30 s × 1.3); a value set in .env is kept
    timeoutMs: int(env['S3_TIMEOUT_S'], STORAGE.requestTimeoutS, STORAGE.requestTimeoutMinS, STORAGE.requestTimeoutMaxS) * SECOND_MS,
    conditional: conditionalFrom(env['S3_CONDITIONAL_WRITES']),
  };
}

/** Default S3_TIMEOUT_S */
export const S3_TIMEOUT_DEFAULT_S = 39;

function conditionalFrom(raw: string | undefined): S3Config['conditional'] {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v || v === 'auto') return 'auto';
  if (/^(1|true|yes|on)$/.test(v)) return 'on';
  if (/^(0|false|no|off)$/.test(v)) return 'off';
  throw new ConfigError(`S3_CONDITIONAL_WRITES=«${raw}» must be auto, on or off`);
}

/** SECRETS_KEY / SECRETS_KEY_FILE: the key that encrypts stored secrets (never in the database) */
function secretsConfig(env: NodeJS.ProcessEnv): ServerConfig['secrets'] {
  const key = env['SECRETS_KEY']?.trim() || null;
  if (key && key.length < SECRETS.keyMinLength) throw new ConfigError(`SECRETS_KEY must have at least ${SECRETS.keyMinLength} characters (or leave it empty: «migrate» writes a random key to SECRETS_KEY_FILE)`);
  if (key && /\s/.test(key)) throw new ConfigError('SECRETS_KEY may not contain spaces');
  const keyFile = env['SECRETS_KEY_FILE']?.trim() || SECRETS.keyFile;
  return { key, keyFile };
}

function bool(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v.trim() === '') return def;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

/** Engines offered by earlier versions: v0.8.1 refuses to start with them and says what to change */
const RETIRED_ENGINES = /^(mysql|aurora-mysql|aurora|mariadb|sqlite|sqlite3)$/;

/**
 * The database engine. v0.8.1 only supports PostgreSQL (AP2_POSTGRES): a retired engine in DB_CLIENT or
 * in the scheme of DATABASE_URL stops the start before any request is accepted.
 */
export function clientFrom(raw: string | undefined, url: string | null, variable = 'DB_CLIENT', urlVariable = 'DATABASE_URL'): DbClient {
  const value = (raw ?? '').trim().toLowerCase();
  if (RETIRED_ENGINES.test(value)) throw new ConfigError(`${variable}=«${raw}» is no longer supported: Action Plan v0.8.1 only runs on PostgreSQL. Set ${variable}=postgres (or leave it empty) and point the DB_* settings to a PostgreSQL server`);
  if (value && !/^(postgres|postgresql|pg|aurora-postgresql)$/.test(value)) throw new ConfigError(`${variable}=«${raw}» is not valid: use postgres (or leave it empty)`);
  const scheme = url ? (url.split(':')[0] ?? '').toLowerCase() : '';
  if (url && !/^(postgres|postgresql)$/.test(scheme)) throw new ConfigError(`${urlVariable} must start with postgres:// or postgresql:// (Action Plan v0.8.1 only runs on PostgreSQL); «${scheme}://» is not supported`);
  return 'postgres';
}

/** DB_SSL (and BACKUP_DB_SSL for the backup database, AP2_BACKUP_SYNC) */
export function sslFrom(raw: string | undefined, variable = 'DB_SSL'): DbSsl {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v || /^(0|false|no|off|disable|disabled)$/.test(v)) return 'off';
  if (/^(aws|rds|aws-rds|amazon|amazon-rds)$/.test(v)) return 'aws-rds';
  if (/^(require|required|verify|verify-full|strict)$/.test(v)) return 'require';
  if (/^(1|true|yes|on|prefer)$/.test(v)) return 'on';
  throw new ConfigError(`${variable}=«${raw}» is not valid: use false, true, require or aws-rds`);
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

/** The version when neither the bundle nor package.json says it */
const APP_VERSION_FALLBACK = '0.8.1';

function readVersion(): string {
  if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__) return __APP_VERSION__;
  try {
    const p = new URL('../../package.json', import.meta.url);
    return String((JSON.parse(readFileSync(p, 'utf8')) as { version?: string }).version ?? APP_VERSION_FALLBACK);
  } catch {
    return process.env['APP_VERSION'] ?? APP_VERSION_FALLBACK;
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

/**
 * Secrets that may come from a file instead of the environment (AP2_REPLICAS: Docker secrets of
 * Swarm, mounted at /run/secrets/…): «NAME_FILE=/run/secrets/name». Setting both NAME and
 * NAME_FILE stops the start (it would be unclear which one is used). Other areas add their secrets
 * here (for example the backup database: BACKUP_DB_PASSWORD, BACKUP_DATABASE_URL).
 */
export const SECRET_FILE_VARIABLES: string[] = ['ADMIN_PASSWORD', 'INITIAL_USER_PASSWORD', 'JWT_SECRET', 'DB_PASSWORD', 'DATABASE_URL', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'GATEWAY_SECRET', 'VAPID_PRIVATE_KEY', 'BACKUP_DB_PASSWORD', 'BACKUP_DATABASE_URL'];

/** Longest secret file read (a key, a password or a URL, never a large file) */
const SECRET_FILE_MAX_BYTES = 16 * 1024;

/** The environment with every NAME_FILE of SECRET_FILE_VARIABLES read into NAME (a new object: process.env is not changed) */
export function withFileSecrets(env: NodeJS.ProcessEnv, names: readonly string[] = SECRET_FILE_VARIABLES): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const name of names) {
    const file = env[`${name}_FILE`]?.trim();
    if (!file) continue;
    if (env[name]?.trim()) throw new ConfigError(`${name} and ${name}_FILE are both set: keep only one of them (${name}_FILE for a Docker secret)`);
    let text: string;
    try {
      const buf = readFileSync(file);
      if (buf.length > SECRET_FILE_MAX_BYTES) throw new ConfigError(`${name}_FILE=«${file}» is too large for a secret`);
      text = buf.toString('utf8');
    } catch (e) {
      if (e instanceof ConfigError) throw e;
      throw new ConfigError(`${name}_FILE=«${file}» cannot be read (is the secret mounted in this container?)`);
    }
    // A final line break (as «echo» or an editor leaves it) is not part of the secret
    out[name] = text.replace(/\r?\n$/, '');
  }
  return out;
}

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): ServerConfig {
  const env = withFileSecrets(rawEnv);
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
  const corsOrigins = corsOriginsFrom(env['CORS_ORIGINS'], 'CORS_ORIGINS');
  const gatewaySecret = env['GATEWAY_SECRET']?.trim() || null;
  if (gatewaySecret && gatewaySecret.length < JWT_SECRET_MIN) throw new ConfigError(`GATEWAY_SECRET must have at least ${JWT_SECRET_MIN} characters (or leave it empty to have one generated)`);
  // The gateway writes it into its configuration: only characters that cannot change its meaning
  if (gatewaySecret && !/^[A-Za-z0-9_-]+$/.test(gatewaySecret)) throw new ConfigError('GATEWAY_SECRET may only have letters A-Z, digits, «-» and «_»');
  const s3 = s3Config(env);

  const jwtSecret = env['JWT_SECRET']?.trim() || null;
  if (jwtSecret && jwtSecret.length < JWT_SECRET_MIN) throw new ConfigError(`JWT_SECRET must have at least ${JWT_SECRET_MIN} characters (or leave it empty to have one generated)`);

  let allowedHosts: AllowedHosts;
  try {
    allowedHosts = parseAllowedHosts(env['ALLOWED_HOSTS']);
  } catch (e) {
    throw new ConfigError(`ALLOWED_HOSTS: ${e instanceof Error ? e.message : String(e)}`);
  }
  const urls = publicUrls(env, allowedHosts, corsOrigins);

  const ipFile = env['IP_COUNTRY_FILE']?.trim();
  const earlyReplyMs = int(env['OPS_EARLY_REPLY_MS'], OPS.earlyReplyMs, OPS.minMs, OPS.maxMs);
  // AP2_TIMEOUT_AUMENTAR: the «in progress» answer must reach the gateway before its idle read closes
  // the request (.env is shared by compose.yml: the API sees GATEWAY_PROXY_TIMEOUT too)
  const gatewayMs = nginxTimeMs(env['GATEWAY_PROXY_TIMEOUT']);
  if (gatewayMs !== null && earlyReplyMs >= gatewayMs) urls.warnings.push(`OPS_EARLY_REPLY_MS (${earlyReplyMs} ms) is not below GATEWAY_PROXY_TIMEOUT (${gatewayMs} ms): slow changes would end in a 504 of the gateway instead of «in progress». Lower OPS_EARLY_REPLY_MS or raise GATEWAY_PROXY_TIMEOUT`);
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
    publicUrl: urls.app,
    apiAddresses: urls.api,
    apiBasePath: urls.apiPath,
    cookieSameSite: urls.sameSite,
    credentialedOrigins: urls.credentialed,
    warnings: urls.warnings,
    allowedHosts,
    trustProxy: bool(env['TRUST_PROXY'], true),
    vapid: {
      publicKey: env['VAPID_PUBLIC_KEY']?.trim() || null,
      privateKey: env['VAPID_PRIVATE_KEY']?.trim() || null,
      subject: env['VAPID_SUBJECT']?.trim() || null,
    },
    maxUploadBytes: int(env['MAX_UPLOAD_BYTES'], FILE_LIMITS.yamlBytes, UPLOAD_BYTES_MIN, UPLOAD_BYTES_MAX),
    transportMaxBytes: parseBodySize(env['GATEWAY_BODY_MAX'], TRANSPORT_DEFAULT_BYTES),
    maxSteps: int(env['PLAN_STEPS_MAX'], PLAN_STEPS_DEFAULT, STEPS_MIN, STEPS_MAX),
    ipCountryFile: ipFile === '' ? null : resolve(ipFile ?? join(dirname(process.argv[1] ?? '.'), IP_COUNTRY.dataFile)),
    ack: { minorMs: ackMinor, majorMs: Math.max(ackMajor, ackMinor) },
    ops: {
      earlyReplyMs,
      flexMs: int(env['OPS_FLEX_MS'], OPS.flexMs, 0, OPS.maxMs),
      pollMs: int(env['OPS_POLL_MS'], OPS.pollMs, OPS.minMs, OPS.maxMs),
      pollWindowMs: int(env['OPS_POLL_WINDOW_MS'], OPS.pollWindowMs, OPS.minMs, OPS.maxMs),
    },
    syncIntervalMs: syncS * SECOND_MS,
    quota: { bytes: quotaMb * MIB, warnBytes: warnMb * MIB },
    registration: bool(env['REGISTRATION_ENABLED'], true),
    activityLog: activityLogConfig(env),
    corsOrigins,
    gatewaySecret,
    gatewayKeyFile: env['GATEWAY_KEY_FILE']?.trim() || SERVER.gatewayKeyFile,
    gatewayRequired: bool(env['GATEWAY_REQUIRED'], false),
    s3,
    share: { baseUrl: urls.app ? `${urls.app}${SHARES.routePrefix}` : null },
    secrets: secretsConfig(env),
    backup: loadBackupConfig(env, db),
  };
}

/**
 * CORS_ORIGINS (or the list of the administration): «*» (any origin, without credentials) or origins
 * separated by commas (scheme://host[:port]; app schemes such as capacitor://localhost too).
 */
export function corsOriginsFrom(raw: string | undefined, name: string): '*' | string[] {
  const v = (raw ?? '*').trim();
  if (v === '' || v === '*') return '*';
  const list = [...new Set(v.split(/[\s,]+/).map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean))];
  if (list.includes('*')) return '*';
  for (const o of list) if (o.length > 300 || (!/^https?:\/\/[^\s/]+$/.test(o) && !/^[a-z][a-z0-9+.-]*:\/\/[^\s]*$/.test(o))) throw new ConfigError(`${name}: «${o.slice(0, 300)}» is not an origin (scheme://host[:port])`);
  return list;
}

/** AP2_LOG_RODANTE: how many actions the rolling activity log keeps (of each account, of the administration) */
export function activityLogConfig(env: NodeJS.ProcessEnv): { userKeep: number; adminKeep: number; adminPerUser: number } {
  const userKeep = int(env['ACTIVITY_LOG_USER_MAX'], AUDIT_LOG.userKeep, AUDIT_LOG.keepMin, AUDIT_LOG.keepMax);
  const adminKeep = int(env['ACTIVITY_LOG_ADMIN_MAX'], AUDIT_LOG.adminKeep, AUDIT_LOG.keepMin, AUDIT_LOG.keepMax);
  const adminPerUser = int(env['ACTIVITY_LOG_ADMIN_PER_USER'], Math.min(AUDIT_LOG.adminPerUser, userKeep), 0, AUDIT_LOG.keepMax);
  if (adminPerUser > userKeep) throw new ConfigError(`ACTIVITY_LOG_ADMIN_PER_USER=${adminPerUser} is more than ACTIVITY_LOG_USER_MAX=${userKeep}: an account keeps only that many actions`);
  return { userKeep, adminKeep, adminPerUser };
}

/** An nginx time («13s», «19500ms», «1m», «1h», a bare number is seconds) in ms; null when empty or not understood */
export function nginxTimeMs(raw: string | undefined): number | null {
  const m = /^(\d{1,7})(ms|s|m|h)?$/.exec((raw ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] ?? 's';
  return unit === 'ms' ? n : unit === 's' ? n * SECOND_MS : unit === 'm' ? n * 60 * SECOND_MS : n * 3600 * SECOND_MS;
}

/** scheme://host[:port] of an absolute http(s) address */
export function originOf(url: string): string {
  const m = /^(https?:\/\/[^/?#]+)/i.exec(url);
  return (m?.[1] ?? url).toLowerCase();
}

/** The host of an origin (without the port), for ALLOWED_HOSTS */
function hostOfUrl(url: string): string {
  return originOf(url).replace(/^https?:\/\//, '');
}

/**
 * AP2_URL_SERVICIOS: the public addresses (what browsers and other clients use), apart from the
 * internal ones of the services (db, s3, backend…, which never leave the Docker networks).
 *   PUBLIC_APP_URL   the site, e.g. https://plan.example.com (shared links: …/shr/{token})
 *   PUBLIC_API_URL   AP2_API_CADENA: the addresses of the API, tried in this order until one of them
 *                    answers as this same API (checked with its identity): «self» (the address the
 *                    site is opened on) and origins such as https://api.example.com or
 *                    http://10.0.0.5:8080. Empty: «self». On another origin the app keeps its session
 *                    as «Authorization: Bearer» (no third-party cookie involved).
 *   API_BASE_PATH    AP2_API_RUTA: the path of the API on every address, «/api/» or below it
 *                    («/api/beta/v1/»). Only in .env: the API belongs to its database.
 *   SESSION_COOKIE_SAMESITE  lax (default) | strict | none (HTTPS only)
 * Invalid combinations stop the start with a message that names the setting to change.
 */
export function publicUrls(env: NodeJS.ProcessEnv, allowedHosts: AllowedHosts, corsOrigins: '*' | string[]): { app: string | null; api: string[]; apiPath: string; sameSite: CookieSameSite; credentialed: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const v = env['PUBLIC_APP_URL']?.trim().replace(/\/+$/, '') || null;
  if (v) {
    if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~%/-]*)?$/i.test(v)) throw new ConfigError(`PUBLIC_APP_URL=«${v}» must be an address like https://plan.example.com (a path is allowed: https://example.com/plan), without query or fragment`);
    if (!allowedHosts.any && !isHostAllowed(allowedHosts, hostOfUrl(v))) throw new ConfigError(`PUBLIC_APP_URL=«${v}»: its host is not in ALLOWED_HOSTS, so every request to it would be refused. Add «${hostOfUrl(v)}» to ALLOWED_HOSTS`);
  }
  const app = v;
  const api = apiAddressesFrom(env['PUBLIC_API_URL'], allowedHosts, 'PUBLIC_API_URL');
  const apiPath = normalizeApiBasePath(env['API_BASE_PATH']);
  if (apiPath === null) throw new ConfigError(`API_BASE_PATH=«${env['API_BASE_PATH']}» must be /api/ or a path below it made of letters, digits, «.», «_», «-» or «~» (for example /api/beta/v1/), at most ${API_ROUTE.basePathMax} characters`);
  // Browsers never call an http:// address from a page opened over https:// (mixed content)
  if (app?.startsWith('https://')) {
    const plain = api.filter((a) => a.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(a));
    if (plain.length) warnings.push(`PUBLIC_API_URL: ${plain.join(', ')} ${plain.length === 1 ? 'is' : 'are'} http:// while PUBLIC_APP_URL is https://: browsers skip ${plain.length === 1 ? 'it' : 'them'} on pages opened over https (mixed content). They still serve pages opened over http`);
  }

  const rawSameSite = (env['SESSION_COOKIE_SAMESITE']?.trim().toLowerCase() || 'lax') as CookieSameSite;
  if (!['lax', 'strict', 'none'].includes(rawSameSite)) throw new ConfigError(`SESSION_COOKIE_SAMESITE=«${env['SESSION_COOKIE_SAMESITE']}» must be lax, strict or none`);
  // Browsers only keep «SameSite=None» cookies marked Secure, which travel only over HTTPS
  if (rawSameSite === 'none' && !app?.startsWith('https://')) throw new ConfigError('SESSION_COOKIE_SAMESITE=none needs PUBLIC_APP_URL with https://: browsers drop SameSite=None cookies that are not Secure');
  // The site's origin is always credentialed: it never has to be repeated in CORS_ORIGINS
  const credentialed = [...new Set([...(app ? [originOf(app)] : []), ...(corsOrigins === '*' ? [] : corsOrigins.map((o) => o.toLowerCase()))])];
  return { app, api, apiPath, sameSite: rawSameSite, credentialed, warnings };
}

/**
 * The addresses of the API of a list (PUBLIC_API_URL or the administration): «self» and origins, at
 * most API_ROUTE.addressesMax, each of them on an allowed host. Empty: ['self'].
 */
export function apiAddressesFrom(raw: string | undefined, allowedHosts: AllowedHosts, name: string): string[] {
  const { addresses, invalid } = parseApiAddresses(raw);
  if (invalid.length) throw new ConfigError(`${name}: «${invalid[0]}» is not «self» nor an address like https://api.example.com or http://10.0.0.5:8080 (only scheme, host and port: the path is API_BASE_PATH)`);
  if (addresses.length > API_ROUTE.addressesMax) throw new ConfigError(`${name} lists ${addresses.length} addresses: at most ${API_ROUTE.addressesMax}`);
  for (const a of addresses) {
    if (a === API_ROUTE.self || allowedHosts.any) continue;
    if (!isHostAllowed(allowedHosts, hostOfUrl(a))) throw new ConfigError(`${name}: the host of «${a}» is not in ALLOWED_HOSTS, so every request to it would be refused. Add «${hostOfUrl(a)}» to ALLOWED_HOSTS`);
  }
  return addresses.length ? addresses : [API_ROUTE.self];
}
