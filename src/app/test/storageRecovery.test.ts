import { STORAGE_RETRY } from '@plan/config';
import { classifyStorageFailure } from '@plan/core';
import { describe, expect, it } from 'vitest';
import { failureOf, failureOfStatus, fetchStoredFile, FILE_RETRY, probeStoredFile, retryAfterMsOf, retryDelayMs, shouldRetry, StorageFetchError, withRetryParam } from '../src/lib/storageRecovery.ts';

/**
 * AP2_S3_RECUPERAR (app): a stored file that fails is classified (missing · denied · temporary);
 * only temporary failures are retried by themselves, a limited number of times, with exponential
 * backoff and jitter, honouring Retry-After. Fake fetch and sleep: no network, no real waiting.
 */

const json = (status: number, code: string | null, headers: Record<string, string> = {}) => new Response(code ? JSON.stringify({ error: { code, message: code } }) : 'oops', { status, headers: { 'Content-Type': 'application/json', ...headers } });

function fakeNetwork(answers: Array<Response | 'network'>) {
  const calls: string[] = [];
  const waits: number[] = [];
  const fetchImpl = async (url: string): Promise<Response> => {
    calls.push(url);
    const next = answers.shift();
    if (!next || next === 'network') throw new TypeError('Failed to fetch');
    return next;
  };
  const sleep = async (ms: number) => {
    waits.push(ms);
  };
  return { calls, waits, fetchImpl, sleep };
}

describe('classifying a failed stored file (AP2_S3_RECUPERAR)', () => {
  it.each([
    [404, 'file-missing', 'missing'],
    [404, null, 'missing'],
    [410, null, 'missing'],
    [404, 'avatar-missing', 'missing'],
    [403, null, 'denied'],
    [401, null, 'denied'],
    [502, 'storage-denied', 'denied'],
    [503, 'storage-unavailable', 'temporary'],
    [503, 'storage-timeout', 'temporary'],
    [500, null, 'temporary'],
    [504, null, 'temporary'],
    [429, 'rate-limited', 'temporary'],
    [0, null, 'temporary'],
  ] as const)('%i %s → %s', (status, code, failure) => {
    expect(failureOfStatus(status, code)).toBe(failure);
    if (status !== 0) expect(classifyStorageFailure(status, code)).toBe(failure);
  });
});

describe('retry policy', () => {
  it('uses the limits of the store requests', () => {
    expect(FILE_RETRY).toEqual({ retries: STORAGE_RETRY.retries, baseDelayMs: STORAGE_RETRY.baseDelayMs, maxDelayMs: STORAGE_RETRY.maxDelayMs });
  });

  it('retries only temporary failures, and only while tries are left (edges before, at and after the limit)', () => {
    const policy = { retries: 2, baseDelayMs: 100, maxDelayMs: 1000 };
    expect(shouldRetry('temporary', 0, policy)).toBe(true);
    expect(shouldRetry('temporary', 1, policy)).toBe(true);
    expect(shouldRetry('temporary', 2, policy)).toBe(false);
    expect(shouldRetry('temporary', 3, policy)).toBe(false);
    expect(shouldRetry('temporary', -1, policy)).toBe(false);
    expect(shouldRetry('temporary', 0.5, policy)).toBe(false);
    for (const attempt of [0, 1, 2]) {
      expect(shouldRetry('missing', attempt, policy)).toBe(false);
      expect(shouldRetry('denied', attempt, policy)).toBe(false);
    }
    expect(shouldRetry('temporary', 0, { ...policy, retries: 0 })).toBe(false);
  });

  it('waits a random time up to base × 2^attempt, never above the maximum (full jitter)', () => {
    const policy = { retries: 5, baseDelayMs: 100, maxDelayMs: 1000 };
    expect(retryDelayMs(0, policy, () => 1)).toBe(100);
    expect(retryDelayMs(1, policy, () => 1)).toBe(200);
    expect(retryDelayMs(3, policy, () => 1)).toBe(800);
    // At and after the maximum
    expect(retryDelayMs(4, policy, () => 1)).toBe(1000);
    expect(retryDelayMs(10, policy, () => 1)).toBe(1000);
    expect(retryDelayMs(2, policy, () => 0)).toBe(0);
    expect(retryDelayMs(2, policy, () => 0.5)).toBe(200);
    // A random source out of range is kept inside
    expect(retryDelayMs(1, policy, () => 7)).toBe(200);
    expect(retryDelayMs(1, policy, () => -3)).toBe(0);
    for (let i = 0; i < 50; i++) {
      const d = retryDelayMs(2, policy);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(400);
    }
  });

  it('honours Retry-After (up to 30 s) over a shorter random wait', () => {
    const policy = { retries: 2, baseDelayMs: 100, maxDelayMs: 1000 };
    expect(retryDelayMs(0, policy, () => 1, 5000)).toBe(5000);
    expect(retryDelayMs(0, policy, () => 1, 50)).toBe(100);
    expect(retryDelayMs(0, policy, () => 0, 30_000)).toBe(30_000);
    expect(retryDelayMs(0, policy, () => 0, 30_001)).toBe(30_000);
    expect(retryDelayMs(0, policy, () => 0, 0)).toBe(0);
  });

  it('reads Retry-After in seconds and ignores dates and garbage', () => {
    expect(retryAfterMsOf('5')).toBe(5000);
    expect(retryAfterMsOf(' 0 ')).toBe(0);
    expect(retryAfterMsOf(null)).toBeNull();
    expect(retryAfterMsOf('')).toBeNull();
    expect(retryAfterMsOf('Wed, 21 Oct 2026 07:28:00 GMT')).toBeNull();
    expect(retryAfterMsOf('-1')).toBeNull();
    expect(retryAfterMsOf('1.5')).toBeNull();
  });

  it('asks for a new address on every retry (no cached failure is reused)', () => {
    expect(withRetryParam('/api/attachments/u/thumb', 0)).toBe('/api/attachments/u/thumb');
    expect(withRetryParam('/api/attachments/u/thumb', 1)).toBe('/api/attachments/u/thumb?r=1');
    expect(withRetryParam('/api/attachments/u?inline=1', 2)).toBe('/api/attachments/u?inline=1&r=2');
  });
});

