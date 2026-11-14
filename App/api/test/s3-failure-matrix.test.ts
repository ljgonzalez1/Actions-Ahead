/** S3 failure-injection matrix: failures are observed through the production SigV4 client.
 * An in-process protocol double is NOT an AWS/MinIO conformance test; the QA
 * real-infrastructure suite covers the actual S3-compatible endpoint.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { S3Store, StorageError } from '../src/services/storage/s3.ts';

const config = { endpoint: 'https://objects.example.invalid:443', region: 'us-east-1', bucket: 'private', accessKey: 'test-key', secretKey: 'test-secret', forcePathStyle: true, prefix: 'qa/', timeoutMs: 60 };
const signed = (input: string | URL, init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  expect(String(input)).toMatch(/^https:\/\/objects\.example\.invalid/);
  expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=test-key\//);
  return headers;
};
const xml = (code: string) => `<Error><Code>${code}</Code></Error>`;

describe('S3 transient and permanent failures', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns null for a missing object; does not turn 404 into a retry storm', async () => {
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      signed(url, init);
      return new Response(xml('NoSuchKey'), { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    expect(await new S3Store(config).get('users/u/missing')).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reports 403 for a wrong access key without retrying', async () => {
    const fetcher = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const header = new Headers(init?.headers).get('authorization') ?? '';
      expect(header).toContain('Credential=incorrect-access-key/');
      return new Response(xml('InvalidAccessKeyId'), { status: 403 });
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(new S3Store({ ...config, accessKey: 'incorrect-access-key' }).get('private/file')).rejects.toMatchObject({ code: 'denied', status: 403 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reports access denied for validly signed but underprivileged requests', async () => {
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      signed(url, init);
      return new Response(xml('AccessDenied'), { status: 403 });
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(new S3Store(config).get('private/file')).rejects.toMatchObject({ code: 'denied', status: 403 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([500, 502, 503, 504])('retries HTTP %i only within the bounded budget and recovers', async (status) => {
    const bytes = Buffer.from('exact-content-\0\u00ff', 'latin1');
    let attempts = 0;
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      signed(url, init);
      attempts++;
      return attempts === 3 ? new Response(bytes, { status: 200 }) : new Response(xml('SlowDown'), { status });
    });
    vi.stubGlobal('fetch', fetcher);
    expect(await new S3Store(config).get('users/u/document')).toEqual(bytes);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('stops after three unsuccessful responses; never pretends an object was committed', async () => {
    const fetcher = vi.fn(async () => new Response(xml('ServiceUnavailable'), { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    const result = await new S3Store(config).put('users/u/will-not-save', Buffer.from('content'), 'text/plain').catch((e: unknown) => e);
    expect(result).toBeInstanceOf(StorageError);
    expect(result).toMatchObject({ code: 'failed', status: 503 });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('retries a transient network rejection, signing each attempt with the original body hash', async () => {
    const content = Buffer.from('safe payload');
    let attempts = 0;
    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const headers = signed(url, init);
      expect(headers.get('x-amz-content-sha256')).toBe(createHash('sha256').update(content).digest('hex'));
      expect(Buffer.from(init?.body as Uint8Array)).toEqual(content);
      if (++attempts === 1) throw new TypeError('transient connection error');
      return new Response('', { status: 200 });
    });
    vi.stubGlobal('fetch', fetcher);
    await new S3Store(config).put('users/u/file', content, 'text/plain');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('a timed-out request is aborted and retried, then the object is fetched', async () => {
    let calls = 0;
    let aborted = false;
    const fetcher = vi.fn(async (_url: string | URL, init?: RequestInit): Promise<Response> => {
      if (++calls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) throw new Error('Missing AbortSignal');
          signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('aborted', 'AbortError')); }, { once: true });
        });
      }
      return new Response(Buffer.from('recovered'), { status: 200 });
    });
    vi.stubGlobal('fetch', fetcher);
    expect((await new S3Store({ ...config, timeoutMs: 10 }).get('private/timed-out'))?.toString()).toBe('recovered');
    expect(aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('a persistently unreachable store reports unreachable and is not treated as an absent file', async () => {
    const fetcher = vi.fn(async () => { throw new TypeError('connection refused'); });
    vi.stubGlobal('fetch', fetcher);
    await expect(new S3Store(config).get('users/u/file')).rejects.toMatchObject({ code: 'unreachable' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('an absent bucket cannot be silently reported as a missing object during readiness', async () => {
    const fetcher = vi.fn(async (_: string | URL, init?: RequestInit) => {
      // HEAD is missing; bucket creation fails with an authorization error.
      return init?.method === 'HEAD' ? new Response(null, { status: 404 }) : new Response(xml('AccessDenied'), { status: 403 });
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(new S3Store(config).ensureReady()).rejects.toMatchObject({ code: 'denied', status: 403 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
