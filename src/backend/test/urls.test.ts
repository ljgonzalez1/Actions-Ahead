import type { ApiInstanceResponse, NetworkSettingsView, SessionResponse, ShareInfo } from '@plan/core';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, originOf } from '../src/config/env.ts';
import { buildShareUrl } from '../src/services/shares.ts';
import { ADMIN, ANA, codeOf, startApp, type TestApp } from './helpers.ts';

/**
 * AP2_URL_SERVICIOS, AP2_API_CADENA and AP2_COMPARTIR_RUTA: public addresses of the site and of the
 * API (same origin or several addresses), apart from the internal hosts of the services; CORS with
 * credentials only for exact origins; CSRF for changes signed in with the cookie; the identity of the
 * API, the session as Bearer for the app on another origin and the short keys of pictures; shared
 * links under /shr/{token}. The parts without a database are in api-addresses.test.ts.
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
    expect(c.apiAddresses).toEqual(['self']);
    expect(c.apiBasePath).toBe('/api/');
    expect(c.cookieSameSite).toBe('lax');
    expect(c.credentialedOrigins).toEqual([]);
    expect(c.share.baseUrl).toBeNull();
    expect(c.warnings).toEqual([]);
  });

  it('same origin behind one proxy: PUBLIC_APP_URL only, the API is …/api/ of the same origin', () => {
    const c = load({ PUBLIC_APP_URL: 'https://plan.example.com/' });
    expect(c.publicUrl).toBe('https://plan.example.com');
    expect(c.apiAddresses).toEqual(['self']);
    expect(c.credentialedOrigins).toEqual(['https://plan.example.com']);
    expect(c.share.baseUrl).toBe('https://plan.example.com/shr');
    // An API address equal to the site's origin is kept as written (the app sees it is its own origin)
    expect(load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://PLAN.example.com' }).apiAddresses).toEqual(['https://plan.example.com']);
  });

  it('separate origins (AP2_API_CADENA): the addresses in order; the site keeps its credentialed origin', () => {
    const c = load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.com, self', CORS_ORIGINS: 'https://intranet.example.com' });
    expect(c.apiAddresses).toEqual(['https://api.example.com', 'self']);
    expect(c.credentialedOrigins).toEqual(['https://plan.example.com', 'https://intranet.example.com']);
    expect(c.warnings).toEqual([]);
  });

  it('another site needs no third-party cookie (the app keeps its session as Bearer); «none» needs https', () => {
    expect(load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.net' }).warnings).toEqual([]);
    const none = load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.net', SESSION_COOKIE_SAMESITE: 'None' });
    expect(none.cookieSameSite).toBe('none');
    expect(fails({ PUBLIC_APP_URL: 'http://plan.example.com', SESSION_COOKIE_SAMESITE: 'none' })).toMatch(/SESSION_COOKIE_SAMESITE=none needs PUBLIC_APP_URL with https/);
    expect(fails({ SESSION_COOKIE_SAMESITE: 'none' })).toMatch(/PUBLIC_APP_URL/);
    expect(fails({ SESSION_COOKIE_SAMESITE: 'sometimes' })).toMatch(/SESSION_COOKIE_SAMESITE=«sometimes» must be lax, strict or none/);
  });

  it('refuses invalid values at start, naming the setting to change', () => {
    expect(fails({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.com/api' })).toMatch(/PUBLIC_API_URL: .* is not «self» nor an address.*only scheme, host and port/);
    expect(fails({ PUBLIC_APP_URL: 'plan.example.com' })).toMatch(/PUBLIC_APP_URL=/);
    expect(fails({ PUBLIC_APP_URL: 'https://plan.example.com/?x=1' })).toMatch(/without query or fragment/);
    expect(fails({ PUBLIC_APP_URL: 'ftp://plan.example.com' })).toMatch(/PUBLIC_APP_URL/);
    expect(fails({ API_BASE_PATH: '/beta/v1/' })).toMatch(/API_BASE_PATH=/);
    // A host that ALLOWED_HOSTS would refuse
    expect(fails({ ALLOWED_HOSTS: 'plan.example.com', PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.com' })).toMatch(/PUBLIC_API_URL: the host of «https:\/\/api\.example\.com» is not in ALLOWED_HOSTS/);
    expect(load({ ALLOWED_HOSTS: '*.example.com', PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.com' }).apiAddresses).toEqual(['https://api.example.com']);
  });

  it('keeps the internal service hosts apart from the public addresses (DB, S3)', () => {
    const c = load({ PUBLIC_APP_URL: 'https://plan.example.com', DB_HOST: 'db', S3_ENDPOINT: 'http://s3:7070', S3_BUCKET: 'action-plan', S3_ACCESS_KEY: 'k-1', S3_SECRET_KEY: 's-1' });
    expect(c.db.host).toBe('db');
    expect(c.s3?.endpoint).toBe('http://s3:7070');
    expect(c.publicUrl).toBe('https://plan.example.com');
    expect(originOf('https://Plan.Example.com:8443/x/y')).toBe('https://plan.example.com:8443');
  });

  it('there is no SHARE_BASE_URL nor SHARE_SUBDOMAIN: the links follow PUBLIC_APP_URL', () => {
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

  it('finding «local writes lose their port»: a site on another port (the gateway passes Host with it) writes', async () => {
    const ana = await same.login(ANA);
    expect((await ana.post('/api/shares', { tabs: ['*'] }, { origin: 'http://localhost:8080', host: 'localhost:8080' })).statusCode).toBe(200);
    expect(codeOf(await ana.post('/api/shares', { tabs: ['*'] }, { origin: 'http://localhost:9999', host: 'localhost:8080' }))).toBe('origin-not-allowed');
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

describe('AP2_API_CADENA · the identity of the API, the session as Bearer and the short keys of pictures', () => {
  let t: TestApp;
  const SITE = 'https://plan.example.com';
  beforeAll(async () => {
    t = await startApp({ PUBLIC_APP_URL: SITE, ALLOWED_HOSTS: 'localhost,plan.example.com,*.example.net', PUBLIC_API_URL: 'self, https://api.example.net', API_BASE_PATH: '/api/beta/v1/', CORS_ORIGINS: 'https://intranet.example.com' });
  });
  afterAll(async () => t.close());

  it('GET /api/instance: the same identity on every request, the addresses and the path; a proof only with a challenge and an account', async () => {
    const c = t.client();
    const a = await c.ok<ApiInstanceResponse>(c.get('/api/instance'));
    expect(a.instance).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a.addresses).toEqual(['self', 'https://api.example.net']);
    expect(a.path).toBe('/api/beta/v1/');
    expect(a.version).toBe(t.cfg.version);
    expect(a.proof).toBeUndefined();
    expect((await c.ok<ApiInstanceResponse>(c.get('/api/instance'))).instance).toBe(a.instance);
    expect((await c.ok<ApiInstanceResponse>(c.get('/api/instance?nonce=short&user=2'))).proof).toBeUndefined();
    expect((await c.ok<ApiInstanceResponse>(c.get('/api/instance?nonce=challenge-0123456789&user=x'))).proof).toBeUndefined();
  });

  it('the site opened on any allowed host gets CORS (without credentials); an unknown origin of a CORS list gets nothing', async () => {
    const c = t.client();
    const own = await c.get('/api/instance', { origin: 'https://www.example.net' });
    expect(own.headers['access-control-allow-origin']).toBe('https://www.example.net');
    expect(own.headers['access-control-allow-credentials']).toBeUndefined();
    expect(String(own.headers['access-control-allow-headers'])).toMatch(/X-Session-Transport/);
    expect((await c.get('/api/instance', { origin: 'https://evil.example.org' })).headers['access-control-allow-origin']).toBeUndefined();
  });

  it('sign-in with «X-Session-Transport: bearer»: no cookie, the session in the answer; Bearer works and its proof checks out', async () => {
    const c = t.client();
    const r = await c.post('/api/auth/login', ANA, { 'x-session-transport': 'bearer', origin: SITE });
    expect(r.statusCode).toBe(200);
    expect(r.headers['set-cookie']).toBeUndefined();
    const body = r.json() as SessionResponse;
    expect(typeof body.session?.token).toBe('string');
    expect(body.session?.maxAgeS).toBeGreaterThan(0);
    expect(body.session?.media).toMatch(/^\d+\.\d+\.[A-Za-z0-9_-]{43}$/);
    c.bearer = body.session?.token ?? null;
    const me = await c.ok<SessionResponse>(c.get('/api/auth/me', { 'x-session-transport': 'bearer' }));
    expect(me.user.username).toBe(ANA.username);
    // /api/auth/me renews the keys, never the session itself
    expect(me.session?.token).toBeUndefined();
    expect(me.session?.proofKey).toBe(body.session?.proofKey);
    // Without the header the answer is the usual one
    expect((await c.ok<SessionResponse>(c.get('/api/auth/me'))).session).toBeUndefined();
    // The proof of a fresh challenge, made with the key of the session (asked without the session)
    const nonce = 'challenge-0123456789abcdef';
    const inst = await t.client().ok<ApiInstanceResponse>(t.client().get(`/api/instance?nonce=${nonce}&user=${me.user.id}`));
    expect(inst.proof).toBe(createHmac('sha256', body.session?.proofKey ?? '').update(`proof:${nonce}`).digest('base64url'));
    // A change from the site with Bearer: no cookie, no CSRF question
    expect((await c.post('/api/shares', { tabs: ['*'] }, { origin: SITE })).statusCode).toBe(200);
  });

  it('pictures read by an address: the short key of the account opens them; a changed key or none does not', async () => {
    const c = t.client();
    const body = (await c.post('/api/auth/login', ANA, { 'x-session-transport': 'bearer' })).json() as SessionResponse;
    const media = body.session?.media ?? '';
    const anon = t.client();
    // Authenticated by the key: there is no picture yet (404), not «sign in» (401)
    expect(codeOf(await anon.get(`/api/me/avatar?v=1&media=${encodeURIComponent(media)}`))).toBe('avatar-missing');
    expect((await anon.get(`/api/me/avatar?v=1&media=${encodeURIComponent(media.replace(/.$/, (ch) => (ch === 'A' ? 'B' : 'A')))}`)).statusCode).toBe(401);
    expect((await anon.get('/api/me/avatar?v=1')).statusCode).toBe(401);
    // The key only opens pictures and files: other routes still need the session
    expect((await anon.get(`/api/plan?media=${encodeURIComponent(media)}`)).statusCode).toBe(401);
  });
});

describe('AP2_RED_PANEL · the network settings of the administration', () => {
  it('a list saved by the administrator replaces the one of .env at once, and is restored; lists that lock out or are wrong are refused', async () => {
    const t = await startApp({ ALLOWED_HOSTS: 'localhost' });
    try {
      const admin = await t.login(ADMIN);
      const v = await admin.ok<NetworkSettingsView>(admin.get('/api/admin/network'));
      expect(v.allowedHosts).toEqual({ env: ['localhost'], custom: null, effective: ['localhost'] });
      expect(v.apiAddresses.effective).toEqual(['self']);
      expect(v.corsOrigins.effective).toEqual(['*']);
      expect(v.apiBasePath).toBe('/api/');
      expect(v.currentHost).toBe('localhost');
      expect((await t.client().get('/api/ping', { host: 'new.example.com' })).statusCode).toBe(421);
      const saved = await admin.ok<NetworkSettingsView>(admin.put('/api/admin/network', { allowedHosts: ['localhost', ' new.example.com '], apiAddresses: ['self', 'https://new.example.com'] }));
      expect(saved.allowedHosts.custom).toEqual(['localhost', 'new.example.com']);
      expect(saved.updatedBy).toBe(ADMIN.username);
      expect((await t.client().get('/api/ping', { host: 'new.example.com' })).statusCode).toBe(204);
      expect((await t.client().ok<ApiInstanceResponse>(t.client().get('/api/instance'))).addresses).toEqual(['self', 'https://new.example.com']);
      // Leaving out the address in use, an entry that is not a host, an API address on a host that is not allowed
      expect(codeOf(await admin.put('/api/admin/network', { allowedHosts: ['new.example.com'] }))).toBe('network-locked');
      expect(codeOf(await admin.put('/api/admin/network', { allowedHosts: ['bad host'] }))).toBe('network-invalid');
      expect(codeOf(await admin.put('/api/admin/network', { apiAddresses: ['https://other.example.org'] }))).toBe('network-invalid');
      expect(codeOf(await admin.put('/api/admin/network', { corsOrigins: [] }))).toBe('network-invalid');
      // Restored: the lists of .env again
      const back = await admin.ok<NetworkSettingsView>(admin.put('/api/admin/network', { allowedHosts: null, apiAddresses: null }));
      expect(back.allowedHosts.custom).toBeNull();
      expect(back.apiAddresses.effective).toEqual(['self']);
      expect((await t.client().get('/api/ping', { host: 'new.example.com' })).statusCode).toBe(421);
      // Only the administrator
      const ana = await t.login(ANA);
      expect((await ana.get('/api/admin/network')).statusCode).toBe(403);
    } finally {
      await t.close();
    }
  });
});

