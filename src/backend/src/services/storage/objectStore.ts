import type { StorageCapabilities } from '@plan/core';
import { createHash } from 'node:crypto';

/**
 * Where the files attached to steps and lines, their thumbnails and the avatars are kept: an
 * S3-compatible object store (the bundled versitygw container, AWS S3, MinIO, Cloudflare R2…). The
 * database never keeps the bytes: it keeps the catalog of objects (storage_objects), who uses each
 * one (storage_refs) and the queue of deletions (storage_deletions).
 *
 * Keys (AP2_S3_CLAVES_USUARIO, see keys.ts): «<S3_PREFIX>users/<uid of the account>/<folder>/<sha256>-<timestamp>.<ext>»,
 * so everything of an account can be listed by its prefix.
 */

export interface StoredObject {
  key: string;
  size: number;
  /** When it was written (ISO), when the store says it */
  modified?: string;
  etag?: string;
}

/**
 * Failures of the store, classified (AP2_S3_RECUPERAR): only `unavailable` and `timeout` are
 * transient (retried with backoff); `missing`, `denied`, `precondition` and `failed` are not.
 *  · missing: the object (or the bucket) does not exist (404)
 *  · denied: the keys may not do this (401/403)
 *  · precondition: a conditional write or delete was refused (412; 409 for a concurrent conditional write)
 *  · timeout: no answer in time
 *  · unavailable: 5xx, 429 (slow down) or the network
 *  · failed: anything else (4xx)
 */
export type StorageErrorCode = 'missing' | 'denied' | 'precondition' | 'timeout' | 'unavailable' | 'failed';

export class StorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'StorageError';
  }

  get transient(): boolean {
    return this.code === 'unavailable' || this.code === 'timeout';
  }
}

/** The class of an HTTP status of the store */
export function classifyStorageStatus(status: number): StorageErrorCode {
  if (status === 404) return 'missing';
  if (status === 401 || status === 403) return 'denied';
  if (status === 409 || status === 412) return 'precondition';
  if (status === 408) return 'timeout';
  if (status === 429 || status >= 500) return 'unavailable';
  return 'failed';
}

export interface PutOptions {
  /** «If-None-Match: *»: refused (StorageError precondition) when the key already exists, where the store supports it */
  ifAbsent?: boolean;
}

export interface DeleteOptions {
  /** «If-Match: <etag>»: refused (precondition) when the object changed, where the store supports it */
  ifMatch?: string | null;
}

/** What a delete did: removed it, or there was nothing (both leave the key free) */
export type DeleteOutcome = 'deleted' | 'absent';

/** What the startup self-check did and found (AP2_S3_CONFIG) */
export interface SelfCheckReport {
  bucketCreated: boolean;
  capabilities: StorageCapabilities;
  /** The steps that ran, in order (written, read back, conditional write, conditional delete, deleted) */
  steps: string[];
}

export interface ObjectStore {
  readonly kind: 's3' | 'memory';
  /** Fingerprint of the store (endpoint, bucket, prefix): the catalog keys objects by store and key */
  readonly identity: string;
  /** What the self-check found (until it runs: nothing conditional is assumed unless configured) */
  readonly capabilities: StorageCapabilities;
  /** Where it is (no credentials), for the administration */
  describe(): { endpoint: string | null; bucket: string | null; prefix: string; pathStyle: boolean | null };
  put(key: string, data: Buffer, contentType: string, opts?: PutOptions): Promise<{ etag: string | null }>;
  /** null when the object does not exist (`expectedBytes`: its size when known, for the transfer timeout) */
  get(key: string, expectedBytes?: number): Promise<Buffer | null>;
  /** null when the object does not exist */
  head(key: string): Promise<{ size: number; etag: string | null } | null>;
  /** One object; a missing one is not an error */
  deleteOne(key: string, opts?: DeleteOptions): Promise<DeleteOutcome>;
  /** Several objects (no conditions); missing ones are not an error */
  delete(keys: readonly string[]): Promise<void>;
  /** Every object whose key starts with the prefix (relative to S3_PREFIX) */
  list(prefix: string): Promise<StoredObject[]>;
  /**
   * The bucket exists (created when missing) and a probe object can be written, read and deleted with
   * the same client as the app; finds out whether conditional writes and deletes are supported.
   */
  ensureReady(): Promise<SelfCheckReport>;
  /** Quick check for the health endpoint */
  reachable(): Promise<boolean>;
}

