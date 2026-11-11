import { STORAGE, STORAGE_RETRY } from '@plan/config';
import type { StorageCapabilities } from '@plan/core';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { classifyStorageStatus, StorageError, type DeleteOptions, type DeleteOutcome, type ObjectStore, type PutOptions, type SelfCheckReport, type StoredObject } from './objectStore.ts';

export { StorageError } from './objectStore.ts';
export type { StorageErrorCode } from './objectStore.ts';

/**
 * A small client for S3-compatible object stores (AWS Signature Version 4) with what the application
 * needs (AP2_S3_CONFIG): put (optionally «If-None-Match: *»), get, head, delete (optionally
 * «If-Match»), list and create the bucket. One adapter for every provider: the endpoint, region,
 * bucket, credentials, TLS (an https:// endpoint; extra CAs with NODE_EXTRA_CA_CERTS) and the
 * addressing style are settings:
 *  · path style  http://s3:7070/bucket/key (versitygw, MinIO, Garage, R2…)
 *  · virtual host https://bucket.s3.region.amazonaws.com/key (AWS)
 *
 * Failures are classified (StorageError.code) and only transient ones (5xx, 429, timeout, network)
 * are retried, a limited number of times with exponential backoff and full jitter (AP2_S3_RECUPERAR).
 */

/** auto: the self-check finds out · on: always send the conditions · off: never */
export type ConditionalMode = 'auto' | 'on' | 'off';

export interface S3Settings {
  /** http://s3:7070 (bundled), https://s3.us-east-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com… */
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
  /** Prepended to every key: «» or something like «plan/» */
  prefix: string;
  /** Timeout of a request without a large body */
  timeoutMs: number;
  /** Conditional writes and deletes (S3_CONDITIONAL_WRITES) */
  conditional?: ConditionalMode;
}

/** What the client needs from the outside world (the tests replace them) */
export interface S3Runtime {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}

const defaultRuntime = (): S3Runtime => ({ fetch: (input, init) => globalThis.fetch(input, init), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), random: Math.random });

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const sha256hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const md5Etag = (data: Buffer): string => `"${createHash('md5').update(data).digest('hex')}"`;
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

/**
 * Wait before the n-th retry (0-based): «full jitter», a random time between 0 and
 * min(maxDelayMs, baseDelayMs × 2^n), so many clients never retry in bursts
 */
export function backoffDelayMs(retry: number, random: () => number = Math.random, base: number = STORAGE_RETRY.baseDelayMs, max: number = STORAGE_RETRY.maxDelayMs): number {
  const ceiling = Math.min(max, base * 2 ** Math.max(0, retry));
  return Math.floor(random() * ceiling);
}

/** Timeout of a transfer of `bytes`: the request timeout plus the time those bytes need on a slow link */
export function transferTimeoutMs(baseMs: number, bytes: number): number {
  const extra = Math.ceil((Math.max(0, bytes) / STORAGE_RETRY.slowBytesPerSecond) * 1000);
  return Math.min(STORAGE_RETRY.maxTransferMs, baseMs + extra);
}

const DELETE_CONCURRENCY = 8;
/** An etag no object has (the probe of conditional deletes) */
const NO_SUCH_ETAG = '"00000000000000000000000000000000"';

interface SendOptions {
  query?: Record<string, string>;
  body?: Buffer;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retry?: boolean;
}

export class S3Store implements ObjectStore {
  readonly kind = 's3' as const;
  readonly identity: string;
  capabilities: StorageCapabilities;
  private readonly base: URL;
  private readonly rt: S3Runtime;

  constructor(
    private readonly s: S3Settings,
    runtime: Partial<S3Runtime> = {},
  ) {
    this.base = new URL(s.endpoint);
    this.rt = { ...defaultRuntime(), ...runtime };
    // The same objects whatever the instance: a fingerprint of where they are (never the keys)
    this.identity = createHash('sha256').update(`${this.base.origin}${this.base.pathname}|${s.bucket}|${s.prefix}`).digest('hex').slice(0, 24);
    const on = s.conditional === 'on';
    this.capabilities = { conditionalWrite: on, conditionalDelete: on };
  }

