import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config/env.ts';
import { cookieOriginAllowed } from '../src/http/app.ts';
import { BackupFiles } from '../src/services/backups.ts';
import { startApp, ANA } from './helpers.ts';

const BASE = { ADMIN_USERNAME: 'operator', ADMIN_PASSWORD: 'an-administrator-password', IP_COUNTRY_FILE: '' };
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function temporarySecret(value: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'action-plan-secret-'));
  folders.push(dir);
  const file = join(dir, 'secret');
  writeFileSync(file, value, { mode: 0o600 });
  return file;
}

describe('Swarm secret files and origin safety', () => {
  it('reads private values from file without truncating punctuation, and forbids ambiguous configuration', () => {
    const file = temporarySecret('another-password!#-123\n');
    expect(loadConfig({ ...BASE, ADMIN_PASSWORD: undefined, ADMIN_PASSWORD_FILE: file }).admin.password).toBe('another-password!#-123');
    expect(() => loadConfig({ ...BASE, ADMIN_PASSWORD: 'set', ADMIN_PASSWORD_FILE: file })).toThrow(/cannot both/);
    expect(() => loadConfig({ ...BASE, ADMIN_PASSWORD: undefined, ADMIN_PASSWORD_FILE: '/unavailable/secret' })).toThrow(/cannot be read/);
    expect(() => loadConfig({ ...BASE, ADMIN_PASSWORD: undefined, ADMIN_PASSWORD_FILE: temporarySecret('two\nlines\n') })).toThrow(/one nonempty line/);
  });
  it('keeps S3 and database credentials out of container environment configuration', () => {
    const cfg = loadConfig({
      ...BASE,
      DB_PASSWORD_FILE: temporarySecret('db-password-#423'),
      S3_ENDPOINT: 'https://storage.example.net', S3_BUCKET: 'plan-bucket',
      S3_ACCESS_KEY_FILE: temporarySecret('access-Key43'),
      S3_SECRET_KEY_FILE: temporarySecret('secret-Key98'),
      LOCAL_BACKUP_FILES: 'false',
      SHUTDOWN_GRACE_MS: '110000',
    });
    expect(cfg.db.password).toBe('db-password-#423');
    expect(cfg.s3?.secretKey).toBe('secret-Key98');
    expect(cfg.localBackupFiles).toBe(false);
    expect(cfg.shutdownGraceMs).toBe(110000);
  });
  it('accepts credentialed split origin only with an explicit HTTPS allowlist', () => {
    expect(() => loadConfig({ ...BASE, CROSS_ORIGIN_COOKIES: 'true', CORS_ORIGINS: '*' })).toThrow(/explicit HTTPS/);
    expect(() => loadConfig({ ...BASE, CROSS_ORIGIN_COOKIES: 'true', CORS_ORIGINS: 'http://plan.example.net' })).toThrow(/explicit HTTPS/);
    const cfg = loadConfig({ ...BASE, CROSS_ORIGIN_COOKIES: 'true', CORS_ORIGINS: 'https://plan.example.net' });
    expect(cfg.crossOriginCookies).toBe(true);
    expect(cookieOriginAllowed('https://plan.example.net', 'api.example.net', cfg.corsOrigins, true)).toBe(true);
    expect(cookieOriginAllowed('https://attacker.example.net', 'api.example.net', cfg.corsOrigins, true)).toBe(false);
    expect(cookieOriginAllowed(undefined, 'api.example.net', cfg.corsOrigins, true)).toBe(false);
    expect(cookieOriginAllowed('https://api.example.net', 'api.example.net', cfg.corsOrigins, true)).toBe(true);
  });
  it('does not allow a wildcard CORS response to carry credentials', async () => {
    const t = await startApp();
    try {
      const response = await t.client().get('/api/config', { origin: 'https://other.example.net' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe('*');
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    } finally { await t.close(); }
  });
  it('denies cookie CSRF from foreign origins while permitting approved origins and native bearer clients', async () => {
    const t = await startApp({ CROSS_ORIGIN_COOKIES: 'true', CORS_ORIGINS: 'https://plan.example.net', ALLOWED_HOSTS: 'localhost,api.example.net' });
    try {
      const client = await t.login(ANA);
      const denied = await client.post('/api/auth/logout', {}, { origin: 'https://evil.example.net' });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error.code).toBe('origin-not-allowed');
      const accepted = await client.post('/api/auth/logout', {}, { origin: 'https://plan.example.net' });
      expect(accepted.statusCode).toBe(204);
    } finally { await t.close(); }
  });
  it('has distinct liveness and PostgreSQL-backed readiness', async () => {
    const t = await startApp();
    try {
      expect((await t.client().get('/api/live')).statusCode).toBe(204);
      expect((await t.client().get('/api/ready')).statusCode).toBe(204);
    } finally { await t.close(); }
  });
  it('does not write misleading local per-replica backups in stateless mode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plan-no-local-backup-'));
    folders.push(dir);
    const backup = new BackupFiles(dir, { info: () => undefined, warn: () => undefined, error: () => undefined }, false);
    let calls = 0;
    backup.source = async () => { calls++; return { username: 'ana', yaml: 'format: 8\n' }; };
    backup.schedule(10);
    await backup.write(10);
    await backup.flushAll();
    expect(calls).toBe(0);
  });
});