describe('loading a stored file', () => {
  const policy = { retries: 2, baseDelayMs: 100, maxDelayMs: 1000 };

  it('recovers after passing failures (503, network) within the retries', async () => {
    const net = fakeNetwork([json(503, 'storage-unavailable'), 'network', new Response('hola', { status: 200 })]);
    const res = await fetchStoredFile('/api/attachments/a', { policy, fetchImpl: net.fetchImpl, sleep: net.sleep, random: () => 1 });
    expect(await res.text()).toBe('hola');
    expect(net.calls).toHaveLength(3);
    expect(net.waits).toEqual([100, 200]);
  });

  it('gives up after the retries with a temporary failure (the reference is untouched: it is only a read)', async () => {
    const net = fakeNetwork([json(503, 'storage-timeout'), json(503, 'storage-timeout'), json(503, 'storage-timeout'), new Response('never')]);
    const err = await fetchStoredFile('/api/attachments/a', { policy, fetchImpl: net.fetchImpl, sleep: net.sleep, random: () => 0 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageFetchError);
    expect(err).toMatchObject({ failure: 'temporary', status: 503, code: 'storage-timeout' });
    expect(net.calls).toHaveLength(3);
    expect(failureOf(err)).toBe('temporary');
  });

  it('never retries a missing or a denied file', async () => {
    const missing = fakeNetwork([json(404, 'file-missing')]);
    await expect(fetchStoredFile('/x', { policy, fetchImpl: missing.fetchImpl, sleep: missing.sleep })).rejects.toMatchObject({ failure: 'missing' });
    expect(missing.calls).toHaveLength(1);
    const denied = fakeNetwork([json(502, 'storage-denied')]);
    await expect(fetchStoredFile('/x', { policy, fetchImpl: denied.fetchImpl, sleep: denied.sleep })).rejects.toMatchObject({ failure: 'denied' });
    expect(denied.calls).toHaveLength(1);
    expect(denied.waits).toEqual([]);
  });

  it('waits what the server asks with Retry-After', async () => {
    const net = fakeNetwork([json(503, 'storage-unavailable', { 'Retry-After': '5' }), new Response('ok')]);
    await fetchStoredFile('/x', { policy, fetchImpl: net.fetchImpl, sleep: net.sleep, random: () => 0 });
    expect(net.waits).toEqual([5000]);
  });

  it('an answer that is not the API error shape is still classified by its status', async () => {
    const net = fakeNetwork([json(403, null)]);
    await expect(fetchStoredFile('/x', { policy, fetchImpl: net.fetchImpl, sleep: net.sleep })).rejects.toMatchObject({ failure: 'denied', code: null });
  });

  it('a picture that failed in <img> is probed to learn why', async () => {
    expect(await probeStoredFile('/t', async () => json(404, 'file-missing'))).toBe('missing');
    expect(await probeStoredFile('/t', async () => json(502, 'storage-denied'))).toBe('denied');
    expect(await probeStoredFile('/t', async () => json(503, 'storage-unavailable'))).toBe('temporary');
    // It answers now: it was a passing failure
    expect(await probeStoredFile('/t', async () => new Response('ok'))).toBe('temporary');
    expect(
      await probeStoredFile('/t', async () => {
        throw new TypeError('offline');
      }),
    ).toBe('temporary');
    expect(failureOf(new Error('anything'))).toBe('temporary');
  });
});
