import { SECOND_MS, STORAGE_RETRY } from '@plan/config';
import { classifyStorageFailure, type StorageFailure } from '@plan/core';

/**
 * AP2_S3_RECUPERAR (the app side): a stored file (a thumbnail, a photo, a document) that cannot be
 * loaded never breaks the view around it. Its failure is classified (missing · denied · temporary);
 * only a temporary one is retried by itself, a limited number of times, waiting a random time that
 * grows exponentially (full jitter: many devices never retry at the same moment). A missing or
 * denied file shows its placeholder and a message at once (retrying would not change anything).
 */

export interface RetryPolicy {
  /** Retries after the first try */
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

/** The same limits as the server's requests to the store (shared/config STORAGE_RETRY) */
export const FILE_RETRY: RetryPolicy = { retries: STORAGE_RETRY.retries, baseDelayMs: STORAGE_RETRY.baseDelayMs, maxDelayMs: STORAGE_RETRY.maxDelayMs };

/** A «Retry-After» of the server is honoured up to this long (a longer one is left to the person's «Try again») */
const RETRY_AFTER_CAP_MS = 30 * SECOND_MS;

/** Whether the failure of try number `attempt` (0 = the first) is tried again by itself */
export function shouldRetry(failure: StorageFailure, attempt: number, policy: RetryPolicy = FILE_RETRY): boolean {
  return failure === 'temporary' && Number.isInteger(attempt) && attempt >= 0 && attempt < policy.retries;
}

/**
 * Wait before the retry that follows try number `attempt`: a random time in [0, base × 2^attempt]
 * (at most maxDelayMs), but never less than what the server asked for with Retry-After.
 */
export function retryDelayMs(attempt: number, policy: RetryPolicy = FILE_RETRY, random: () => number = Math.random, retryAfterMs: number | null = null): number {
  const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** Math.max(0, attempt));
  const r = Math.min(1, Math.max(0, random()));
  const jittered = Math.round(r * ceiling);
  const asked = retryAfterMs !== null && retryAfterMs > 0 ? Math.min(retryAfterMs, RETRY_AFTER_CAP_MS) : 0;
  return Math.max(jittered, asked);
}

/** «Retry-After» in seconds (the API never sends a date): milliseconds, or null */
export function retryAfterMsOf(header: string | null | undefined): number | null {
  if (!header) return null;
  const s = Number.parseInt(header.trim(), 10);
  return Number.isFinite(s) && s >= 0 && /^\s*\d+\s*$/.test(header) ? s * SECOND_MS : null;
}

/** The failure of an answer (status 0: no answer at all, a network failure) */
export function failureOfStatus(status: number, code?: string | null): StorageFailure {
  if (status === 0) return 'temporary';
  return classifyStorageFailure(status, code ?? null);
}

/** The same address with a parameter that changes on every retry (a cached failure is never served again) */
export function withRetryParam(src: string, attempt: number): string {
  if (attempt <= 0) return src;
  return `${src}${src.includes('?') ? '&' : '?'}r=${attempt}`;
}

/** A stored file that could not be loaded */
export class StorageFetchError extends Error {
  override name = 'StorageFetchError';
  constructor(
    readonly failure: StorageFailure,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`Stored file not loaded (${status}${code ? ` ${code}` : ''})`);
  }
}

/** The code of an error answer of the API, when it has one */
async function codeOf(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown } };
    return typeof body.error?.code === 'string' ? body.error.code : null;
  } catch {
    return null;
  }
}

export interface FetchRecoveryOptions {
  policy?: RetryPolicy;
  signal?: AbortSignal;
  /** Tests replace them */
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Loads a stored file, retrying temporary failures by the policy. Throws a StorageFetchError with
 * the classified failure when it gives up (the caller shows the placeholder and «Try again»).
 */
export async function fetchStoredFile(url: string, opts: FetchRecoveryOptions = {}): Promise<Response> {
  const policy = opts.policy ?? FILE_RETRY;
  const doFetch = opts.fetchImpl ?? ((u: string, init: RequestInit) => fetch(u, init));
  const sleep = opts.sleep ?? wait;
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let code: string | null = null;
    let retryAfter: number | null = null;
    try {
      // Cookies only to the page's own origin: an API on another origin reads the short key of the address (AP2_API_CADENA)
      const res = await doFetch(url, { credentials: 'same-origin', cache: 'no-store', ...(opts.signal ? { signal: opts.signal } : {}) });
      if (res.ok) return res;
      status = res.status;
      retryAfter = retryAfterMsOf(res.headers.get('Retry-After'));
      code = await codeOf(res);
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      status = 0;
    }
    const failure = failureOfStatus(status, code);
    if (!shouldRetry(failure, attempt, policy)) throw new StorageFetchError(failure, status, code);
    await sleep(retryDelayMs(attempt, policy, opts.random, retryAfter));
  }
}

/** The failure of anything thrown while loading a stored file */
export function failureOf(e: unknown): StorageFailure {
  return e instanceof StorageFetchError ? e.failure : 'temporary';
}

/** Why a picture shown with <img> did not load (the element does not tell): a light request for the same address */
export async function probeStoredFile(src: string, fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (u, init) => fetch(u, init)): Promise<StorageFailure> {
  try {
    const res = await fetchImpl(src, { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok) return 'temporary';
    return failureOfStatus(res.status, await codeOf(res));
  } catch {
    return 'temporary';
  }
}
