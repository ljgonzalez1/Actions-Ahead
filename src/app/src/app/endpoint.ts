import { API_ROUTE, normalizeApiBasePath, parseApiAddresses } from '@plan/config';
import type { ApiInstanceResponse, SessionGrant } from '@plan/core';
import { base64Url, hmacSha256 } from '../lib/hmac.ts';

/**
 * Where the API is and how every request reaches it (REQ_URL_SERVICES, REQ_API_CHAIN, REQ_API_PATH).
 *
 * The site server writes in the page the addresses of the API in the order they are tried
 * (<meta name="ap-api-addresses">: «self» is the address the page was opened on), its path
 * (API_BASE_PATH, «ap-api-path») and its identity («ap-api-instance»). With one address on the
 * page's own origin nothing changes: requests go to «/api/…» with the session cookie.
 *
 * With several addresses, or one on another origin:
 *  · the chain: every address is asked «who are you?» (GET …/instance) at once, and the first one
 *    in order that answers as this same API is used: the page's own address always is; any other
 *    must show the identity written in the page (or the one this browser met first) and, when an
 *    account is signed in, answer a fresh challenge with the key of its session (a proof no other
 *    installation can make). An address on plain http is skipped on a page opened over https
 *    (browsers block it). When an address stops answering, the chain is walked again;
 *  · the session travels as «Authorization: Bearer» (no third-party cookie): the API hands it to
 *    the app in the answer of the sign-in, kept on this device and forgotten when signing out or
 *    when the API says it ended. Pictures and files read by an address (<img>, links) carry a
 *    short key instead («?media=»), renewed with every reading of the session;
 *  · nothing that carries the session (the token, a password being signed in with, the short key of
 *    pictures) leaves the page before an address passed those checks: while none passes (also during
 *    the pause after a walk where none did) every request is refused here with ApiUnverifiedError,
 *    and only the questions of the walk, which carry no session, are sent.
 */

export const API_META = { addresses: 'ap-api-addresses', path: 'ap-api-path', instance: 'ap-api-instance' } as const;
const SESSION_KEY = 'ap:api-session';
const PIN_KEY = 'ap:api-instance';
const INSTANCE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** After a walk where no address answered, requests do not walk again before this long (the monitor does) */
const RETRY_WALK_MS = 5_000;

export interface ApiConfig {
  addresses: string[];
  path: string;
  instance: string;
}

interface KeptSession {
  token: string;
  media: string;
  proofKey: string;
  user: number;
}

function meta(name: string): string {
  try {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return '';
    return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';
  } catch {
    return '';
  }
}

/** The configuration as the page says it (outside a page, tests and workers: the same origin) */
export function readApiConfig(read: (name: string) => string = meta): ApiConfig {
  const { addresses } = parseApiAddresses(read(API_META.addresses));
  const instance = read(API_META.instance).trim();
  return {
    addresses: addresses.length ? addresses.slice(0, API_ROUTE.addressesMax) : [API_ROUTE.self],
    path: normalizeApiBasePath(read(API_META.path)) ?? API_ROUTE.internalPath,
    instance: INSTANCE_PATTERN.test(instance) ? instance : '',
  };
}

const pageOrigin = (): string => {
  try {
    return typeof location !== 'undefined' && typeof location.origin === 'string' ? location.origin.toLowerCase() : '';
  } catch {
    return '';
  }
};
/** '' for the page's own origin («self», or an address equal to it) */
const originOf = (address: string): string => (address === API_ROUTE.self || address === pageOrigin() ? '' : address);

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readKept(): KeptSession | null {
  try {
    const v = JSON.parse(storage()?.getItem(SESSION_KEY) ?? 'null') as Partial<KeptSession> | null;
    if (!v || typeof v.token !== 'string' || !v.token) return null;
    return { token: v.token, media: typeof v.media === 'string' ? v.media : '', proofKey: typeof v.proofKey === 'string' ? v.proofKey : '', user: Number.isSafeInteger(v.user) ? Number(v.user) : 0 };
  } catch {
    return null;
  }
}

let config = readApiConfig();
let origin = originOf(config.addresses[0] ?? API_ROUTE.self);
let verified = false;
/** The address in use passed the checks once in this page (it is this API, even while it does not answer) */
let trusted = false;
let walking: Promise<boolean> | null = null;
let lastFailedWalk = 0;
let kept: KeptSession | null = readKept();

// Another tab signed in or out: the same session here
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
  window.addEventListener('storage', (e) => {
    if (e.key === SESSION_KEY || e.key === null) kept = readKept();
  });

