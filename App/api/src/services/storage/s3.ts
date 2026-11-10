import { STORAGE } from '@plan/config';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { ObjectStore, StoredObject } from './objectStore.ts';

/**
 * A small client for S3-compatible object stores (AWS Signature Version 4), with only what the
 * application needs: put, get, delete and list objects, and create the bucket. Paths in the
 * «path» style (http://s3:8333/bucket/key: SeaweedFS, MinIO, Garage, R2) or the «virtual host»
 * style (https://bucket.s3.region.amazonaws.com/key: AWS).
 */

export interface S3Settings {
  /** http://s3:8333 (bundled), https://s3.us-east-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com… */
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
  /** Prepended to every key: «» or something like «plan/» */
  prefix: string;
  timeoutMs: number;
}

export type StorageErrorCode = 'unreachable' | 'denied' | 'failed';

export class StorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'StorageError';
  }
}

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const sha256hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string): Buffer => createHmac('sha256', key).update(data).digest();

/** URI encoding of Signature Version 4 (RFC 3986: also ! ' ( ) *) */
export function uriEncode(s: string, keepSlash = false): string {
  const out = encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return keepSlash ? out.replace(/%2F/g, '/') : out;
}

export function canonicalQuery(query: Readonly<Record<string, string>>): string {
  return Object.keys(query)
    .map((k) => [uriEncode(k), uriEncode(query[k] ?? '')] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

export interface SignInput {
  method: string;
  /** host[:port], exactly as the request sends it */
  host: string;
  /** Canonical (already encoded) path: «/bucket/key» */
  path: string;
  query: Readonly<Record<string, string>>;
  /** Other headers to sign (names in lowercase) */
  headers: Readonly<Record<string, string>>;
  payloadHash: string;
  accessKey: string;
  secretKey: string;
  region: string;
  service: string;
  date: Date;
}

export interface Signed {
  authorization: string;
  amzDate: string;
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
}

/** Signature Version 4 of a request (docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html) */
export function signV4(i: SignInput): Signed {
  const amzDate = i.date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.headers)) headers[k.toLowerCase()] = v;
  headers['host'] = i.host;
  headers['x-amz-content-sha256'] = i.payloadHash;
  headers['x-amz-date'] = amzDate;
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${(headers[n] ?? '').trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [i.method, i.path, canonicalQuery(i.query), canonicalHeaders, signedHeaders, i.payloadHash].join('\n');
  const scope = `${day}/${i.region}/${i.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${i.secretKey}`, day), i.region), i.service), 'aws4_request');
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    amzDate,
    canonicalRequest,
    stringToSign,
    signature,
  };
}

function decodeXml(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decodeXml(m[1] ?? '') : null;
};

/** Requests that may be repeated when the store fails for a moment */
const RETRIES = [150, 600];
const DELETE_CONCURRENCY = 8;

export class S3Store implements ObjectStore {
  readonly kind = 's3' as const;
  private readonly base: URL;

  constructor(private readonly s: S3Settings) {
    this.base = new URL(s.endpoint);
  }

  private target(key: string | null, query: Readonly<Record<string, string>>): { url: string; host: string; path: string } {
    const root = this.base.pathname.replace(/\/+$/, '');
    const object = key === null ? '' : uriEncode(this.s.prefix + key, true);
    let host = this.base.host;
    let path: string;
    if (this.s.forcePathStyle) path = `${root}/${uriEncode(this.s.bucket)}${key === null ? '' : `/${object}`}`;
    else {
      host = `${this.s.bucket}.${host}`;
      path = `${root}/${object}`;
    }
    const qs = canonicalQuery(query);
    return { url: `${this.base.protocol}//${host}${path}${qs ? `?${qs}` : ''}`, host, path };
  }

