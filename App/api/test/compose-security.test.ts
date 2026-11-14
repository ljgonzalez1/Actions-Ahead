import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config/env.ts';
import { cookieOriginAllowed } from '../src/http/app.ts';
import { BackupFiles } from '../src/services/backups.ts';
import { startApp, ADMIN, ANA, quiet } from './helpers.ts';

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
    // The HTTPS browser origin is authoritative when TLS was terminated before the gateway.
    expect(cookieOriginAllowed('https://plan.example.net', 'http', 'plan.example.net', '*', 'https://plan.example.net')).toBe(true);
    expect(cookieOriginAllowed('https://plan.example.net', 'http', 'internal:8080', '*', 'https://plan.example.net')).toBe(true);
    expect(cookieOriginAllowed('https://plan.example.net', 'http', 'plan.example.net', '*')).toBe(false);
    expect(cookieOriginAllowed('https://evil.example.net', 'http', 'plan.example.net', '*', 'https://plan.example.net')).toBe(false);
    expect(cookieOriginAllowed('https://plan.example.net.evil.test', 'http', 'plan.example.net', '*', 'https://plan.example.net')).toBe(false);
    expect(cookieOriginAllowed('https://plan.example.net/path', 'http', 'plan.example.net', '*', 'https://plan.example.net')).toBe(false);
    expect(cookieOriginAllowed('null', 'http', 'plan.example.net', '*', 'https://plan.example.net')).toBe(false);
  });

  it('supports browser cookie writes at http://localhost:8080 without PUBLIC_URL while rejecting foreign origins', async () => {
    const app = await startApp({ ALLOWED_HOSTS: 'localhost', PUBLIC_URL: '', CORS_ORIGINS: '*' });
    try {
      const browser = app.client();
      const headers = { host: 'localhost:8080', origin: 'http://localhost:8080' };
      expect((await browser.post('/api/auth/login', ANA, headers)).statusCode).toBe(200);
      expect((await browser.put('/api/me/locale', { locale: 'en_GB' }, headers)).statusCode).toBe(200);
      expect((await browser.put('/api/me/locale', { locale: 'fr_FR' }, { ...headers, origin: 'http://other.example.invalid:8080' })).statusCode).toBe(403);
      expect((await browser.post('/api/auth/logout', {}, headers)).statusCode).toBe(204);
      expect(browser.cookie).toBeNull();
    } finally { await app.close(); }
  });

  it('allows admin → logout → initial user → logout → admin through a TLS-terminating proxy', async () => {
    const publicUrl = 'https://plan.example.net';
    const app = await startApp({ PUBLIC_URL: publicUrl, CORS_ORIGINS: '*' });
    try {
      const browser = app.client();
      // Simulate a TLS terminator whose downstream hop is reported as HTTP.
      const headers = { origin: publicUrl, host: 'plan.example.net', 'x-forwarded-proto': 'http' };
      const first = await browser.post('/api/auth/login', ADMIN, headers);
      expect(first.statusCode).toBe(200);
      expect(String(first.headers['set-cookie'])).toMatch(/Secure/i);
      expect((await browser.put('/api/me/locale', { locale: 'en_GB' }, headers)).statusCode).toBe(200);
      const firstCookie = browser.cookie;
      const csrf = await browser.post('/api/auth/logout', {}, { ...headers, origin: 'https://attacker.example.net' });
      expect(csrf.statusCode).toBe(403);
      expect(browser.cookie).toBe(firstCookie);
      expect((await browser.post('/api/auth/logout', {}, headers)).statusCode).toBe(204);
      expect(browser.cookie).toBeNull();

      expect((await browser.post('/api/auth/login', ANA, headers)).statusCode).toBe(200);
      expect((await browser.get('/api/auth/me', headers)).json().user.username).toBe(ANA.username);
      expect((await browser.post('/api/auth/logout', {}, headers)).statusCode).toBe(204);
      expect(browser.cookie).toBeNull();

      expect((await browser.post('/api/auth/login', ADMIN, headers)).statusCode).toBe(200);
      expect((await browser.get('/api/admin/users', headers)).statusCode).toBe(200);

      // Also covers proxies that forward their internal Host instead of the public one.
      const rewritten = app.client();
      const internalHeaders = { ...headers, host: 'internal.example.net:8080' };
      const internalLogin = await rewritten.post('/api/auth/login', ANA, internalHeaders);
      expect(internalLogin.statusCode).toBe(200);
      expect(String(internalLogin.headers['set-cookie'])).toMatch(/Secure/i);
      expect((await rewritten.post('/api/auth/logout', {}, internalHeaders)).statusCode).toBe(204);
    } finally { await app.close(); }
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
