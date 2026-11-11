import { BACKUP, DATABASE, HOUR_MS } from '@plan/config';
import { readFileSync } from 'node:fs';
import { clientFrom, ConfigError, sslFrom, type DbConfig } from '../config/env.ts';

/**
 * Settings of the backup PostgreSQL (AP2_BACKUP_SYNC, AP2_URL_SERVICIOS): a connection separate from
 * the main one, with the same PostgreSQL-only rules (a retired engine stops the start), plus the
 * timings of the copy and of the e-mails. Empty connection settings = the feature is unavailable
 * (the panel says so). Whether the backup is enabled is NOT here: the administrator switches it in
 * the panel and the state lives in the main database.
 *
 *   BACKUP_DATABASE_URL         postgres://user:password@host:5432/name (overrides the fields below)
 *   BACKUP_DB_HOST · BACKUP_DB_PORT · BACKUP_DB_NAME · BACKUP_DB_USER · BACKUP_DB_PASSWORD
 *   BACKUP_DB_SSL               false · true · require · aws-rds (like DB_SSL)
 *   BACKUP_DB_SSL_CA_FILE       PEM file of a private certificate authority
 *   BACKUP_DEBOUNCE_MS          idle interval after the last commit (default 5000)
 *   BACKUP_MAX_WAIT_MS          optional cap under sustained load (empty or 0: off; at least the idle interval)
 *   BACKUP_ALERT_INTERVAL_H     hours between two e-mails about the same stall (default 6)
 */

export interface BackupTarget {
  host: string;
  port: number;
  database: string;
  user: string;
}

export interface BackupConfig {
  db: DbConfig;
  /** Where the copy goes (shown in the panel; the admin types the database name to confirm it) */
  target: BackupTarget;
  debounceMs: number;
  /** null: no cap (only the idle interval decides) */
  maxWaitMs: number | null;
  alertIntervalMs: number;
}

const FIELD_VARS = ['BACKUP_DB_PORT', 'BACKUP_DB_NAME', 'BACKUP_DB_USER', 'BACKUP_DB_PASSWORD', 'BACKUP_DB_SSL', 'BACKUP_DB_SSL_CA_FILE'] as const;
const DB_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_$-]{0,62}$/;
const PORT_MAX = 65_535;

/** A whole number from .env within bounds; an invalid or out-of-range value stops the start */
function boundedInt(env: NodeJS.ProcessEnv, name: string, def: number, min: number, max: number, unit: string): number {
  const raw = env[name]?.trim() ?? '';
  if (!raw) return def;
  if (!/^\d+$/.test(raw)) throw new ConfigError(`${name}=«${raw}» must be a whole number of ${unit} (between ${min} and ${max})`);
  const n = Number.parseInt(raw, 10);
  if (n < min || n > max) throw new ConfigError(`${name}=${n} is out of range: use between ${min} and ${max} ${unit}`);
  return n;
}

function targetOfUrl(url: string, variable: string): BackupTarget {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ConfigError(`${variable} is not a valid address: use postgres://user:password@host:5432/name`);
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!parsed.hostname || !database) throw new ConfigError(`${variable} must name the host and the database: postgres://user:password@host:5432/name`);
  return { host: parsed.hostname.toLowerCase(), port: parsed.port ? Number.parseInt(parsed.port, 10) : DATABASE.defaultPorts.postgres, database, user: decodeURIComponent(parsed.username) };
}

const sameDatabase = (a: BackupTarget, b: BackupTarget): boolean => a.host === b.host && a.port === b.port && a.database === b.database;

function mainTarget(main: DbConfig): BackupTarget {
  if (main.url) {
    try {
      return targetOfUrl(main.url, 'DATABASE_URL');
    } catch {
      return { host: '', port: 0, database: '', user: '' };
    }
  }
  return { host: main.host.toLowerCase(), port: main.port, database: main.database, user: main.user };
}

