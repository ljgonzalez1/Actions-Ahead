import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import type { DbConfig } from '../../config/env.ts';
import { pgClientOptions } from '../../db/connection.ts';

const run = promisify(execFile);

export function backupInteger(value: string | undefined, fallback: number, min: number, max: number): number {
  const number = value ? Number(value) : fallback;
  if (!Number.isInteger(number) || number < min || number > max) throw new Error('Invalid backup interval or port');
  return number;
}

export function backupDestination(source: DbConfig, env: NodeJS.ProcessEnv) {
  const sslMode = env['BACKUP_TARGET_SSLMODE'] || 'disable';
  const target: DbConfig = {
    ...source, url: null, host: env['BACKUP_HOST'] || 'backup-db', port: backupInteger(env['BACKUP_PORT'], 5432, 1, 65535),
    database: env['BACKUP_DB_NAME'] || 'plan_backup', user: env['BACKUP_DB_USER'] || 'plan_backup', password: env['BACKUP_DB_PASSWORD'] || '',
    ssl: sslMode === 'verify-full' ? 'require' : sslMode === 'require' ? 'on' : 'off',
  };
  const name = `${target.host}:${target.port}/${target.database}`;
  if (!target.password || env['BACKUP_CONFIRM_TARGET'] !== name) throw new Error('Confirm the dedicated destination using BACKUP_CONFIRM_TARGET=host:port/database');
  if (!['disable', 'require', 'verify-full'].includes(sslMode)) throw new Error('Invalid backup PostgreSQL TLS mode');
  return { target, name, sslMode };
}

export function backupConnection(cfg: DbConfig, applicationName: string): pg.Client {
  const client = new pg.Client({ ...pgClientOptions(cfg), connectionTimeoutMillis: 6500, application_name: applicationName });
  // A dropped connection is reported by the next command and the worker reconnects.
  client.on('error', () => undefined);
  return client;
}

export function postgresEnvironment(cfg: DbConfig, sslMode?: string): NodeJS.ProcessEnv {
  const ssl = sslMode || (cfg.ssl === 'off' ? 'disable' : cfg.ssl === 'on' ? 'require' : 'verify-full');
  if (!['disable', 'require', 'verify-full'].includes(ssl)) throw new Error('Invalid backup PostgreSQL TLS mode');
  return {
    PATH: process.env['PATH'],
    PGDATABASE: cfg.url ?? cfg.database, PGHOST: cfg.host, PGPORT: String(cfg.port), PGUSER: cfg.user,
    PGPASSWORD: cfg.password, PGCONNECT_TIMEOUT: '7', PGSSLMODE: ssl,
    PGSSLROOTCERT: ssl === 'verify-full' ? process.env['DB_SSL_CA_FILE'] || 'system' : undefined,
  };
}

/** Child process diagnostics can contain SQL text, filesystem paths or credentials. */
export async function runPostgres(command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<void> {
  try {
    await run(command, args, { env, maxBuffer: 8 * 1024 * 1024 });
  } catch {
    throw new Error(`${command} did not complete successfully`);
  }
}

export async function postgresIdentity(client: pg.Client): Promise<{ system: string; database: string }> {
  const result = await client.query<{ system: string; database: string }>(
    'select system_identifier::text as system, current_database() as database from pg_control_system()',
  );
  const identity = result.rows[0];
  if (!identity) throw new Error('Cannot verify PostgreSQL identity');
  return identity;
}

export async function verifyDestination(source: pg.Client, target: pg.Client, database: string): Promise<void> {
  const [primary, backup] = await Promise.all([postgresIdentity(source), postgresIdentity(target)]);
  if (primary.system === backup.system || backup.database !== database) throw new Error('The backup destination is not independent');
}