/** Some address is on another origin: the session travels as «Authorization: Bearer» */
export const bearerMode = (): boolean => config.addresses.some((a) => originOf(a) !== '');
/** The chain is used: more than one address, or one on another origin */
export const chainActive = (): boolean => config.addresses.length > 1 || bearerMode();

/** No address of the API passed the checks of the chain: the request was refused before anything was sent */
export class ApiUnverifiedError extends Error {
  override name = 'ApiUnverifiedError';
  constructor() {
    super('No address of the API could be verified as this installation: nothing was sent');
  }
}

export const isApiUnverified = (e: unknown): e is ApiUnverifiedError => e instanceof ApiUnverifiedError;

/** A request with the session may leave now: one address on the page's own origin, or an address that passed the checks */
export const apiReady = (): boolean => !chainActive() || verified;

/** Changes the configuration (tests; a page reads it once from its meta tags) */
export function setApiConfig(next: Partial<ApiConfig>): void {
  config = { ...readApiConfig(() => ''), ...next };
  origin = originOf(config.addresses[0] ?? API_ROUTE.self);
  verified = false;
  trusted = false;
  walking = null;
  lastFailedWalk = 0;
  kept = readKept();
}
export const apiConfig = (): ApiConfig => config;
/** The address in use ('' = the page's own origin) */
export const apiOrigin = (): string => origin;

/** The address of an API path («/api/…», as the API itself names it) at the address in use */
export function apiUrl(path: string): string {
  if (!path.startsWith(API_ROUTE.internalPath)) return path;
  return `${origin}${config.path}${path.slice(API_ROUTE.internalPath.length)}`;
}

/** The headers of the session (bearer mode): the token and the way the app wants new sessions */
export function sessionHeaders(): Record<string, string> {
  if (!bearerMode()) return {};
  const h: Record<string, string> = { [API_ROUTE.transportHeader]: API_ROUTE.transportBearer };
  if (kept?.token) h['Authorization'] = `Bearer ${kept.token}`;
  return h;
}

/** The options of a request to the API: the session (cookie or bearer) on top of the caller's */
export function apiInit(init: RequestInit = {}, opts: { session?: boolean } = {}): RequestInit {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined), ...(opts.session === false ? {} : sessionHeaders()) };
  return { ...init, headers, credentials: bearerMode() ? 'omit' : (init.credentials ?? 'include') };
}

/**
 * A request to the API: after finding it (the chain), with the session; a network failure walks the
 * chain again next time. Rejects with ApiUnverifiedError, before anything is sent, while no address
 * passed the checks.
 */
export async function apiFetch(path: string, init: RequestInit = {}, opts: { session?: boolean } = {}): Promise<Response> {
  await ensureApi();
  try {
    return await fetch(apiUrl(path), apiInit(init, opts));
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'AbortError')) addressLost();
    throw e;
  }
}

/** An XMLHttpRequest to the API (uploads with progress): call after ensureApi(); throws ApiUnverifiedError when no address passed the checks */
export function openApiXhr(xhr: XMLHttpRequest, method: string, path: string): void {
  if (!apiReady()) throw new ApiUnverifiedError();
  xhr.open(method, apiUrl(path));
  xhr.withCredentials = !bearerMode();
  for (const [k, v] of Object.entries(sessionHeaders())) xhr.setRequestHeader(k, v);
}

/**
 * The address of a picture or a file of the API for <img>, links and downloads (with the short key in
 * bearer mode, and only once the address in use passed the checks: the key is a credential too)
 */
