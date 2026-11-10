import { ACK, OPS } from '@plan/config';
import type { ApiErrorBody, ApiErrorCode, Issue, IssueParams } from '@plan/core';

/** What every request of the API shares: errors, confirmation times and the contact with the server */

export type AckSize = 'minor' | 'major';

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

let authGeneration = 0;
let accountUid: string | null = null;
export function bindRequestAccount(uid: string | null): void {
  accountUid = uid;
}
export const accountHeaders = (): Record<string, string> => accountUid ? { 'X-Plan-Account': accountUid } : {};
export const authRequestGeneration = (): number => authGeneration;
export const invalidateAuthRequests = (): void => { authGeneration++; };
export function requireCurrentAuthRequest(generation: number): void {
  if (generation !== authGeneration) throw new ApiError(0, 'unavailable', 'The session changed', {}, true);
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
export async function readError(res: Response, path: string, generation = authRequestGeneration()): Promise<{ error: ApiError; ours: boolean }> {
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  if (isErrorBody(parsed)) {
    const e = parsed.error;
    if (generation === authGeneration) {
      const accountCheck = path !== '/api/auth/login' && !path.startsWith('/api/auth/password');
      if (accountCheck && res.status === 401 && e.code === 'unauthorized') onUnauthorized();
      if (generation === authGeneration) noteContact();
    }
    return { error: new ApiError(res.status, e.code, e.message, { params: e.params, detail: e.detail, llm: e.llm, issues: e.issues }, e.code === 'ack-timeout'), ours: true };
  }
  const network = GATEWAY_ERRORS.includes(res.status) && res.status !== 504;
  const error = new ApiError(res.status, network ? 'unavailable' : res.status === 504 ? 'ack-timeout' : 'server-error', network ? 'The server is not available' : 'Something went wrong', {}, network || res.status === 504);
  return { error, ours: !GATEWAY_ERRORS.includes(res.status) };
}

export async function errorFrom(res: Response, path: string, generation?: number): Promise<ApiError> {
  return (await readError(res, path, generation)).error;
}

/** An error kept by the API for a change that failed (its body and status) */
export function errorOf(status: number, body: unknown): ApiError {
  if (isErrorBody(body)) {
    const e = body.error;
    return new ApiError(status, e.code, e.message, { params: e.params, detail: e.detail, llm: e.llm, issues: e.issues }, e.code === 'ack-timeout');
  }
  return new ApiError(status || 500, 'server-error', 'Something went wrong');
}
