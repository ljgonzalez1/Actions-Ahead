import { createHash, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { apiConfig, apiOrigin, apiUrl, ensureApi, findApiAgain, forgetApiSession, hasApiSession, keptFileKey, mediaUrl, noteSessionGrant, readApiConfig, sessionHeaders, setApiConfig } from '../src/app/endpoint.ts';
import { base64Url, hmacSha256, sha256 } from '../src/lib/hmac.ts';
import { APP_VERSION } from '@plan/config';

/**
 * REQ_URL_SERVICES · REQ_API_CHAIN · REQ_API_PATH: where the app finds the API. The site writes the
 * addresses (in order), the path and the identity of the API in the page; the app asks every
 * address who it is and uses the first one in order that answers as this same API (its identity,
 * and for a signed-in account a proof made with the key of its session). On another origin the
 * session travels as «Authorization: Bearer», and pictures carry a short key.
 */

const INSTANCE = 'Inst_0123456789abcdefgh';
const realFetch = globalThis.fetch;

type Answer = { status?: number; body?: unknown; fail?: boolean; proofKey?: string };

/** A fake network: each origin answers /…/instance as told (the proof is made with its key, when it has one) */
function network(answers: Record<string, Answer>): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input), 'http://site.test');
    const origin = String(input).startsWith('http') ? url.origin : '';
    asked.push(`${origin}${url.pathname}`);
    const a = answers[origin];
    if (!a || a.fail) throw new TypeError('Failed to fetch');
    const nonce = url.searchParams.get('nonce') ?? '';
    const body = a.proofKey && url.searchParams.get('user') ? { ...(a.body as object), proof: createHmac('sha256', a.proofKey).update(`proof:${nonce}`).digest('base64url') } : a.body;
    return new Response(JSON.stringify(body), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return asked;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  forgetApiSession();
  setApiConfig({});
});

describe('the configuration written by the site', () => {
  it('reads the addresses in order (normalized, without repetitions or broken ones), the path and the identity', () => {
    const meta: Record<string, string> = {
      'ap-api-addresses': 'self, HTTPS://B.example2.com/ http://15.0.2.23:83 javascript:alert(1) https://b.example2.com',
      'ap-api-path': '/api/beta/v1',
      'ap-api-instance': INSTANCE,
    };
    expect(readApiConfig((n) => meta[n] ?? '')).toEqual({ addresses: ['self', 'https://b.example2.com', 'http://15.0.2.23:83'], path: '/api/beta/v1/', instance: INSTANCE });
    // Nothing (or nothing valid): the page's own address, /api/, no identity
    expect(readApiConfig(() => '')).toEqual({ addresses: ['self'], path: '/api/', instance: '' });
    expect(readApiConfig((n) => ({ 'ap-api-path': '/other/', 'ap-api-instance': '<b>' })[n] ?? '')).toEqual({ addresses: ['self'], path: '/api/', instance: '' });
  });

  it('one address on the page itself: «/api/…» as always, cookie and no extra request', async () => {
    const asked = network({});
    await ensureApi();
    expect(asked).toEqual([]);
    expect(apiUrl('/api/plan')).toBe('/api/plan');
    expect(apiUrl('/version.json')).toBe('/version.json');
    expect(sessionHeaders()).toEqual({});
    expect(mediaUrl('/api/attachments/x/thumb')).toBe('/api/attachments/x/thumb');
  });

  it('API_BASE_PATH: the API keeps naming its paths «/api/…»; the app sends them under the public path', () => {
    setApiConfig({ path: '/api/beta/v1/' });
    expect(apiUrl('/api/plan/edit')).toBe('/api/beta/v1/plan/edit');
    expect(apiUrl('/api/attachments/abc/thumb')).toBe('/api/beta/v1/attachments/abc/thumb');
    // The service worker keeps files under the same key whatever the address
    expect(keptFileKey('abc')).toBe('/api/attachments/abc');
    expect(keptFileKey('abc', true)).toBe('/api/attachments/abc/thumb');
  });
});