/** Prefix of every object of an account */
export const userPrefix = (userUid: string): string => `users/${userUid}/`;

const md5 = (data: Buffer): string => `"${createHash('md5').update(data).digest('hex')}"`;

type FaultOp = 'put' | 'get' | 'head' | 'delete' | 'list';

/**
 * Objects in memory: the tests and development without S3 settings. It behaves like a store that
 * supports conditional writes and deletes, and failures can be injected per operation (fault
 * injection of the tests: 404, 403, timeouts, 503…).
 */
export class MemoryStore implements ObjectStore {
  readonly kind = 'memory' as const;
  readonly identity = 'memory';
  capabilities: StorageCapabilities = { conditionalWrite: true, conditionalDelete: true };
  readonly objects = new Map<string, { data: Buffer; type: string; at: string; etag: string }>();
  /** Failures to throw on the next calls of an operation (first in, first out) */
  private readonly faults = new Map<FaultOp, Array<StorageError | Error>>();
  /** Called before every operation (tests use it to interleave concurrent work) */
  beforeOp: ((op: FaultOp, key: string) => Promise<void> | void) | null = null;

  describe() {
    return { endpoint: null, bucket: null, prefix: '', pathStyle: null };
  }

  /** The next `times` calls of `op` throw `error` */
  injectFault(op: FaultOp, error: StorageError | Error, times = 1): void {
    const list = this.faults.get(op) ?? [];
    for (let i = 0; i < times; i++) list.push(error);
    this.faults.set(op, list);
  }

  clearFaults(): void {
    this.faults.clear();
  }

  private async enter(op: FaultOp, key: string): Promise<void> {
    if (this.beforeOp) await this.beforeOp(op, key);
    const next = this.faults.get(op)?.shift();
    if (next) throw next;
  }

  async put(key: string, data: Buffer, contentType: string, opts: PutOptions = {}): Promise<{ etag: string | null }> {
    await this.enter('put', key);
    if (opts.ifAbsent && this.capabilities.conditionalWrite && this.objects.has(key)) throw new StorageError('precondition', 'The key already exists', 412);
    const etag = md5(data);
    this.objects.set(key, { data: Buffer.from(data), type: contentType, at: new Date().toISOString(), etag });
    return { etag };
  }

  async get(key: string): Promise<Buffer | null> {
    await this.enter('get', key);
    const o = this.objects.get(key);
    return o ? Buffer.from(o.data) : null;
  }

  async head(key: string): Promise<{ size: number; etag: string | null } | null> {
    await this.enter('head', key);
    const o = this.objects.get(key);
    return o ? { size: o.data.length, etag: o.etag } : null;
  }

  async deleteOne(key: string, opts: DeleteOptions = {}): Promise<DeleteOutcome> {
    await this.enter('delete', key);
    const o = this.objects.get(key);
    if (!o) return 'absent';
    if (opts.ifMatch && this.capabilities.conditionalDelete && o.etag !== opts.ifMatch) throw new StorageError('precondition', 'The object changed', 412);
    this.objects.delete(key);
    return 'deleted';
  }

  async delete(keys: readonly string[]): Promise<void> {
    for (const k of keys) await this.deleteOne(k);
  }

  async list(prefix: string): Promise<StoredObject[]> {
    await this.enter('list', prefix);
    return [...this.objects.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.data.length, modified: o.at, etag: o.etag }));
  }

  async ensureReady(): Promise<SelfCheckReport> {
    return { bucketCreated: false, capabilities: this.capabilities, steps: [] };
  }

  async reachable(): Promise<boolean> {
    return true;
  }
}
