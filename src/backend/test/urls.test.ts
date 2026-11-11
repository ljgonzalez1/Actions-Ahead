import type { ShareInfo } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, originOf } from '../src/config/env.ts';
import { buildShareUrl } from '../src/services/shares.ts';
import { ANA, codeOf, startApp, type TestApp } from './helpers.ts';

/**
 * AP2_URL_SERVICIOS and AP2_COMPARTIR_RUTA: public addresses of the site and of the API (same origin
 * or separate origins), apart from the internal hosts of the services; CORS with credentials only
 * for exact origins; CSRF for changes signed in with the cookie; shared links under /shr/{token}.
 */

const BASE = { ADMIN_USERNAME: 'root', ADMIN_PASSWORD: 'any password works here', DATA_DIR: '/tmp/plan-test-data', IP_COUNTRY_FILE: '' };
const load = (env: Record<string, string>) => loadConfig({ ...BASE, ...env } as NodeJS.ProcessEnv);
const fails = (env: Record<string, string>): string => {
  try {
    load(env);
    return '';
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as Error).message;
  }
};

describe('AP2_URL_SERVICIOS · public addresses in .env', () => {
  it('same origin (the default): no public address is required and nothing is credentialed cross-origin', () => {
    const c = load({});
    expect(c.publicUrl).toBeNull();
    expect(c.publicApiUrl).toBeNull();
    expect(c.cookieSameSite).toBe('lax');
    expect(c.credentialedOrigins).toEqual([]);
    expect(c.share.baseUrl).toBeNull();
    expect(c.warnings).toEqual([]);
  });

  it('same origin behind one proxy: PUBLIC_APP_URL only, the API is …/api/ of the same origin', () => {
    const c = load({ PUBLIC_APP_URL: 'https://plan.example.com/' });
    expect(c.publicUrl).toBe('https://plan.example.com');
    expect(c.publicApiUrl).toBeNull();
    expect(c.credentialedOrigins).toEqual(['https://plan.example.com']);
    expect(c.share.baseUrl).toBe('https://plan.example.com/shr');
    // An API address equal to the site's origin is the same origin
    expect(load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://PLAN.example.com' }).publicApiUrl).toBeNull();
  });

  it('separate origins on the same site: the API knows the exact origin of the site', () => {
    const c = load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.com', CORS_ORIGINS: 'https://intranet.example.com' });
    expect(c.publicApiUrl).toBe('https://api.example.com');
    expect(c.credentialedOrigins).toEqual(['https://plan.example.com', 'https://intranet.example.com']);
    expect(c.warnings).toEqual([]);
  });

  it('separate sites: warns that Lax cookies do not travel; «none» needs HTTPS on both addresses', () => {
    const lax = load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.net' });
    expect(lax.warnings.join(' ')).toMatch(/SESSION_COOKIE_SAMESITE=none/);
    const none = load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.net', SESSION_COOKIE_SAMESITE: 'None' });
    expect(none.cookieSameSite).toBe('none');
    expect(none.warnings).toEqual([]);
    expect(fails({ PUBLIC_APP_URL: 'http://plan.example.com', PUBLIC_API_URL: 'https://api.example.net', SESSION_COOKIE_SAMESITE: 'none' })).toMatch(/SESSION_COOKIE_SAMESITE=none needs .*https/);
    expect(fails({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'http://api.example.net', SESSION_COOKIE_SAMESITE: 'none' })).toMatch(/https/);
    expect(fails({ SESSION_COOKIE_SAMESITE: 'none' })).toMatch(/PUBLIC_APP_URL/);
    expect(fails({ SESSION_COOKIE_SAMESITE: 'sometimes' })).toMatch(/SESSION_COOKIE_SAMESITE=«sometimes» must be lax, strict or none/);
  });

  it('refuses invalid combinations at start, naming the setting to change', () => {
    expect(fails({ PUBLIC_API_URL: 'https://api.example.com' })).toMatch(/PUBLIC_API_URL is set but PUBLIC_APP_URL is empty/);
    expect(fails({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.com/api' })).toMatch(/PUBLIC_API_URL=.*only scheme, host and port/);
    expect(fails({ PUBLIC_APP_URL: 'plan.example.com' })).toMatch(/PUBLIC_APP_URL=/);
    expect(fails({ PUBLIC_APP_URL: 'https://plan.example.com/?x=1' })).toMatch(/without query or fragment/);
    expect(fails({ PUBLIC_APP_URL: 'ftp://plan.example.com' })).toMatch(/PUBLIC_APP_URL/);
    // A host that ALLOWED_HOSTS would refuse
    expect(fails({ ALLOWED_HOSTS: 'plan.example.com', PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.com' })).toMatch(/PUBLIC_API_URL=.*not in ALLOWED_HOSTS.*api\.example\.com/);
    expect(load({ ALLOWED_HOSTS: '*.example.com', PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.com' }).publicApiUrl).toBe('https://api.example.com');
  });

  it('keeps the internal service hosts apart from the public addresses (DB, S3)', () => {
    const c = load({ PUBLIC_APP_URL: 'https://plan.example.com', DB_HOST: 'db', S3_ENDPOINT: 'http://s3:7070', S3_BUCKET: 'action-plan', S3_ACCESS_KEY: 'k-1', S3_SECRET_KEY: 's-1' });
    expect(c.db.host).toBe('db');
    expect(c.s3?.endpoint).toBe('http://s3:7070');
    expect(c.publicUrl).toBe('https://plan.example.com');
    expect(originOf('https://Plan.Example.com:8443/x/y')).toBe('https://plan.example.com:8443');
  });

  it('v8 retired SHARE_BASE_URL and SHARE_SUBDOMAIN: the links follow PUBLIC_APP_URL', () => {
    const c = load({ PUBLIC_APP_URL: 'https://plan.example.com/plan', SHARE_BASE_URL: 'https://shr.example.com', SHARE_SUBDOMAIN: 'shr' });
    expect(c.share).toEqual({ baseUrl: 'https://plan.example.com/plan/shr' });
  });
});

describe('AP2_COMPARTIR_RUTA · the link of a shared view', () => {
  it('is {PUBLIC_APP_URL}/shr/{token}, only for well-formed tokens', () => {
    expect(buildShareUrl('https://plan.example.com', 'abcdefghij012345')).toBe('https://plan.example.com/shr/abcdefghij012345');
    expect(buildShareUrl('https://plan.example.com/', 'abcdefghij012345')).toBe('https://plan.example.com/shr/abcdefghij012345');
    expect(buildShareUrl(null, 'abcdefghij012345')).toBeNull();
    expect(buildShareUrl('https://plan.example.com', 'ABCDEFGHIJ012345')).toBeNull();
    expect(buildShareUrl('https://plan.example.com', '../../etc/passwd')).toBeNull();
  });
});

describe('AP2_URL_SERVICIOS · CORS, cookies and CSRF through the HTTP API', () => {
  let split: TestApp;
  let same: TestApp;
  const SITE = 'https://plan.example.com';
  beforeAll(async () => {
    split = await startApp({ PUBLIC_APP_URL: SITE, PUBLIC_API_URL: 'https://api.example.net', SESSION_COOKIE_SAMESITE: 'none', CORS_ORIGINS: '*' });
    same = await startApp({});
  });
  afterAll(async () => {
    await split.close();
    await same.close();
  });

  it('credentials only for the exact origin of the site; other origins get CORS without credentials', async () => {
    const c = split.client();
    const site = await c.get('/api/config', { origin: SITE });
    expect(site.headers['access-control-allow-origin']).toBe(SITE);
    expect(site.headers['access-control-allow-credentials']).toBe('true');
    expect(String(site.headers['vary'])).toMatch(/Origin/);
    const other = await c.get('/api/config', { origin: 'https://evil.example.org' });
    expect(other.headers['access-control-allow-origin']).toBe('https://evil.example.org');
    expect(other.headers['access-control-allow-credentials']).toBeUndefined();
    // Preflight of the site for a change with the custom headers
    const pre = await c.send('OPTIONS', '/api/plan/edit', undefined, { origin: SITE, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-op-id' });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-credentials']).toBe('true');
    expect(String(pre.headers['access-control-allow-headers'])).toMatch(/X-Op-Id/);
  });

  it('a list in CORS_ORIGINS: unlisted origins get no CORS headers at all, listed ones get credentials', async () => {
    const t = await startApp({ CORS_ORIGINS: 'https://intranet.example.com,capacitor://localhost' });
    try {
      const c = t.client();
      expect((await c.get('/api/config', { origin: 'https://evil.example.org' })).headers['access-control-allow-origin']).toBeUndefined();
      const ok = await c.get('/api/config', { origin: 'capacitor://localhost' });
      expect(ok.headers['access-control-allow-origin']).toBe('capacitor://localhost');
      expect(ok.headers['access-control-allow-credentials']).toBe('true');
    } finally {
      await t.close();
    }
  });

  it('the session cookie is SameSite=None; Secure for an API on another site (and Lax by default)', async () => {
    const c = split.client();
    const r = await c.post('/api/auth/login', ANA, { origin: SITE });
    expect(r.statusCode).toBe(200);
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toMatch(/SameSite=None/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/HttpOnly/i);
    const d = same.client();
    const r2 = await d.post('/api/auth/login', ANA);
    expect(String(r2.headers['set-cookie'])).toMatch(/SameSite=Lax/i);
    expect(String(r2.headers['set-cookie'])).not.toMatch(/Secure/i);
  });

  it('CSRF: a change with the cookie from a foreign origin is refused before anything is written; the site, Bearer tokens and tools pass', async () => {
    const ana = await split.login(ANA);
    const before = await ana.ok<{ shares: ShareInfo[] }>(ana.get('/api/shares'));
    const evil = await ana.post('/api/shares', { tabs: ['*'] }, { origin: 'https://evil.example.org' });
    expect(evil.statusCode).toBe(403);
    expect(codeOf(evil)).toBe('origin-not-allowed');
    expect(codeOf(await ana.post('/api/shares', { tabs: ['*'] }, { origin: 'null' }))).toBe('origin-not-allowed');
    expect((await ana.ok<{ shares: ShareInfo[] }>(ana.get('/api/shares'))).shares.length).toBe(before.shares.length);
    // Reading is not a change: a GET from anywhere is answered (without credentials for the browser)
    expect((await ana.get('/api/shares', { origin: 'https://evil.example.org' })).statusCode).toBe(200);
    // The site itself, and a request without Origin (curl, scripts)
    const fromSite = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: ['*'] }, { origin: SITE }));
    expect(fromSite.share.url).toBe(`${SITE}/shr/${fromSite.share.token}`);
    expect((await ana.post('/api/shares', { tabs: ['*'] })).statusCode).toBe(200);
  });

  it('CSRF: the own origin of the API (same-origin deployments) is always accepted', async () => {
    const ana = await same.login(ANA);
    // The test client talks to «localhost» over http: that is the API's own origin
    expect((await ana.post('/api/shares', { tabs: ['*'] }, { origin: 'http://localhost' })).statusCode).toBe(200);
    // A TLS proxy in front that does not forward the scheme: the host decides
    expect((await ana.post('/api/shares', { tabs: ['*'] }, { origin: 'https://localhost' })).statusCode).toBe(200);
    expect(codeOf(await ana.post('/api/shares', { tabs: ['*'] }, { origin: 'http://localhost.evil.example' }))).toBe('origin-not-allowed');
  });

  it('without PUBLIC_APP_URL the API returns no link (the site builds it) and /api/config says so', async () => {
    const ana = await same.login(ANA);
    const r = await ana.ok<{ share: ShareInfo }>(ana.post('/api/shares', { tabs: ['*'] }));
    expect(r.share.url).toBeNull();
    const cfg = await ana.ok<{ share: { baseUrl: string | null } }>(ana.get('/api/config'));
    expect(cfg.share).toEqual({ baseUrl: null });
    const c2 = await split.client().ok<{ share: { baseUrl: string | null } }>(split.client().get('/api/config'));
    expect(c2.share).toEqual({ baseUrl: `${SITE}/shr` });
  });
});
