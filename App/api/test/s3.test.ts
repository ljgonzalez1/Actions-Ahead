import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalQuery, S3Store, signV4, StorageError, uriEncode } from '../src/services/storage/s3.ts';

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

/** A tiny S3 server in memory (fetch replaced): path style, checks that every request is signed */
function fakeS3(opts: { bucketExists?: boolean; deny?: boolean } = {}) {
  const objects = new Map<string, Buffer>();
  let bucket = opts.bucketExists ?? true;
  const calls: string[] = [];
  const fn = vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    calls.push(`${method} ${url.pathname}${url.search}`);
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
      const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>${items.map(([k, v]) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><Size>${v.length}</Size></Contents>`).join('')}</ListBucketResult>`;
      return new Response(xml, { status: 200 });
    }
    if (!bucket) return new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 });
    if (method === 'PUT') {
      const body = init?.body as Uint8Array;
      expect(headers.get('x-amz-content-sha256')).toBe(createHash('sha256').update(body).digest('hex'));
      objects.set(key, Buffer.from(body));
      return new Response('', { status: 200 });
    }
    if (method === 'GET') {
      const o = objects.get(key);
      return o ? new Response(o, { status: 200 }) : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
    }
    if (method === 'DELETE') {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response('', { status: 405 });
  });
  vi.stubGlobal('fetch', fn);
  return { objects, calls, fn, bucketExists: () => bucket };
}

const settings = { endpoint: 'http://s3:8333', region: 'us-east-1', bucket: 'files', accessKey: 'key', secretKey: 'secret', forcePathStyle: true, prefix: 'plan/', timeoutMs: 2000 };

describe('S3 store', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('puts, gets, lists and deletes under its prefix', async () => {
    const s3 = fakeS3();
    const store = new S3Store(settings);
    await store.put('users/u1/a', Buffer.from('hello'), 'text/plain');
    await store.put('users/u1/a.thumb.webp', Buffer.from('t'), 'image/webp');
    await store.put('users/u2/b', Buffer.from('other'), 'text/plain');
    expect([...s3.objects.keys()]).toEqual(['plan/users/u1/a', 'plan/users/u1/a.thumb.webp', 'plan/users/u2/b']);
    expect((await store.get('users/u1/a'))?.toString()).toBe('hello');
    expect(await store.get('users/u1/missing')).toBeNull();
    expect(await store.list('users/u1/')).toEqual([
      { key: 'users/u1/a', size: 5 },
      { key: 'users/u1/a.thumb.webp', size: 1 },
    ]);
    await store.delete(['users/u1/a', 'users/u1/a.thumb.webp', 'users/u1/never']);
    expect([...s3.objects.keys()]).toEqual(['plan/users/u2/b']);
  });

  it('creates a missing bucket and checks it can write, read and delete', async () => {
    const s3 = fakeS3({ bucketExists: false });
    await new S3Store(settings).ensureReady();
    expect(s3.bucketExists()).toBe(true);
    expect(s3.objects.size).toBe(0);
    expect(s3.calls.some((c) => c.startsWith('PUT /files/plan/.probe/'))).toBe(true);
  });

  it('wrong keys and an unreachable store are clear errors', async () => {
    fakeS3({ deny: true });
    await expect(new S3Store(settings).ensureReady()).rejects.toMatchObject({ code: 'denied' });
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const err = await new S3Store({ ...settings, timeoutMs: 200 }).get('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect((err as StorageError).code).toBe('unreachable');
    expect(await new S3Store(settings).reachable()).toBe(false);
  });

  it('virtual-host style for AWS', async () => {
    const fn = vi.fn(async (): Promise<Response> => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fn);
    await new S3Store({ ...settings, endpoint: 'https://s3.eu-west-1.amazonaws.com', region: 'eu-west-1', forcePathStyle: false, prefix: '' }).reachable();
    expect(String((fn.mock.calls[0] as unknown[])[0])).toBe('https://files.s3.eu-west-1.amazonaws.com/');
  });
});