/** The backup settings of .env (null when BACKUP_DATABASE_URL and BACKUP_DB_HOST are empty) */
export function loadBackupConfig(env: NodeJS.ProcessEnv, main: DbConfig): BackupConfig | null {
  const url = env['BACKUP_DATABASE_URL']?.trim() || null;
  const host = env['BACKUP_DB_HOST']?.trim() || '';
  if (!url && !host) {
    const stray = FIELD_VARS.filter((k) => env[k]?.trim() && k !== 'BACKUP_DB_SSL');
    if (stray.length)
      throw new ConfigError(`${stray.join(', ')} ${stray.length > 1 ? 'are' : 'is'} set but BACKUP_DB_HOST (or BACKUP_DATABASE_URL) is empty: set the host of the backup PostgreSQL, or empty every BACKUP_DB_* setting to leave the backup unavailable`);
    return null;
  }
  const client = clientFrom(undefined, url, 'BACKUP_DB_CLIENT', 'BACKUP_DATABASE_URL');
  const caFile = env['BACKUP_DB_SSL_CA_FILE']?.trim() || null;
  let sslCa: string | null = null;
  if (caFile) {
    try {
      sslCa = readFileSync(caFile, 'utf8');
    } catch {
      throw new ConfigError(`BACKUP_DB_SSL_CA_FILE: «${caFile}» cannot be read`);
    }
  }
  const database = env['BACKUP_DB_NAME']?.trim() || 'plan_backup';
  if (!url && !DB_NAME_PATTERN.test(database)) throw new ConfigError(`BACKUP_DB_NAME=«${database}» is not a database name (letters, digits, «_», «$» or «-», up to 63)`);
  const db: DbConfig = {
    client,
    url,
    host,
    port: boundedInt(env, 'BACKUP_DB_PORT', DATABASE.defaultPorts.postgres, 1, PORT_MAX, 'port'),
    database,
    user: env['BACKUP_DB_USER']?.trim() || 'plan',
    password: env['BACKUP_DB_PASSWORD'] ?? '',
    ssl: sslFrom(env['BACKUP_DB_SSL'], 'BACKUP_DB_SSL'),
    sslCa,
    poolMax: BACKUP.poolMax,
  };
  const target = url ? targetOfUrl(url, 'BACKUP_DATABASE_URL') : { host: host.toLowerCase(), port: db.port, database, user: db.user };
  if (sameDatabase(target, mainTarget(main))) throw new ConfigError(`The backup points to the main database (${target.host}:${target.port}/${target.database}): BACKUP_* must name a separate PostgreSQL database`);

  const debounceMs = boundedInt(env, 'BACKUP_DEBOUNCE_MS', BACKUP.debounceMsDefault, BACKUP.debounceMsMin, BACKUP.debounceMsMax, 'milliseconds');
  const maxWaitRaw = boundedInt(env, 'BACKUP_MAX_WAIT_MS', 0, 0, BACKUP.maxWaitMsMax, 'milliseconds');
  if (maxWaitRaw > 0 && maxWaitRaw < debounceMs) throw new ConfigError(`BACKUP_MAX_WAIT_MS=${maxWaitRaw} is shorter than BACKUP_DEBOUNCE_MS=${debounceMs}: the cap must be at least the idle interval (or 0 to turn it off)`);
  const alertH = boundedInt(env, 'BACKUP_ALERT_INTERVAL_H', BACKUP.alertIntervalHDefault, BACKUP.alertIntervalHMin, BACKUP.alertIntervalHMax, 'hours');
  return { db, target, debounceMs, maxWaitMs: maxWaitRaw > 0 ? maxWaitRaw : null, alertIntervalMs: alertH * HOUR_MS };
}

/** «host:port/name» (never the password): what the panel shows as the target */
export const describeTarget = (t: BackupTarget): string => `${t.host}:${t.port}/${t.database}`;
