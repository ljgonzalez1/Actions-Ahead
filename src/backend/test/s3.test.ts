import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_RETRY } from '@plan/config';
import { classifyStorageStatus } from '../src/services/storage/objectStore.ts';
import { backoffDelayMs, canonicalQuery, S3Store, signV4, StorageError, transferTimeoutMs, uriEncode } from '../src/services/storage/s3.ts';

// Examples of the AWS documentation (Signature Version 4, header-based authentication)
const AK = 'AKIAIOSFODNN7EXAMPLE';
const SK = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const DATE = new Date('2013-05-24T00:00:00Z');
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const base = { accessKey: AK, secretKey: SK, region: 'us-east-1', service: 's3', date: DATE, host: 'examplebucket.s3.amazonaws.com' };

describe('Signature Version 4', () => {
  it('GET an object (with Range)', () => {
    const s = signV4({ ...base, method: 'GET', path: '/test.txt', query: {}, headers: { range: 'bytes=0-9' }, payloadHash: EMPTY });
    expect(s.signature).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    expect(s.authorization).toBe(`AWS4-HMAC-SHA256 Credential=${AK}/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=${s.signature}`);
  });

  it('PUT an object (payload hash, encoded key)', () => {
    const body = 'Welcome to Amazon S3.';
    const hash = createHash('sha256').update(body).digest('hex');
    const s = signV4({ ...base, method: 'PUT', path: `/${uriEncode('test$file.text', true)}`, query: {}, headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' }, payloadHash: hash });
    expect(s.signature).toBe('98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });

  it('GET with a query (lifecycle) and listing (prefix, max-keys)', () => {
    expect(signV4({ ...base, method: 'GET', path: '/', query: { lifecycle: '' }, headers: {}, payloadHash: EMPTY }).signature).toBe('fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543');
    expect(signV4({ ...base, method: 'GET', path: '/', query: { 'max-keys': '2', prefix: 'J' }, headers: {}, payloadHash: EMPTY }).signature).toBe('34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
  });

  it('encodes as RFC 3986 and sorts the query', () => {
    expect(uriEncode("a b!'()*~/x", false)).toBe('a%20b%21%27%28%29%2A~%2Fx');
    expect(uriEncode('users/a b', true)).toBe('users/a%20b');
    expect(canonicalQuery({ prefix: 'users/', 'list-type': '2' })).toBe('list-type=2&prefix=users%2F');
  });
});

/**
 * A tiny S3 server in memory (fetch replaced): path style, checks that every request is signed, ETags
 * (MD5), HEAD of objects and, when `conditional`, «If-None-Match: *» on PUT and «If-Match» on DELETE
 */
function fakeS3(opts: { bucketExists?: boolean; deny?: boolean; conditional?: boolean } = {}) {
  const objects = new Map<string, Buffer>();
  let bucket = opts.bucketExists ?? true;
  const calls: string[] = [];
  const etagOf = (b: Buffer) => `"${createHash('md5').update(b).digest('hex')}"`;
  const fn = vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    calls.push(`${method} ${url.pathname}${url.search}${headers.get('if-none-match') ? ' if-none-match' : ''}${headers.get('if-match') ? ' if-match' : ''}`);
    if (!headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256 Credential=key/')) return new Response('', { status: 403 });
    if (opts.deny) return new Response('<Error><Code>AccessDenied</Code><Message>no</Message></Error>', { status: 403 });
    const [, b, ...rest] = url.pathname.split('/');
    const key = decodeURIComponent(rest.join('/'));
    if (b !== 'files') return new Response('', { status: 404 });
    if (!key) {
      if (method === 'HEAD') return new Response(null, { status: bucket ? 200 : 404 });
      if (method === 'PUT') {
        bucket = true;
        return new Response('', { status: 200 });
      }
      const prefix = url.searchParams.get('prefix') ?? '';
      const items = [...objects.entries()].filter(([k]) => k.startsWith(prefix));
      const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>${items.map(([k, v]) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><Size>${v.length}</Size><ETag>${etagOf(v).replace(/"/g, '&quot;')}</ETag></Contents>`).join('')}</ListBucketResult>`;
      return new Response(xml, { status: 200 });
    }
    if (!bucket) return new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 });
    if (method === 'PUT') {
      const body = init?.body as Uint8Array;
      expect(headers.get('x-amz-content-sha256')).toBe(createHash('sha256').update(body).digest('hex'));
      if (opts.conditional && headers.get('if-none-match') === '*' && objects.has(key)) return new Response('<Error><Code>PreconditionFailed</Code></Error>', { status: 412 });
      objects.set(key, Buffer.from(body));
      return new Response('', { status: 200, headers: { etag: etagOf(Buffer.from(body)) } });
    }
    if (method === 'GET' || method === 'HEAD') {
      const o = objects.get(key);
      if (!o) return new Response(method === 'HEAD' ? null : '<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
      return new Response(method === 'HEAD' ? null : o, { status: 200, headers: { etag: etagOf(o), 'content-length': String(o.length) } });
    }
    if (method === 'DELETE') {
      const o = objects.get(key);
      const ifMatch = headers.get('if-match');
      if (opts.conditional && ifMatch && o && ifMatch !== etagOf(o)) return new Response('<Error><Code>PreconditionFailed</Code></Error>', { status: 412 });
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response('', { status: 405 });
  });
  vi.stubGlobal('fetch', fn);
  return { objects, calls, fn, bucketExists: () => bucket };
}

const settings = { endpoint: 'http://s3:8333', region: 'us-east-1', bucket: 'files', accessKey: 'key', secretKey: 'secret', forcePathStyle: true, prefix: 'plan/', timeoutMs: 2000 };
/** No real waiting between retries (the delays asked for are recorded) */
const noWait = (delays: number[] = []) => ({ sleep: async (ms: number) => void delays.push(ms), random: () => 0.5 });

describe('S3 store', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('puts, gets, heads, lists and deletes under its prefix', async () => {
    const s3 = fakeS3();
    const store = new S3Store(settings, noWait());
    const put = await store.put('users/u1/a', Buffer.from('hello'), 'text/plain');
    expect(put.etag).toBe(`"${createHash('md5').update('hello').digest('hex')}"`);
    await store.put('users/u1/a.thumb.webp', Buffer.from('t'), 'image/webp');
    await store.put('users/u2/b', Buffer.from('other'), 'text/plain');
    expect([...s3.objects.keys()]).toEqual(['plan/users/u1/a', 'plan/users/u1/a.thumb.webp', 'plan/users/u2/b']);
    expect((await store.get('users/u1/a'))?.toString()).toBe('hello');
    expect(await store.get('users/u1/missing')).toBeNull();
    expect(await store.head('users/u1/a')).toEqual({ size: 5, etag: put.etag });
    expect(await store.head('users/u1/missing')).toBeNull();
    expect((await store.list('users/u1/')).map((o) => ({ key: o.key, size: o.size }))).toEqual([
      { key: 'users/u1/a', size: 5 },
      { key: 'users/u1/a.thumb.webp', size: 1 },
    ]);
    // S3 answers 204 for a key that does not exist: deleting it is not an error
    expect(['deleted', 'absent']).toContain(await store.deleteOne('users/u1/never'));
    await store.delete(['users/u1/a', 'users/u1/a.thumb.webp', 'users/u1/never']);
    expect([...s3.objects.keys()]).toEqual(['plan/users/u2/b']);
  });

  it('AP2_S3_CONFIG: creates a missing bucket and checks it can write, read and delete (the probe never stays)', async () => {
    const s3 = fakeS3({ bucketExists: false, conditional: true });
    const report = await new S3Store(settings, noWait()).ensureReady();
    expect(s3.bucketExists()).toBe(true);
    expect(report.bucketCreated).toBe(true);
    expect(s3.objects.size).toBe(0);
    expect(s3.calls.some((c) => c.startsWith('PUT /files/plan/.probe/'))).toBe(true);
    expect(report.steps).toEqual(['bucket created', 'written', 'read back', 'conditional write supported', 'conditional delete supported', 'deleted']);
    expect(report.capabilities).toEqual({ conditionalWrite: true, conditionalDelete: true });
  });

  it('AP2_S3_CONFIG: finds out that a store ignores the conditions (then it relies on the reservations in PostgreSQL)', async () => {
    const s3 = fakeS3({ conditional: false });
    const store = new S3Store(settings, noWait());
    const report = await store.ensureReady();
    expect(report.capabilities).toEqual({ conditionalWrite: false, conditionalDelete: false });
    expect(store.capabilities).toEqual(report.capabilities);
    expect(s3.objects.size).toBe(0);
    // Forced off: no conditional probe at all
    const off = fakeS3({ conditional: true });
    const r2 = await new S3Store({ ...settings, conditional: 'off' }, noWait()).ensureReady();
    expect(r2.capabilities).toEqual({ conditionalWrite: false, conditionalDelete: false });
    expect(off.calls.some((c) => c.includes('if-none-match') || c.includes('if-match'))).toBe(false);
  });

  it('AP2_S3_CLAVES_USUARIO: «If-None-Match: *» never overwrites an existing key; «If-Match» never deletes a changed object', async () => {
    const s3 = fakeS3({ conditional: true });
    const store = new S3Store(settings, noWait());
    await store.ensureReady();
    await store.put('users/u1/x', Buffer.from('first'), 'text/plain', { ifAbsent: true });
    const err = await store.put('users/u1/x', Buffer.from('second'), 'text/plain', { ifAbsent: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect((err as StorageError).code).toBe('precondition');
    expect(s3.objects.get('plan/users/u1/x')?.toString()).toBe('first');
    const stale = await store.deleteOne('users/u1/x', { ifMatch: '"not-the-etag"' }).catch((e: unknown) => e);
    expect((stale as StorageError).code).toBe('precondition');
    expect(s3.objects.has('plan/users/u1/x')).toBe(true);
    const head = await store.head('users/u1/x');
    expect(await store.deleteOne('users/u1/x', { ifMatch: head?.etag ?? null })).toBe('deleted');
  });

  it('AP2_S3_RECUPERAR: retries only transient failures, with exponential backoff and jitter', async () => {
    const delays: number[] = [];
    const statuses = [503, 500, 200];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(statuses.length > 1 ? '' : 'ok', { status: statuses.shift() ?? 200 })),
    );
    expect((await new S3Store(settings, noWait(delays)).get('k'))?.toString()).toBe('ok');
    expect(delays).toEqual([backoffDelayMs(0, () => 0.5), backoffDelayMs(1, () => 0.5)]);
    // Permanent failures are not retried: 403 once, 404 once
    const calls = vi.fn(async () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 }));
    vi.stubGlobal('fetch', calls);
    const denied = await new S3Store(settings, noWait()).get('k').catch((e: unknown) => e);
    expect((denied as StorageError).code).toBe('denied');
    expect(calls).toHaveBeenCalledTimes(1);
    const missing = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', missing);
    expect(await new S3Store(settings, noWait()).get('k')).toBeNull();
    expect(missing).toHaveBeenCalledTimes(1);
    // Always 503: the retries end with an «unavailable» error
    const busy = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', busy);
    const down = await new S3Store(settings, noWait()).get('k').catch((e: unknown) => e);
    expect((down as StorageError).code).toBe('unavailable');
    expect(busy).toHaveBeenCalledTimes(STORAGE_RETRY.retries + 1);
  });

  it('wrong keys, an unreachable store and a store that does not answer in time are clear, distinct errors', async () => {
    fakeS3({ deny: true });
    await expect(new S3Store(settings, noWait()).ensureReady()).rejects.toMatchObject({ code: 'denied' });
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const err = await new S3Store({ ...settings, timeoutMs: 200 }, noWait()).get('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect((err as StorageError).code).toBe('unavailable');
    expect((err as StorageError).transient).toBe(true);
    expect(await new S3Store(settings, noWait()).reachable()).toBe(false);
    // A request that never answers is aborted at its timeout
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: string | URL, init?: RequestInit) => new Promise<Response>((_ok, ko) => init?.signal?.addEventListener('abort', () => ko(new Error('aborted'))))),
    );
    const slow = await new S3Store({ ...settings, timeoutMs: 30 }, noWait()).get('x').catch((e: unknown) => e);
    expect((slow as StorageError).code).toBe('timeout');
  });

  it('a retried conditional write that finds its own first try (the answer was lost) is not a collision', async () => {
    const objects = new Map<string, Buffer>();
    let first = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const key = new URL(String(input)).pathname;
        const method = init?.method ?? 'GET';
        if (method === 'PUT') {
          if (objects.has(key)) return new Response('', { status: 412 });
          objects.set(key, Buffer.from(init?.body as Uint8Array));
          // The store wrote it, but the answer is lost (a 503 from a proxy in front)
          if (first) {
            first = false;
            return new Response('', { status: 503 });
          }
          return new Response('', { status: 200 });
        }
        const o = objects.get(key);
        return o ? new Response(null, { status: 200, headers: { etag: `"${createHash('md5').update(o).digest('hex')}"`, 'content-length': String(o.length) } }) : new Response(null, { status: 404 });
      }),
    );
    const store = new S3Store({ ...settings, conditional: 'on' }, noWait());
    expect((await store.put('users/u/k', Buffer.from('mine'), 'text/plain', { ifAbsent: true })).etag).toBe(`"${createHash('md5').update('mine').digest('hex')}"`);
  });

  it('virtual-host style for AWS', async () => {
    const fn = vi.fn(async (): Promise<Response> => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fn);
    await new S3Store({ ...settings, endpoint: 'https://s3.eu-west-1.amazonaws.com', region: 'eu-west-1', forcePathStyle: false, prefix: '' }).reachable();
    expect(String((fn.mock.calls[0] as unknown[])[0])).toBe('https://files.s3.eu-west-1.amazonaws.com/');
  });
});

describe('AP2_S3_RECUPERAR · classification, backoff and transfer timeouts', () => {
  it.each([
    [404, 'missing'],
    [401, 'denied'],
    [403, 'denied'],
    [408, 'timeout'],
    [409, 'precondition'],
    [412, 'precondition'],
    [400, 'failed'],
    [429, 'unavailable'],
    [500, 'unavailable'],
    [503, 'unavailable'],
    [599, 'unavailable'],
  ] as const)('HTTP %i → %s', (status, code) => {
    expect(classifyStorageStatus(status)).toBe(code);
  });

  it('full jitter: between 0 and min(max, base × 2^n), never above the cap', () => {
    const base = STORAGE_RETRY.baseDelayMs;
    expect(backoffDelayMs(0, () => 0)).toBe(0);
    expect(backoffDelayMs(0, () => 0.999)).toBe(Math.floor(0.999 * base));
    expect(backoffDelayMs(1, () => 0.999)).toBe(Math.floor(0.999 * base * 2));
    expect(backoffDelayMs(30, () => 0.999)).toBe(Math.floor(0.999 * STORAGE_RETRY.maxDelayMs));
    expect(backoffDelayMs(-1, () => 0.5)).toBe(Math.floor(0.5 * base));
  });

  it('a transfer gets the time its bytes need on a slow link, up to a ceiling', () => {
    expect(transferTimeoutMs(39_000, 0)).toBe(39_000);
    expect(transferTimeoutMs(39_000, STORAGE_RETRY.slowBytesPerSecond)).toBe(40_000);
    expect(transferTimeoutMs(39_000, STORAGE_RETRY.slowBytesPerSecond * 10_000)).toBe(STORAGE_RETRY.maxTransferMs);
  });
});
