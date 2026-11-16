import { API_ROUTE, normalizeApiBasePath, parseApiAddresses } from '@plan/config';
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigError, corsOriginsFrom, loadConfig } from '../src/config/env.ts';
import { sameHostAsOrigin } from '../src/http/origins.ts';
import { ApiIdentity } from '../src/services/apiIdentity.ts';

/**
 * REQ_API_CHAIN · REQ_API_PATH · the finding «local writes lose their port»: the addresses of the API
 * in .env (several, in order, «self» for the site's own address), its public path, the identity
 * with which the app tells this API from another one, the short keys of pictures, and the CSRF
 * comparison of «Origin» with the host and port of the request. Everything here runs without a
 * database (the HTTP side is in urls.test.ts).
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

describe('PUBLIC_API_URL: the addresses of the API, in the order the app tries them', () => {
  it('empty: the address the site is opened on («self») under /api/', () => {
    const c = load({});
    expect(c.apiAddresses).toEqual(['self']);
    expect(c.apiBasePath).toBe('/api/');
  });

  it('several addresses (commas or spaces), normalized and without repetitions; «self» anywhere in the chain', () => {
    const c = load({ PUBLIC_APP_URL: 'https://a.example.com', PUBLIC_API_URL: 'https://B.example2.com/, self http://15.0.2.23:83,https://b.example2.com' });
    expect(c.apiAddresses).toEqual(['https://b.example2.com', 'self', 'http://15.0.2.23:83']);
    // An address on plain http is skipped by pages opened over https (mixed content): a warning says so
    expect(c.warnings.join(' ')).toMatch(/http:\/\/15\.0\.2\.23:83 is http:\/\/ while PUBLIC_APP_URL is https/);
    expect(load({ PUBLIC_APP_URL: 'https://a.example.com', PUBLIC_API_URL: 'http://localhost:3001' }).warnings).toEqual([]);
  });

  it('refuses what is not an address, too many addresses and hosts ALLOWED_HOSTS would refuse', () => {
    expect(fails({ PUBLIC_API_URL: 'https://api.example.com/api' })).toMatch(/PUBLIC_API_URL: «https:\/\/api\.example\.com\/api» is not «self» nor an address/);
    expect(fails({ PUBLIC_API_URL: 'api.example.com' })).toMatch(/is not «self» nor an address/);
    expect(fails({ PUBLIC_API_URL: 'javascript:alert(1)' })).toMatch(/is not «self» nor an address/);
    const many = Array.from({ length: API_ROUTE.addressesMax + 1 }, (_, i) => `https://api${i}.example.com`).join(',');
    expect(fails({ PUBLIC_API_URL: many })).toMatch(/at most 16/);
    expect(fails({ ALLOWED_HOSTS: 'plan.example.com', PUBLIC_API_URL: 'self,https://api.example.com' })).toMatch(/the host of «https:\/\/api\.example\.com» is not in ALLOWED_HOSTS/);
    expect(load({ ALLOWED_HOSTS: '*.example.com,15.0.2.23', PUBLIC_API_URL: 'https://api.example.com,http://15.0.2.23:83' }).apiAddresses).toEqual(['https://api.example.com', 'http://15.0.2.23:83']);
  });

  it('the site no longer needs PUBLIC_APP_URL nor SameSite=None for an API on another origin (the app uses Bearer)', () => {
    expect(load({ PUBLIC_API_URL: 'https://api.example.net' }).apiAddresses).toEqual(['https://api.example.net']);
    expect(load({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://api.example.net' }).cookieSameSite).toBe('lax');
    // «none» still needs a site on https (the cookie must be Secure)
    expect(fails({ SESSION_COOKIE_SAMESITE: 'none' })).toMatch(/SESSION_COOKIE_SAMESITE=none needs PUBLIC_APP_URL with https/);
    expect(load({ PUBLIC_APP_URL: 'https://plan.example.com', SESSION_COOKIE_SAMESITE: 'None' }).cookieSameSite).toBe('none');
  });

  it('the same rules in the shared parser the site and the app use', () => {
    expect(parseApiAddresses(' self,,HTTP://[::1]:3001/ https://x.example.com https://x.example.com ftp://y ')).toEqual({ addresses: ['self', 'http://[::1]:3001', 'https://x.example.com'], invalid: ['ftp://y'] });
  });
});

describe('API_BASE_PATH (REQ_API_PATH): the public path of the API, only in .env', () => {
  it('«/api/» or a path below it, with or without the last «/»', () => {
    expect(load({ API_BASE_PATH: '/api/beta/v1' }).apiBasePath).toBe('/api/beta/v1/');
    expect(load({ API_BASE_PATH: '/api/v1.2/' }).apiBasePath).toBe('/api/v1.2/');
    expect(normalizeApiBasePath('')).toBe('/api/');
    expect(normalizeApiBasePath('/api')).toBe('/api/');
    for (const bad of ['/beta/', 'api/v1/', '/api/a b/', '/api/../x/', '/api//x/', `/api/${'x'.repeat(130)}/`]) expect(normalizeApiBasePath(bad), bad).toBeNull();
    expect(fails({ API_BASE_PATH: '/v1/' })).toMatch(/API_BASE_PATH=«\/v1\/» must be \/api\/ or a path below it/);
  });
});

describe('CORS_ORIGINS', () => {
  it('«*», or origins separated by commas or spaces (app schemes too)', () => {
    expect(corsOriginsFrom(undefined, 'CORS_ORIGINS')).toBe('*');
    expect(corsOriginsFrom(' * ', 'CORS_ORIGINS')).toBe('*');
    expect(corsOriginsFrom('https://a.example.com/, capacitor://localhost https://a.example.com', 'CORS_ORIGINS')).toEqual(['https://a.example.com', 'capacitor://localhost']);
    expect(() => corsOriginsFrom('a.example.com', 'CORS_ORIGINS')).toThrow(/CORS_ORIGINS: «a\.example\.com» is not an origin/);
  });
});

describe('finding «local writes lose their port»: CSRF compares «Origin» with the host and the port', () => {
  it('the gateway passes the Host with its port: a site on :8080 writes, another port of the same name does not', () => {
    expect(sameHostAsOrigin('http://localhost:8080', 'localhost:8080')).toBe(true);
    expect(sameHostAsOrigin('http://10.0.15.170:8080', '10.0.15.170:8080')).toBe(true);
    expect(sameHostAsOrigin('http://localhost:9999', 'localhost:8080')).toBe(false);
    // Default ports are not written by browsers
    expect(sameHostAsOrigin('https://plan.example.com', 'plan.example.com:443')).toBe(true);
    expect(sameHostAsOrigin('http://plan.example.com', 'plan.example.com:80')).toBe(true);
    expect(sameHostAsOrigin('https://plan.example.com', 'plan.example.com:8443')).toBe(false);
    expect(sameHostAsOrigin('http://[::1]:8080', '[::1]:8080')).toBe(true);
  });

  it('a Host without a port (a proxy that dropped it) compares the name; the scheme is never compared', () => {
    expect(sameHostAsOrigin('http://localhost:8080', 'localhost')).toBe(true);
    expect(sameHostAsOrigin('https://plan.example.com', 'plan.example.com')).toBe(true);
    expect(sameHostAsOrigin('http://localhost.evil.example', 'localhost')).toBe(false);
    expect(sameHostAsOrigin('null', 'localhost')).toBe(false);
    expect(sameHostAsOrigin('http://localhost', undefined)).toBe(false);
  });
});

describe('REQ_API_CHAIN · the identity of the API and its keys', () => {
  const SECRET = 'a-session-secret-of-at-least-32-characters';
  const identity = (now = () => 1_800_000_000_000, uid = 'db-uid-1') => new ApiIdentity(async () => uid, SECRET, now);

  it('the identity depends on the session secret and the database; the same for every replica', async () => {
    const a = await identity().instance();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await identity().instance()).toBe(a);
    expect(await identity(undefined, 'db-uid-2').instance()).not.toBe(a);
    expect(await new ApiIdentity(async () => 'db-uid-1', `${SECRET}-other`).instance()).not.toBe(a);
  });

  it('the proof of a challenge is the HMAC with the key the account received with its session', async () => {
    const id = identity();
    const key = await id.proofKey(7);
    expect(await id.proof(7, 'challenge-0123456789')).toBe(createHmac('sha256', key).update('proof:challenge-0123456789').digest('base64url'));
    expect(await id.proofKey(8)).not.toBe(key);
  });

  it('a media key is signed for its account (id and uid), session version and data generation, and expires', () => {
    let now = 1_800_000_000_000;
    const id = identity(() => now);
    const GEN = 'e'.repeat(32);
    const ana = { id: 7, uid: 'A'.repeat(64), token_version: 3 };
    const key = id.mediaToken(ana, GEN);
    expect(id.mediaAccount(key)).toBe(7);
    expect(id.mediaValid(key, ana, GEN)).toBe(true);
    // Another session version (signed out everywhere, a new password), another account, a changed key
    expect(id.mediaValid(key, { ...ana, token_version: 4 }, GEN)).toBe(false);
    expect(id.mediaValid(key, { ...ana, id: 8 }, GEN)).toBe(false);
    expect(id.mediaValid(key.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), ana, GEN)).toBe(false);
    // The same numeric id and version naming another account (after a restore), or another generation of the data
    expect(id.mediaValid(key, { ...ana, uid: 'C'.repeat(64) }, GEN)).toBe(false);
    expect(id.mediaValid(key, ana, 'f'.repeat(32))).toBe(false);
    expect(id.mediaAccount('7.99999999999.short')).toBeNull();
    expect(id.mediaAccount(undefined)).toBeNull();
    now += API_ROUTE.mediaTtlS * 1000 + 1;
    expect(id.mediaAccount(key)).toBeNull();
  });
});