  describe() {
    return { endpoint: `${this.base.origin}${this.base.pathname.replace(/\/+$/, '')}`, bucket: this.s.bucket, prefix: this.s.prefix, pathStyle: this.s.forcePathStyle };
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

  /**
   * One request, retried (when allowed) on transient failures only. Returns the response of the
   * store, whatever its status (except a transient one after the last retry, which throws).
   */
  private async send(method: string, key: string | null, o: SendOptions = {}): Promise<{ res: Response; retried: number }> {
    const query = o.query ?? {};
    const t = this.target(key, query);
    const payloadHash = o.body ? sha256hex(o.body) : EMPTY_SHA256;
    const extra = o.headers ?? {};
    const retries = o.retry === false ? 0 : STORAGE_RETRY.retries;
    const timeoutMs = o.timeoutMs ?? (o.body ? transferTimeoutMs(this.s.timeoutMs, o.body.length) : this.s.timeoutMs);
    let last: StorageError | null = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) await this.rt.sleep(backoffDelayMs(attempt - 1, this.rt.random));
      const signed = signV4({ method, host: t.host, path: t.path, query, headers: extra, payloadHash, accessKey: this.s.accessKey, secretKey: this.s.secretKey, region: this.s.region, service: 's3', date: new Date() });
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort();
      }, timeoutMs);
      try {
        const res = await this.rt.fetch(t.url, {
          method,
          headers: { ...extra, 'x-amz-date': signed.amzDate, 'x-amz-content-sha256': payloadHash, authorization: signed.authorization },
          ...(o.body ? { body: o.body } : {}),
          signal: ctrl.signal,
        });
        const code = res.ok ? null : classifyStorageStatus(res.status);
        if (code === 'unavailable' || code === 'timeout') {
          await res.arrayBuffer().catch(() => undefined);
          last = new StorageError(code, `The file storage answered ${res.status}`, res.status);
        } else return { res, retried: attempt };
      } catch (e) {
        last = timedOut
          ? new StorageError('timeout', `The file storage did not answer within ${Math.round(timeoutMs / 1000)} s (${this.base.host})`)
          : new StorageError('unavailable', `The file storage cannot be reached (${this.base.host}): ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        clearTimeout(timer);
      }
    }
    throw last ?? new StorageError('unavailable', 'The file storage cannot be reached');
  }

  private async fail(res: Response, what: string): Promise<never> {
    const body = await res.text().catch(() => '');
    const code = tag(body, 'Code') ?? String(res.status);
    const message = tag(body, 'Message') ?? '';
    throw new StorageError(classifyStorageStatus(res.status), `${what}: ${code}${message ? ` (${message})` : ''}`, res.status);
  }

  async put(key: string, data: Buffer, contentType: string, opts: PutOptions = {}): Promise<{ etag: string | null }> {
    const conditional = !!opts.ifAbsent && this.capabilities.conditionalWrite;
    const { res, retried } = await this.send('PUT', key, { body: data, headers: { 'content-type': contentType, ...(conditional ? { 'if-none-match': '*' } : {}) } });
    if (res.ok) {
      await res.arrayBuffer().catch(() => undefined);
      return { etag: res.headers.get('etag') };
    }
    // A retry of a conditional write may find our own first try (its answer was lost): the same bytes are not a collision
    if (conditional && retried > 0 && (res.status === 412 || res.status === 409)) {
      await res.arrayBuffer().catch(() => undefined);
      const there = await this.head(key);
      if (there && there.size === data.length && there.etag === md5Etag(data)) return { etag: there.etag };
      throw new StorageError('precondition', 'The key already exists', res.status);
    }
    return this.fail(res, 'The file could not be stored');
  }

  async get(key: string, expectedBytes = 0): Promise<Buffer | null> {
    const { res } = await this.send('GET', key, expectedBytes > 0 ? { timeoutMs: transferTimeoutMs(this.s.timeoutMs, expectedBytes) } : {});
    if (res.status === 404) {
      await res.arrayBuffer().catch(() => undefined);
      return null;
    }
    if (!res.ok) await this.fail(res, 'The file could not be read');
    return Buffer.from(await res.arrayBuffer());
  }

  async head(key: string): Promise<{ size: number; etag: string | null } | null> {
    const { res } = await this.send('HEAD', key);
    await res.arrayBuffer().catch(() => undefined);
    if (res.status === 404) return null;
    if (!res.ok) throw new StorageError(classifyStorageStatus(res.status), `The file could not be checked: ${res.status}`, res.status);
    return { size: Number(res.headers.get('content-length') ?? 0), etag: res.headers.get('etag') };
  }

  async deleteOne(key: string, opts: DeleteOptions = {}): Promise<DeleteOutcome> {
    const conditional = !!opts.ifMatch && this.capabilities.conditionalDelete;
    const { res } = await this.send('DELETE', key, conditional && opts.ifMatch ? { headers: { 'if-match': opts.ifMatch } } : {});
    if (res.status === 404) {
      await res.arrayBuffer().catch(() => undefined);
      return 'absent';
    }
    if (!res.ok) await this.fail(res, 'The file could not be deleted');
    await res.arrayBuffer().catch(() => undefined);
    return 'deleted';
  }

  async delete(keys: readonly string[]): Promise<void> {
    const queue = [...new Set(keys)];
    const errors: unknown[] = [];
    const worker = async (): Promise<void> => {
      for (let k = queue.shift(); k !== undefined; k = queue.shift()) {
        try {
          await this.deleteOne(k);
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
      const { res } = await this.send('GET', null, { query });
      if (!res.ok) await this.fail(res, 'The stored files could not be listed');
      const xml = await res.text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const body = m[1] ?? '';
        const key = tag(body, 'Key');
        if (key === null || !key.startsWith(this.s.prefix)) continue;
        const modified = tag(body, 'LastModified');
        const etag = tag(body, 'ETag');
        out.push({ key: key.slice(this.s.prefix.length), size: Number(tag(body, 'Size') ?? 0), ...(modified ? { modified } : {}), ...(etag ? { etag } : {}) });
      }
      token = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : null;
    } while (token);
    return out;
  }

  /**
   * AP2_S3_CONFIG: the bucket exists (created when missing) and a probe object is written, read and
   * deleted with this same client. With S3_CONDITIONAL_WRITES=auto it also finds out whether the
   * store honours «If-None-Match: *» on PUT and «If-Match» on DELETE (a store that ignores them would
   * silently overwrite or delete: then the app relies on its unique reservations in PostgreSQL only).
   */
  async ensureReady(): Promise<SelfCheckReport> {
    const steps: string[] = [];
    let bucketCreated = false;
    const { res: head } = await this.send('HEAD', null);
    await head.arrayBuffer().catch(() => undefined);
    if (head.status === 404) {
      // The bucket is created; outside us-east-1 AWS needs to know where
      const body =
        this.s.region && this.s.region !== 'us-east-1' && this.s.region !== 'auto'
          ? Buffer.from(`<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${this.s.region}</LocationConstraint></CreateBucketConfiguration>`)
          : undefined;
      const { res } = await this.send('PUT', null, body ? { body, headers: { 'content-type': 'application/xml' } } : {});
      // Created meanwhile by another instance: fine
      if (!res.ok && res.status !== 409) await this.fail(res, `The bucket «${this.s.bucket}» could not be created`);
      await res.arrayBuffer().catch(() => undefined);
      bucketCreated = true;
      steps.push('bucket created');
    } else if (head.status === 401 || head.status === 403) {
      throw new StorageError('denied', `The file storage refused the keys (S3_ACCESS_KEY / S3_SECRET_KEY) for the bucket «${this.s.bucket}»`, head.status);
    } else if (!head.ok) throw new StorageError(classifyStorageStatus(head.status), `The file storage answered ${head.status} for the bucket «${this.s.bucket}»`, head.status);
    const probe = `.probe/${randomBytes(9).toString('hex')}`;
    const data = Buffer.from(`action-plan ${new Date().toISOString()}`);
    const mode = this.s.conditional ?? 'auto';
    try {
      const written = await this.sendPut(probe, data, false);
      steps.push('written');
      const back = await this.get(probe);
      if (!back || !back.equals(data)) throw new StorageError('failed', 'The file storage did not give back what was written');
      steps.push('read back');
      if (mode === 'auto') {
        this.capabilities = { conditionalWrite: await this.probeConditionalWrite(probe), conditionalDelete: false };
        steps.push(`conditional write ${this.capabilities.conditionalWrite ? 'supported' : 'not supported'}`);
        const etag = (await this.head(probe))?.etag ?? written;
        this.capabilities = { ...this.capabilities, conditionalDelete: await this.probeConditionalDelete(probe, etag) };
        steps.push(`conditional delete ${this.capabilities.conditionalDelete ? 'supported' : 'not supported'}`);
      } else this.capabilities = { conditionalWrite: mode === 'on', conditionalDelete: mode === 'on' };
    } finally {
      await this.deleteOne(probe).catch(() => undefined);
    }
    steps.push('deleted');
    return { bucketCreated, capabilities: this.capabilities, steps };
  }

  /** A PUT that may carry «If-None-Match: *» regardless of the capabilities (the probes) */
  private async sendPut(key: string, data: Buffer, ifAbsent: boolean): Promise<string | null> {
    const { res } = await this.send('PUT', key, { body: data, headers: { 'content-type': 'text/plain', ...(ifAbsent ? { 'if-none-match': '*' } : {}) }, retry: !ifAbsent });
    if (!res.ok) await this.fail(res, 'The probe could not be stored');
    await res.arrayBuffer().catch(() => undefined);
    return res.headers.get('etag');
  }

  /** The probe exists: a conditional PUT over it must be refused (412/409) */
  private async probeConditionalWrite(probe: string): Promise<boolean> {
    try {
      await this.sendPut(probe, Buffer.from('overwritten'), true);
      // Accepted: the store ignores the condition (and the probe was overwritten: it is deleted anyway)
      return false;
    } catch (e) {
      if (e instanceof StorageError && e.code === 'precondition') return true;
      // 400 or 501 (NotImplemented): the store does not know the condition
      if (e instanceof StorageError && (e.code === 'failed' || e.status === 501)) return false;
      throw e;
    }
  }

  /** A DELETE of the probe with an etag it does not have must be refused (412) */
  private async probeConditionalDelete(probe: string, etag: string | null): Promise<boolean> {
    try {
      const { res } = await this.send('DELETE', probe, { headers: { 'if-match': etag && etag !== NO_SUCH_ETAG ? NO_SUCH_ETAG : '"ffffffffffffffffffffffffffffffff"' }, retry: false });
      await res.arrayBuffer().catch(() => undefined);
      return res.status === 412;
    } catch (e) {
      if (e instanceof StorageError && e.code === 'precondition') return true;
      return false;
    }
  }

  async reachable(): Promise<boolean> {
    try {
      const { res } = await this.send('HEAD', null, { timeoutMs: STORAGE.healthTimeoutMs, retry: false });
      await res.arrayBuffer().catch(() => undefined);
      return res.ok;
    } catch {
      return false;
    }
  }
}
