// @vitest-environment jsdom
import { createHmac } from 'node:crypto';
import { APP_VERSION } from '@plan/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/app/api.ts';
import { apiFetch, apiReady, ApiUnverifiedError, ensureApi, findApiAgain, forgetApiSession, mediaUrl, noteSessionGrant, openApiXhr, setApiConfig } from '../src/app/endpoint.ts';

/**
 * REQ_API_CHAIN · nothing that carries the session reaches an address that did not pass the checks of
 * the chain: the saved session (a Bearer token), the password of a sign-in or the short key of the
 * pictures. While no address passes (also during the pause after such a walk) every request is
 * refused before it leaves; only the questions of the walk (without the session) are sent.
 */

const INSTANCE = 'Inst_0123456789abcdefgh';
const SESSION_KEY = 'the-key-of-the-session';
const realFetch = globalThis.fetch;

interface Sent {
  url: string;
  method: string;
  authorization: string | null;
  body: string;
}

type Answer = { instance?: string; proofKey?: string; fail?: boolean };

/** A fake network: /…/instance answers as told; every other request answers 200 and is recorded */
function network(answers: Record<string, Answer>): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const raw = String(input);
    const url = new URL(raw, 'http://site.test');
    const origin = raw.startsWith('http') ? url.origin : '';
    const headers = new Headers(init.headers);
    sent.push({ url: `${origin}${url.pathname}`, method: init.method ?? 'GET', authorization: headers.get('Authorization'), body: typeof init.body === 'string' ? init.body : '' });
    const a = answers[origin];
    if (!a || a.fail) throw new TypeError('Failed to fetch');
    if (url.pathname.endsWith('/instance')) {
      const nonce = url.searchParams.get('nonce') ?? '';
      const proof = a.proofKey && url.searchParams.get('user') ? createHmac('sha256', a.proofKey).update(`proof:${nonce}`).digest('base64url') : undefined;
      return new Response(JSON.stringify({ instance: a.instance ?? INSTANCE, version: APP_VERSION, path: '/api/', addresses: [], ...(proof ? { proof } : {}) }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return sent;
}

const withSession = () => noteSessionGrant({ user: { id: 7 }, session: { token: 'session-token', maxAgeS: 60, media: '7.99.sig', proofKey: SESSION_KEY } });
const notProbes = (sent: Sent[]) => sent.filter((s) => !s.url.endsWith('/instance'));

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  forgetApiSession();
  setApiConfig({});
});

