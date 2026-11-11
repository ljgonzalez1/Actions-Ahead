import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config/env.ts';
import { cookieOriginAllowed } from '../src/http/app.ts';
import { BackupFiles } from '../src/services/backups.ts';
import { startApp, ANA, quiet } from './helpers.ts';

const BASE = { ADMIN_USERNAME: 'operator', ADMIN_PASSWORD: 'an-administrator-password', IP_COUNTRY_FILE: '' };
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

describe('Docker Compose configuration and browser-origin security', () => {
  it('takes administrator credentials from environment without truncating punctuation', () => {
    const cfg = loadConfig({ ...BASE, ADMIN_PASSWORD: 'another-password!#-123' });
    expect(cfg.admin.password).toBe('another-password!#-123');
    expect(() => loadConfig({ ...BASE, ADMIN_PASSWORD: '' })).toThrow(/go together/);
    expect(() => loadConfig({ ...BASE, DB_CLIENT: 'mysql' })).toThrow(/DB_CLIENT/);
  });

  it('accepts complete PostgreSQL and S3 credentials and rejects incomplete S3 settings', () => {
    const cfg = loadConfig({
      ...BASE,
      DB_PASSWORD: 'db-password-#423',
      S3_ENDPOINT: 'https://storage.example.net', S3_BUCKET: 'plan-bucket',
      S3_ACCESS_KEY: 'access-Key43', S3_SECRET_KEY: 'secret-Key98',
    });
    expect(cfg.db.password).toBe('db-password-#423');
    expect(cfg.s3?.secretKey).toBe('secret-Key98');
    expect(() => loadConfig({ ...BASE, S3_ENDPOINT: 'https://storage.example.net' })).toThrow(/S3_BUCKET/);
  });

  it('allows cookie writes only from the request origin or an explicit trusted origin', () => {
    const allowed = ['https://plan.example.net'];
    expect(cookieOriginAllowed('https://plan.example.net', 'https', 'api.example.net', allowed)).toBe(true);
    expect(cookieOriginAllowed('https://attacker.example.net', 'https', 'api.example.net', allowed)).toBe(false);
    expect(cookieOriginAllowed('https://api.example.net', 'https', 'api.example.net', allowed)).toBe(true);
    expect(cookieOriginAllowed('https://attacker.example.net', 'https', 'api.example.net', '*')).toBe(false);
    expect(cookieOriginAllowed('null', 'https', 'api.example.net', allowed)).toBe(false);
    expect(cookieOriginAllowed(undefined, 'https', 'api.example.net', allowed)).toBe(true);
    expect(cookieOriginAllowed('http://localhost:8080', 'http', 'localhost:8080', '*')).toBe(true);
    expect(cookieOriginAllowed('http://localhost:8080', 'http', 'localhost', '*')).toBe(false);
  });

  it('uses a literal wildcard CORS response without credential sharing', async () => {
    const app = await startApp({ CORS_ORIGINS: '*' });
    try {
      const response = await app.client().get('/api/config', { origin: 'https://other.example.net' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe('*');
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    } finally { await app.close(); }
  });

  it('rejects foreign cookie requests, but accepts trusted origins and native bearer clients', async () => {
    const app = await startApp({ CORS_ORIGINS: 'https://plan.example.net' });
    try {
      const user = await app.login(ANA);
      const denied = await user.post('/api/auth/logout', {}, { origin: 'https://evil.example.net' });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error.code).toBe('forbidden');
      const sessionJwt = user.cookie;
      const accepted = await user.post('/api/auth/logout', {}, { origin: 'https://plan.example.net' });
      expect(accepted.statusCode).toBe(204);
      const native = app.client();
      native.bearer = sessionJwt;
      const update = await native.put('/api/me/locale', { locale: 'en_GB' }, { origin: 'https://evil.example.net' });
      expect(update.statusCode).toBe(200);
    } finally { await app.close(); }
  });

  it('uses the supported ping and database-backed health endpoints', async () => {
    const app = await startApp();
    try {
      expect((await app.client().get('/api/ping')).statusCode).toBe(204);
      const result = await app.client().get('/api/health');
      expect(result.statusCode).toBe(200);
      expect(result.json().db).toBe('up');
    } finally { await app.close(); }
  });

  it('persists the local YAML backup in the single-host Compose configuration', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'action-plan-compose-backup-'));
    folders.push(folder);
    const backup = new BackupFiles(folder, quiet);
    let calls = 0;
    backup.source = async () => { calls++; return { username: 'ana', yaml: 'format: 8\n' }; };
    backup.schedule(10);
    await backup.flushAll();
    expect(calls).toBe(1);
    expect(readFileSync(join(folder, 'tasks.ana.yaml'), 'utf8')).toBe('format: 8\n');
  });
});