describe('REQ_API_CHAIN · the chain of addresses', () => {
  const ok = (instance = INSTANCE): Answer => ({ body: { instance, version: APP_VERSION, path: '/api/', addresses: [] } });

  it('the first address that answers as this API is used; one that does not answer passes to the next', async () => {
    setApiConfig({ addresses: ['https://a.example.com', 'https://b.example2.com', 'self'], instance: INSTANCE });
    const asked = network({ 'https://a.example.com': { fail: true }, 'https://b.example2.com': ok(), '': ok() });
    await ensureApi();
    expect(apiOrigin()).toBe('https://b.example2.com');
    expect(apiUrl('/api/plan')).toBe('https://b.example2.com/api/plan');
    // Every address was asked at once (the order decides, not who answers first)
    expect(asked.sort()).toEqual(['/api/instance', 'https://a.example.com/api/instance', 'https://b.example2.com/api/instance']);
    // Found: the next request does not ask again
    await ensureApi();
    expect(asked).toHaveLength(3);
  });

  it('another installation at an address (another identity, a page instead of the API) is skipped', async () => {
    setApiConfig({ addresses: ['https://staging.example.com', 'https://portal.example.com', 'https://b.example2.com'], instance: INSTANCE });
    network({ 'https://staging.example.com': ok('Other_0123456789abcdef'), 'https://portal.example.com': { status: 200, body: '<html>' }, 'https://b.example2.com': ok() });
    await ensureApi();
    expect(apiOrigin()).toBe('https://b.example2.com');
  });

  it('a signed-in account also needs the proof made with the key of its session', async () => {
    setApiConfig({ addresses: ['https://copy.example.com', 'https://b.example2.com'], instance: INSTANCE });
    noteSessionGrant({ user: { id: 7 }, session: { token: 'session-token', maxAgeS: 60, media: '7.99.sig', proofKey: 'the-key-of-the-session' } });
    // The copy repeats the identity (it is public) but cannot make the proof
    network({ 'https://copy.example.com': { ...ok(), proofKey: 'a-guess' }, 'https://b.example2.com': { ...ok(), proofKey: 'the-key-of-the-session' } });
    await ensureApi();
    expect(apiOrigin()).toBe('https://b.example2.com');
  });

  it('when the address in use stops answering, the chain is walked again', async () => {
    setApiConfig({ addresses: ['https://a.example.com', 'https://b.example2.com'], instance: INSTANCE });
    network({ 'https://a.example.com': ok(), 'https://b.example2.com': ok() });
    await ensureApi();
    expect(apiOrigin()).toBe('https://a.example.com');
    network({ 'https://a.example.com': { fail: true }, 'https://b.example2.com': ok() });
    expect(await findApiAgain()).toBe(true);
    expect(apiOrigin()).toBe('https://b.example2.com');
    network({});
    expect(await findApiAgain()).toBe(false);
  });
});

describe('REQ_API_CHAIN · the session on another origin', () => {
  it('kept from the answer of the sign-in, sent as «Authorization: Bearer», renewed by /api/auth/me and forgotten', async () => {
    setApiConfig({ addresses: ['https://b.example2.com'] });
    expect(sessionHeaders()).toEqual({ 'X-Session-Transport': 'bearer' });
    noteSessionGrant({ user: { id: 7 }, session: { token: 'tok-1', maxAgeS: 60, media: '7.1.sig', proofKey: 'pk' } });
    expect(hasApiSession()).toBe(true);
    expect(sessionHeaders()).toEqual({ 'X-Session-Transport': 'bearer', Authorization: 'Bearer tok-1' });
    // The short key of the pictures is a credential too: added once the address passed the checks
    expect(mediaUrl('/api/me/avatar?v=3')).toBe('https://b.example2.com/api/me/avatar?v=3');
    network({ 'https://b.example2.com': { body: { instance: INSTANCE, version: APP_VERSION, path: '/api/', addresses: [] }, proofKey: 'pk' } });
    await ensureApi();
    expect(mediaUrl('/api/me/avatar?v=3')).toBe('https://b.example2.com/api/me/avatar?v=3&media=7.1.sig');
    expect(mediaUrl('/api/attachments/x/thumb')).toBe('https://b.example2.com/api/attachments/x/thumb?media=7.1.sig');
    // /api/auth/me renews the keys and keeps the token
    noteSessionGrant({ user: { id: 7 }, session: { media: '7.2.sig', proofKey: 'pk' } });
    expect(sessionHeaders()['Authorization']).toBe('Bearer tok-1');
    expect(mediaUrl('/api/me/avatar')).toBe('https://b.example2.com/api/me/avatar?media=7.2.sig');
    // Blob addresses (previews) stay as they are
    expect(mediaUrl('blob:https://site/1')).toBe('blob:https://site/1');
    forgetApiSession();
    expect(hasApiSession()).toBe(false);
    expect(sessionHeaders()).toEqual({ 'X-Session-Transport': 'bearer' });
  });

  it('in cookie mode an answer with a session changes nothing', () => {
    expect(apiConfig().addresses).toEqual(['self']);
    noteSessionGrant({ user: { id: 7 }, session: { token: 'tok', media: 'm', proofKey: 'pk' } });
    expect(hasApiSession()).toBe(false);
  });
});

describe('HMAC-SHA-256 of the proofs (also on pages without crypto.subtle)', () => {
  it('gives what the API computes', () => {
    for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'naïve 🦤'.repeat(40)]) expect(Buffer.from(sha256(new TextEncoder().encode(s))).toString('hex')).toBe(createHash('sha256').update(s).digest('hex'));
    for (const [k, m] of [['key', 'msg'], ['k'.repeat(100), 'proof:abc'], ['', ''], ['x'.repeat(64), 'y']] as const) expect(base64Url(hmacSha256(k, m))).toBe(createHmac('sha256', k).update(m).digest('base64url'));
  });
});