describe('REQ_API_CHAIN · no credential leaves for an address that failed the checks', () => {
  it('another installation at every address: the saved session is never sent, only the questions of the walk', async () => {
    setApiConfig({ addresses: ['https://staging.example.com', 'https://copy.example.com'], instance: INSTANCE });
    withSession();
    // The first one is another installation; the second repeats the (public) identity but cannot make the proof
    const sent = network({ 'https://staging.example.com': { instance: 'Other_0123456789abcdef' }, 'https://copy.example.com': { proofKey: 'a-guess' } });
    await expect(apiFetch('/api/plan')).rejects.toBeInstanceOf(ApiUnverifiedError);
    expect(apiReady()).toBe(false);
    expect(notProbes(sent)).toEqual([]);
    expect(sent.every((s) => s.authorization === null)).toBe(true);
  });

  it('a sign-in is never sent to a rejected address (the password stays in the page)', async () => {
    setApiConfig({ addresses: ['https://staging.example.com', 'https://b.example2.com'], instance: INSTANCE });
    const sent = network({ 'https://staging.example.com': { instance: 'Other_0123456789abcdef' }, 'https://b.example2.com': { fail: true } });
    const err = await api.login('ana', 'the password').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).network).toBe(true);
    expect(notProbes(sent)).toEqual([]);
    expect(sent.some((s) => s.body.includes('the password'))).toBe(false);
  });

  it('during the pause after a walk where nothing passed, requests are refused at once (no request, no question)', async () => {
    setApiConfig({ addresses: ['https://staging.example.com', 'https://copy.example.com'], instance: INSTANCE });
    withSession();
    const sent = network({ 'https://staging.example.com': { instance: 'Other_0123456789abcdef' }, 'https://copy.example.com': { proofKey: 'a-guess' } });
    await expect(ensureApi()).rejects.toBeInstanceOf(ApiUnverifiedError);
    const asked = sent.length;
    await expect(ensureApi()).rejects.toBeInstanceOf(ApiUnverifiedError);
    await expect(apiFetch('/api/plan', { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(ApiUnverifiedError);
    expect(sent).toHaveLength(asked);
  });

  it('a change of the app is refused at once as «cannot be reached», never as «not confirmed in time»', async () => {
    setApiConfig({ addresses: ['https://staging.example.com', 'https://copy.example.com'], instance: INSTANCE });
    withSession();
    const sent = network({ 'https://staging.example.com': { instance: 'Other_0123456789abcdef' }, 'https://copy.example.com': { proofKey: 'a-guess' } });
    const started = Date.now();
    const err = await api.createNote('private text').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('unavailable');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(notProbes(sent)).toEqual([]);
  });

  it('uploads are refused before the request is opened', async () => {
    setApiConfig({ addresses: ['https://staging.example.com'], instance: INSTANCE });
    withSession();
    network({ 'https://staging.example.com': { instance: 'Other_0123456789abcdef' } });
    await expect(ensureApi()).rejects.toBeInstanceOf(ApiUnverifiedError);
    const xhr = { open: vi.fn(), setRequestHeader: vi.fn(), withCredentials: false } as unknown as XMLHttpRequest;
    expect(() => openApiXhr(xhr, 'POST', '/api/steps/x/attachments')).toThrow(ApiUnverifiedError);
    expect(xhr.open).not.toHaveBeenCalled();
    expect(xhr.setRequestHeader).not.toHaveBeenCalled();
  });

  it('the short key of the pictures is added only once the address in use passed the checks', async () => {
    setApiConfig({ addresses: ['https://copy.example.com', 'https://b.example2.com'], instance: INSTANCE });
    withSession();
    expect(mediaUrl('/api/me/avatar')).toBe('https://copy.example.com/api/me/avatar');
    network({ 'https://copy.example.com': { proofKey: 'a-guess' }, 'https://b.example2.com': { proofKey: SESSION_KEY } });
    await ensureApi();
    expect(mediaUrl('/api/me/avatar')).toBe('https://b.example2.com/api/me/avatar?media=7.99.sig');
  });

  it('recovers when an address passes again: the session then goes to that address only', async () => {
    setApiConfig({ addresses: ['https://staging.example.com', 'https://b.example2.com'], instance: INSTANCE });
    withSession();
    network({ 'https://staging.example.com': { instance: 'Other_0123456789abcdef' }, 'https://b.example2.com': { fail: true } });
    await expect(apiFetch('/api/plan')).rejects.toBeInstanceOf(ApiUnverifiedError);
    const sent = network({ 'https://staging.example.com': { instance: 'Other_0123456789abcdef' }, 'https://b.example2.com': { proofKey: SESSION_KEY } });
    // The connection monitor walks again sooner than the pause
    expect(await findApiAgain()).toBe(true);
    const res = await apiFetch('/api/plan');
    expect(res.status).toBe(200);
    const plan = notProbes(sent);
    expect(plan).toEqual([{ url: 'https://b.example2.com/api/plan', method: 'GET', authorization: 'Bearer session-token', body: '' }]);
    // The questions of the walk never carried the session
    expect(sent.filter((s) => s.url.endsWith('/instance')).every((s) => s.authorization === null)).toBe(true);
  });

  it('one address on the page itself works as always (cookie, no question, nothing refused)', async () => {
    const sent = network({ '': {} });
    const res = await apiFetch('/api/plan');
    expect(res.status).toBe(200);
    expect(sent.map((s) => s.url)).toEqual(['/api/plan']);
  });
});