  private async send(method: string, key: string | null, o: { query?: Record<string, string>; body?: Buffer; headers?: Record<string, string>; timeoutMs?: number; retry?: boolean } = {}): Promise<Response> {
    const query = o.query ?? {};
    const t = this.target(key, query);
    const payloadHash = o.body ? sha256hex(o.body) : EMPTY_SHA256;
    const extra = o.headers ?? {};
    let last: unknown = null;
    const retries = o.retry === false ? 0 : RETRIES.length;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const signed = signV4({ method, host: t.host, path: t.path, query, headers: extra, payloadHash, accessKey: this.s.accessKey, secretKey: this.s.secretKey, region: this.s.region, service: 's3', date: new Date() });
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? this.s.timeoutMs);
      try {
        const res = await fetch(t.url, {
          method,
          headers: { ...extra, 'x-amz-date': signed.amzDate, 'x-amz-content-sha256': payloadHash, authorization: signed.authorization },
          ...(o.body ? { body: o.body } : {}),
          signal: ctrl.signal,
        });
        // A store that is busy or restarting: try again a little later
        if ((res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) {
          await res.arrayBuffer().catch(() => undefined);
          last = new StorageError('failed', `The file storage answered ${res.status}`, res.status);
        } else return res;
      } catch (e) {
        last = e;
      } finally {
        clearTimeout(timer);
      }
      if (attempt < retries) await new Promise((r) => setTimeout(r, RETRIES[attempt] ?? 0));
    }
    if (last instanceof StorageError) throw last;
    throw new StorageError('unreachable', `The file storage cannot be reached (${this.base.host}): ${last instanceof Error ? last.message : String(last)}`);
  }

  private async fail(res: Response, what: string): Promise<never> {
    const body = await res.text().catch(() => '');
    const code = tag(body, 'Code') ?? String(res.status);
    const message = tag(body, 'Message') ?? '';
    const denied = res.status === 401 || res.status === 403;
    throw new StorageError(denied ? 'denied' : 'failed', `${what}: ${code}${message ? ` (${message})` : ''}`, res.status);
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const res = await this.send('PUT', key, { body: data, headers: { 'content-type': contentType } });
    if (!res.ok) await this.fail(res, 'The file could not be stored');
    await res.arrayBuffer().catch(() => undefined);
  }

  async create(key: string, data: Buffer, contentType: string): Promise<boolean> {
    const res = await this.send('PUT', key, { body: data, headers: { 'content-type': contentType, 'if-none-match': '*' }, retry: false });
    if (res.status === 412 || res.status === 409) {
      await res.arrayBuffer().catch(() => undefined);
      return false;
    }
    if (!res.ok) await this.fail(res, 'The file could not be created');
    await res.arrayBuffer().catch(() => undefined);
    return true;
  }

  async get(key: string): Promise<Buffer | null> {
    const res = await this.send('GET', key);
    if (res.status === 404) {
      await res.arrayBuffer().catch(() => undefined);
      return null;
    }
    if (!res.ok) await this.fail(res, 'The file could not be read');
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(keys: readonly string[]): Promise<void> {
    const queue = [...new Set(keys)];
    const errors: unknown[] = [];
    const worker = async (): Promise<void> => {
      for (let k = queue.shift(); k !== undefined; k = queue.shift()) {
        try {
          const res = await this.send('DELETE', k);
          if (!res.ok && res.status !== 404) await this.fail(res, 'The file could not be deleted');
          await res.arrayBuffer().catch(() => undefined);
        } catch (e) {
          errors.push(e);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, queue.length) }, worker));
    if (errors.length) throw errors[0];
  }

  async list(prefix: string): Promise<StoredObject[]> {
    const out: StoredObject[] = [];
    let token: string | null = null;
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix: this.s.prefix + prefix, 'max-keys': '1000' };
      if (token) query['continuation-token'] = token;
      const res = await this.send('GET', null, { query });
      if (!res.ok) await this.fail(res, 'The stored files could not be listed');
      const xml = await res.text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const body = m[1] ?? '';
        const key = tag(body, 'Key');
        if (key === null || !key.startsWith(this.s.prefix)) continue;
        const modified = tag(body, 'LastModified');
        out.push({ key: key.slice(this.s.prefix.length), size: Number(tag(body, 'Size') ?? 0), ...(modified ? { modified } : {}) });
      }
      token = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : null;
    } while (token);
    return out;
  }

  async ensureReady(): Promise<void> {
    const head = await this.send('HEAD', null);
    await head.arrayBuffer().catch(() => undefined);
    if (head.status === 404) {
      // The bucket is created; outside us-east-1 AWS needs to know where
      const body = this.s.region && this.s.region !== 'us-east-1' ? Buffer.from(`<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${this.s.region}</LocationConstraint></CreateBucketConfiguration>`) : undefined;
      const res = await this.send('PUT', null, body ? { body, headers: { 'content-type': 'application/xml' } } : {});
      // Created meanwhile by another instance: fine
      if (!res.ok && res.status !== 409) await this.fail(res, `The bucket «${this.s.bucket}» could not be created`);
      await res.arrayBuffer().catch(() => undefined);
    } else if (head.status === 401 || head.status === 403) {
      throw new StorageError('denied', `The file storage refused the keys (S3_ACCESS_KEY / S3_SECRET_KEY) for the bucket «${this.s.bucket}»`, head.status);
    } else if (!head.ok) throw new StorageError('failed', `The file storage answered ${head.status} for the bucket «${this.s.bucket}»`, head.status);
    // Write, read and delete a small object: the keys can do everything the application needs
    const probe = `.probe/${randomBytes(9).toString('hex')}`;
    const data = Buffer.from(`action-plan ${new Date().toISOString()}`);
    await this.put(probe, data, 'text/plain');
    const back = await this.get(probe);
    await this.delete([probe]);
    if (!back || !back.equals(data)) throw new StorageError('failed', 'The file storage did not give back what was written');
  }

  async reachable(): Promise<boolean> {
    try {
      const res = await this.send('HEAD', null, { timeoutMs: STORAGE.healthTimeoutMs, retry: false });
      await res.arrayBuffer().catch(() => undefined);
      return res.ok;
    } catch {
      return false;
    }
  }
}
