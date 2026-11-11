import { HOUR_MS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { loadConfig, type ServerConfig } from '../../src/config/env.ts';

/** AP2_BACKUP_SYNC · AP2_URL_SERVICIOS: the backup PostgreSQL is configured apart from the main one */

const base = { NODE_ENV: 'test', ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'Boss-pass-1234', IP_COUNTRY_FILE: '', DB_HOST: 'db', DB_NAME: 'plan' };
const load = (env: Record<string, string>): ServerConfig['backup'] => loadConfig({ ...base, ...env } as NodeJS.ProcessEnv).backup;

describe('AP2_BACKUP_SYNC · BACKUP_* settings', () => {
  it('is unavailable when the connection is empty (and says what is missing when only some fields are set)', () => {
    expect(load({})).toBeNull();
    expect(load({ BACKUP_DB_SSL: 'false', BACKUP_DEBOUNCE_MS: '1000' })).toBeNull();
    expect(() => load({ BACKUP_DB_NAME: 'copia' })).toThrow(/BACKUP_DB_NAME is set but BACKUP_DB_HOST/);
    expect(() => load({ BACKUP_DB_USER: 'u', BACKUP_DB_PASSWORD: 'p' })).toThrow(/are set but BACKUP_DB_HOST/);
  });

  it('reads the separate fields with the defaults (5 s idle interval, no cap, 6-hour e-mails)', () => {
    const b = load({ BACKUP_DB_HOST: 'Backup-DB', BACKUP_DB_PASSWORD: 'p' });
    expect(b).toMatchObject({ target: { host: 'backup-db', port: 5432, database: 'plan_backup', user: 'plan' }, debounceMs: 5000, maxWaitMs: null, alertIntervalMs: 6 * HOUR_MS });
    expect(b?.db).toMatchObject({ client: 'postgres', url: null, host: 'Backup-DB', ssl: 'off', password: 'p' });
  });

  it('reads a URL (it overrides the fields) and only accepts PostgreSQL', () => {
    const b = load({ BACKUP_DATABASE_URL: 'postgresql://copy:secret@pg2.internal:6543/respaldo', BACKUP_DB_SSL: 'require' });
    expect(b?.target).toEqual({ host: 'pg2.internal', port: 6543, database: 'respaldo', user: 'copy' });
    expect(b?.db.ssl).toBe('require');
    expect(() => load({ BACKUP_DATABASE_URL: 'mysql://u:p@h/db' })).toThrow(/BACKUP_DATABASE_URL must start with postgres/);
    expect(() => load({ BACKUP_DATABASE_URL: 'postgres://u:p@h' })).toThrow(/must name the host and the database/);
    expect(() => load({ BACKUP_DB_HOST: 'h', BACKUP_DB_SSL: 'maybe' })).toThrow(/BACKUP_DB_SSL=«maybe» is not valid/);
    expect(() => load({ BACKUP_DB_HOST: 'h', BACKUP_DB_SSL_CA_FILE: '/nonexistent/ca.pem' })).toThrow(/BACKUP_DB_SSL_CA_FILE/);
    expect(() => load({ BACKUP_DB_HOST: 'h', BACKUP_DB_NAME: 'bad name' })).toThrow(/BACKUP_DB_NAME/);
  });

  it('refuses the main database as its own backup', () => {
    expect(() => load({ BACKUP_DB_HOST: 'DB', BACKUP_DB_NAME: 'plan' })).toThrow(/points to the main database/);
    expect(load({ BACKUP_DB_HOST: 'db', BACKUP_DB_NAME: 'plan_copy' })?.target.database).toBe('plan_copy');
  });

  it('checks the timings at their edges', () => {
    expect(load({ BACKUP_DB_HOST: 'h', BACKUP_DEBOUNCE_MS: '100' })?.debounceMs).toBe(100);
    expect(() => load({ BACKUP_DB_HOST: 'h', BACKUP_DEBOUNCE_MS: '99' })).toThrow(/BACKUP_DEBOUNCE_MS=99 is out of range/);
    expect(() => load({ BACKUP_DB_HOST: 'h', BACKUP_DEBOUNCE_MS: '5s' })).toThrow(/whole number of milliseconds/);
    expect(load({ BACKUP_DB_HOST: 'h', BACKUP_MAX_WAIT_MS: '0' })?.maxWaitMs).toBeNull();
    expect(load({ BACKUP_DB_HOST: 'h', BACKUP_MAX_WAIT_MS: '5000' })?.maxWaitMs).toBe(5000);
    expect(() => load({ BACKUP_DB_HOST: 'h', BACKUP_MAX_WAIT_MS: '4999' })).toThrow(/shorter than BACKUP_DEBOUNCE_MS/);
    expect(load({ BACKUP_DB_HOST: 'h', BACKUP_ALERT_INTERVAL_H: '1' })?.alertIntervalMs).toBe(HOUR_MS);
    expect(() => load({ BACKUP_DB_HOST: 'h', BACKUP_ALERT_INTERVAL_H: '0' })).toThrow(/BACKUP_ALERT_INTERVAL_H=0 is out of range/);
    expect(() => load({ BACKUP_DB_HOST: 'h', BACKUP_ALERT_INTERVAL_H: '169' })).toThrow(/out of range/);
  });
});