export function mediaUrl(path: string): string {
  const url = apiUrl(path);
  if (!path.startsWith(API_ROUTE.internalPath) || !bearerMode() || !kept?.media || !trusted) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${API_ROUTE.mediaParam}=${encodeURIComponent(kept.media)}`;
}

/** The key under which the service worker keeps a file of a step, whatever the address of the API */
export const keptFileKey = (uid: string, thumb = false): string => `${API_ROUTE.internalPath}attachments/${uid}${thumb ? '/thumb' : ''}`;

/* ───────────── The session in bearer mode ───────────── */

function saveKept(next: KeptSession | null): void {
  kept = next;
  try {
    if (next) storage()?.setItem(SESSION_KEY, JSON.stringify(next));
    else storage()?.removeItem(SESSION_KEY);
  } catch {
    /* storage blocked: the session lasts while the page is open */
  }
}

function isGrant(v: unknown): v is SessionGrant {
  if (!v || typeof v !== 'object') return false;
  const g = v as Partial<SessionGrant>;
  return typeof g.media === 'string' && typeof g.proofKey === 'string' && (g.token === undefined || typeof g.token === 'string');
}

/** Keeps the session of an answer (sign-in, new password) and renews its keys (/api/auth/me); nothing in cookie mode */
export function noteSessionGrant(body: unknown): void {
  if (!bearerMode() || !body || typeof body !== 'object') return;
  const b = body as { session?: unknown; user?: { id?: unknown } };
  if (!isGrant(b.session)) return;
  const user = typeof b.user?.id === 'number' ? b.user.id : (kept?.user ?? 0);
  const token = b.session.token ?? (kept && kept.user === user ? kept.token : '');
  if (!token) return;
  saveKept({ token, media: b.session.media, proofKey: b.session.proofKey, user });
}

/** The session ended (signing out, or the API said it is not valid): forgotten on this device */
export function forgetApiSession(): void {
  if (kept || storage()?.getItem(SESSION_KEY)) saveKept(null);
}

/** There is a session kept for the bearer mode */
export const hasApiSession = (): boolean => !!kept?.token;

/* ───────────── The chain of addresses ───────────── */

const loopback = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
/** A page opened over https cannot call an http address (mixed content): skipped */
const blocked = (o: string): boolean => o.startsWith('http://') && !loopback.test(o) && pageOrigin().startsWith('https://');

function pinned(): string {
  try {
    const v = storage()?.getItem(PIN_KEY) ?? '';
    return INSTANCE_PATTERN.test(v) ? v : '';
  } catch {
    return '';
  }
}
function pin(instance: string): void {
  try {
    if (INSTANCE_PATTERN.test(instance) && pinned() !== instance) storage()?.setItem(PIN_KEY, instance);
  } catch {
    /* storage blocked */
  }
}

function nonce(): string {
  const bytes = new Uint8Array(API_ROUTE.nonceBytes);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

/** Asks one address who it is: true when it is this same API (see the comment of the module) */
export async function probeAddress(address: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const o = originOf(address);
  if (blocked(o)) return false;
  const challenge = nonce();
  const user = kept?.user ?? 0;
  const q = new URLSearchParams({ nonce: challenge, ...(user ? { user: String(user) } : {}) });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_ROUTE.probeTimeoutMs);
  try {
    const res = await fetchFn(`${o}${config.path}instance?${q.toString()}`, { credentials: 'omit', cache: 'no-store', signal: ctrl.signal });
    if (res.status !== 200 || res.redirected) return false;
    const body = (await res.json()) as Partial<ApiInstanceResponse> | null;
    const instance = typeof body?.instance === 'string' ? body.instance : '';
    if (!INSTANCE_PATTERN.test(instance)) return false;
    // The page's own address belongs to this installation: it names the API for the other ones
    if (o === '') {
      if (!config.instance) pin(instance);
      return true;
    }
    const expected = config.instance || pinned();
    if (expected && instance !== expected) return false;
    if (user && kept?.proofKey && body?.proof !== base64Url(hmacSha256(kept.proofKey, `proof:${challenge}`))) return false;
    if (!expected) pin(instance);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Every address is asked at once; the first one in order that is this API is used */
async function walk(fetchFn: typeof fetch = fetch): Promise<boolean> {
  const answers = config.addresses.map((a) => probeAddress(a, fetchFn));
  for (let i = 0; i < config.addresses.length; i++) {
    if (await answers[i]) {
      origin = originOf(config.addresses[i] ?? API_ROUTE.self);
      verified = true;
      trusted = true;
      return true;
    }
  }
  lastFailedWalk = Date.now();
  return false;
}

/**
 * The API was found (at once with one address on the page's own origin). Rejects with
 * ApiUnverifiedError when no address passes the checks, and during the pause after such a walk
 * (findApiAgain, the connection monitor, walks again sooner).
 */
export function ensureApi(): Promise<void> {
  if (apiReady()) return Promise.resolve();
  if (!walking && Date.now() - lastFailedWalk < RETRY_WALK_MS) return Promise.reject(new ApiUnverifiedError());
  walking ??= walk().finally(() => {
    walking = null;
  });
  return walking.then((found) => {
    if (!found) throw new ApiUnverifiedError();
  });
}

/** Walks the chain again now (the connection monitor, after a ping without answer): true when an address answered */
export async function findApiAgain(): Promise<boolean> {
  if (!chainActive()) return false;
  verified = false;
  lastFailedWalk = 0;
  walking ??= walk().finally(() => {
    walking = null;
  });
  return walking;
}

/** The address in use did not answer: the next request walks the chain again */
export function addressLost(): void {
  if (chainActive()) verified = false;
}

// The identity written by the site names this API from now on in this browser
if (config.instance) pin(config.instance);
