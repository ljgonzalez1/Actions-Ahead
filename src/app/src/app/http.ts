import { ACK, OPS } from '@plan/config';
import type { ApiErrorBody, ApiErrorCode, Issue, IssueParams } from '@plan/core';

/** What every request of the API shares: errors, confirmation times and the contact with the server */

export type AckSize = 'minor' | 'major';

/**
 * AP2_URL_SERVICIOS: the public address of the API as the browser reaches it. Empty (the default):
 * the API is on the same origin as the site, under /api/. With PUBLIC_API_URL set (another
 * origin, e.g. https://api.example.com), the site server writes it in
 * <meta name="ap-api-base" content="…"> and every request goes there (with the session cookie:
 * the API allows credentials only for the exact origin of the site, see docs/environment.md).
 */
export const API_BASE_META = 'ap-api-base';
const API_BASE_PATTERN = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/;

/** A configured API origin, or '' (same origin) when it is missing or not a plain http(s) origin */
export function sanitizeApiBase(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const v = raw.trim().replace(/\/+$/, '');
  return v.length <= 300 && API_BASE_PATTERN.test(v) ? v : '';
}

function readApiBase(): string {
  // Outside a page (tests, workers) there is no meta tag: the same origin
  try {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return '';
    return sanitizeApiBase(document.querySelector<HTMLMetaElement>(`meta[name="${API_BASE_META}"]`)?.content);
  } catch {
    return '';
  }
}

let apiBase = readApiBase();
/** Changes the API origin (tests, or a client that learns it later); '' = same origin */
export function setApiBase(raw: string): void {
  apiBase = sanitizeApiBase(raw);
}
/** The address of an API path («/api/…») for fetch, XMLHttpRequest, <img> and downloads */
export const apiUrl = (path: string): string => (apiBase && path.startsWith('/api/') ? `${apiBase}${path}` : path);

export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly extra: { params?: IssueParams; detail?: string; llm?: string; issues?: Issue[] } = {},
    /** The server could not be reached (or did not answer in time) */
    public readonly network = false,
  ) {
    super(message);
  }
}

const ack: Record<AckSize, number> = { minor: ACK.minorMs, major: ACK.majorMs };
export function setAckTimes(minorMs: number, majorMs: number): void {
  ack.minor = minorMs;
  ack.major = majorMs;
}
export const ackTime = (size: AckSize): number => ack[size];

/** How often and how long the app asks for the result of a change (from the server's settings) */
export const opTimes = { pollMs: OPS.pollMs as number, pollWindowMs: OPS.pollWindowMs as number };
export function setOpTimes(pollMs: number, pollWindowMs: number): void {
  if (pollMs > 0) opTimes.pollMs = pollMs;
  if (pollWindowMs >= 0) opTimes.pollWindowMs = pollWindowMs;
}

type Handler = () => void;
let onUnauthorized: Handler = () => undefined;
export const setUnauthorizedHandler = (h: Handler): void => {
  onUnauthorized = h;
};

/** Every answer of the API (not of a proxy in front of it) tells the connection monitor */
let onContact: Handler = () => undefined;
export const setContactHandler = (h: Handler): void => {
  onContact = h;
};
export const noteContact = (): void => onContact();

/** Answers of the gateway or of a proxy (not of the API) */
export const GATEWAY_ERRORS = [502, 503, 504];

export const offlineError = () => new ApiError(0, 'unavailable', 'There is no connection: the change was not made', {}, true);
export const timeoutError = () => new ApiError(504, 'ack-timeout', 'The change was not confirmed in time, so it was not made', {}, true);

export function isErrorBody(v: unknown): v is ApiErrorBody {
  return typeof v === 'object' && v !== null && 'error' in v && typeof (v as ApiErrorBody).error?.code === 'string';
}

/** The error of an answer, and whether the API itself gave it (a proxy's 502/503/504 page does not) */
export async function readError(res: Response, path: string): Promise<{ error: ApiError; ours: boolean }> {
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  if (res.status === 401 && !path.endsWith('/login') && !path.endsWith('/password') && !path.endsWith('/register')) onUnauthorized();
  if (isErrorBody(parsed)) {
    const e = parsed.error;
    noteContact();
    return { error: new ApiError(res.status, e.code, e.message, { params: e.params, detail: e.detail, llm: e.llm, issues: e.issues }, e.code === 'ack-timeout'), ours: true };
  }
  const network = GATEWAY_ERRORS.includes(res.status) && res.status !== 504;
  const error = new ApiError(res.status, network ? 'unavailable' : res.status === 504 ? 'ack-timeout' : 'server-error', network ? 'The server is not available' : 'Something went wrong', {}, network || res.status === 504);
  return { error, ours: !GATEWAY_ERRORS.includes(res.status) };
}

export async function errorFrom(res: Response, path: string): Promise<ApiError> {
  return (await readError(res, path)).error;
}

/** An error kept by the API for a change that failed (its body and status) */
export function errorOf(status: number, body: unknown): ApiError {
  if (isErrorBody(body)) {
    const e = body.error;
    return new ApiError(status, e.code, e.message, { params: e.params, detail: e.detail, llm: e.llm, issues: e.issues }, e.code === 'ack-timeout');
  }
  return new ApiError(status || 500, 'server-error', 'Something went wrong');
}
