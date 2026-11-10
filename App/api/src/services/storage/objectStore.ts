/**
 * Where the files attached to steps and lines are kept: an S3-compatible object store (the bundled
 * SeaweedFS container, AWS S3, Cloudflare R2, Backblaze B2…). The database only keeps their rows
 * (names, sizes, the key of each object); the bytes never go through the database.
 *
 * Keys: «<S3_PREFIX>users/<uid of the account>/<uid of the file>» and «….thumb.webp» for its thumbnail,
 * so everything of an account can be listed and deleted by its prefix.
 */

export interface StoredObject {
  key: string;
  size: number;
  /** When it was written (ISO), when the store says it */
  modified?: string;
}

export interface ObjectStore {
  readonly kind: 's3' | 'memory';
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  /** Store an immutable object. False means another object already exists under the key. */
  create(key: string, data: Buffer, contentType: string): Promise<boolean>;
  /** null when the object does not exist */
  get(key: string): Promise<Buffer | null>;
  /** Deleting an object that does not exist is not an error */
  delete(keys: readonly string[]): Promise<void>;
  /** Every object whose key starts with the prefix (relative to S3_PREFIX) */
  list(prefix: string): Promise<StoredObject[]>;
  /** The bucket exists (it is created when missing) and an object can be written, read and deleted */
  ensureReady(): Promise<void>;
  /** Quick check for the health endpoint */
  reachable(): Promise<boolean>;
}

export const userPrefix = (userUid: string): string => `users/${userUid}/`;
export const fileKey = (userUid: string, fileUid: string, digest: string, stamp: number): string => `${userPrefix(userUid)}documents/${digest}-${stamp}-${fileUid}.zip`;
export const thumbKey = (userUid: string, fileUid: string, digest: string, stamp: number): string => `${userPrefix(userUid)}thumbnails/${digest}-${stamp}-${fileUid}.webp`;

/** Objects in memory: the tests, and nothing else */
export class MemoryStore implements ObjectStore {
  readonly kind = 'memory' as const;
  readonly objects = new Map<string, { data: Buffer; type: string; at: string }>();

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    this.objects.set(key, { data: Buffer.from(data), type: contentType, at: new Date().toISOString() });
  }

  async create(key: string, data: Buffer, contentType: string): Promise<boolean> {
    if (this.objects.has(key)) return false;
    await this.put(key, data, contentType);
    return true;
  }

  async get(key: string): Promise<Buffer | null> {
    const o = this.objects.get(key);
    return o ? Buffer.from(o.data) : null;
  }

  async delete(keys: readonly string[]): Promise<void> {
    for (const k of keys) this.objects.delete(k);
  }

  async list(prefix: string): Promise<StoredObject[]> {
    return [...this.objects.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.data.length, modified: o.at }));
  }

  async ensureReady(): Promise<void> {}

  async reachable(): Promise<boolean> {
    return true;
  }
}
