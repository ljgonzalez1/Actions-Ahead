import { OFFLINE_SYNC } from '@plan/config';
import type { NoteInfo, PlanResponse, PublicConfig, SessionUser } from '@plan/core';
import type { DevicePrefs, OfflineCommand } from '@plan/core/offline';

/**
 * The device's own storage for working offline (section 3), in IndexedDB: transactional, survives
 * closing and reopening the app, and isolated by origin (the browser) and by installation (an
 * installed iOS app and Safari have separate storage). Inside it, everything is keyed by account
 * and plan, so another account signing in on the same profile never reads the first one's copy.
 *
 *  · meta       the installation id, the device uuid of each account, the last account (pointer)
 *  · snapshots  the last confirmed copy of a plan (one per account + plan), replaced atomically
 *  · queue      the commands made offline, FIFO per account + plan (index by scope and order)
 *  · anchors    the last confirmed point of access (the six-hour rule) and the frozen episode start
 *  · prefs      the view preferences of this device per account + plan (versioned on their own)
 *  · leases     the single sender per scope when the browser has no Web Locks
 *
 * Every write goes in one transaction: it is committed whole or not at all (a failed write keeps the
 * previous copy). Quota errors are told apart so the interface can explain them and keep the draft.
 */

export type VaultErrorKind = 'quota' | 'unavailable' | 'blocked' | 'corrupt' | 'full';

export class VaultError extends Error {
  override name = 'VaultError';
  constructor(
    public readonly kind: VaultErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface Installation {
  id: string;
  createdAt: string;
  /** False when nothing could be stored (private mode): the identity lasts as long as the page */
  persistent: boolean;
}

/** The last account that used this installation, and whether it signed out explicitly */
export interface AccountPointer {
  accountUid: string;
  username: string;
  planUid: string | null;
  at: string;
  signedOut: boolean;
}

export interface SnapshotRecord {
  /** scopeKey(account, plan) */
  key: string;
  format: number;
  installationId: string;
  accountUid: string;
  planUid: string;
  /** When it was written (this device's clock: shown, never decides anything) */
  savedAt: string;
  /** When the server confirmed this copy (its clock: the age shown offline) */
  confirmedAt: string;
  epoch: string | null;
  /** Build of the interface that wrote it */
  build: string;
  session: SessionUser;
  config: PublicConfig | null;
  /** Everything the account reads of the plan (document, progress, lines, tabs, files, head) */
  plan: PlanResponse;
  notes: NoteInfo[] | null;
}

/** Why a queued command stopped (the person decides) */
export interface ConflictInfo {
  code: string;
  /** Values before the change, the change, and the server's current ones (by field) */
  base: Record<string, unknown>;
  local: Record<string, unknown>;
  server: Record<string, unknown>;
  at: string;
}

export type ReviewReason = 'stale' | 'missing-anchor' | 'invalid-anchor' | 'scope' | 'epoch' | 'clock' | 'account' | 'plan' | 'device' | 'version' | 'permission';

export type QueueStatus = 'pending' | 'sending' | 'conflict' | 'review';

export interface QueueEntry {
  opId: string;
  scope: string;
  accountUid: string;
  planUid: string;
  deviceUuid: string;
  /** FIFO order within the scope */
  order: number;
  commandVersion: number;
  command: OfflineCommand;
  /** Uids of the steps it changes */
  targets: string[];
  /** Revision of the plan and head of the change log it was made on */
  baseRev: number;
  baseHead: { seq: number; hash: string } | null;
  baseEpoch: string | null;
  createdAt: string;
  status: QueueStatus;
  attempts: number;
  /** Sent at least once without a known outcome: its receipt is asked first */
  uncertain: boolean;
  /** Identifiers given up on the server for this command (never applied: a new one was taken) */
  previousOpIds: string[];
  conflict: ConflictInfo | null;
  review: ReviewReason | null;
  /** A correction of a conflict replaces this earlier command (traceability) */
  replaces: string | null;
  /** Approved by the person on the current revision (after a conflict or a review): no six-hour check */
  approved?: boolean;
  /** The fields before the change, for the comparison of a conflict or a review */
  before: Record<string, unknown>;
}

export interface AnchorRecord {
  scope: string;
  accountUid: string;
  planUid: string;
  deviceUuid: string;
  token: string;
  serverTime: string;
  rev: number;
  epoch: string;
  savedAt: string;
  /** Start of the current offline episode, frozen until the queue is resolved */
  episode: { token: string; serverTime: string } | null;
}

export interface DevicePrefsLocal {
  /** `${account}|${plan}|${device}` */
  key: string;
  version: number;
  data: DevicePrefs;
  /** Changed here and not confirmed by the server yet */
  dirty: boolean;
  updatedAt: string;
}

/** Atomic end of a replayed command: its removal with the new confirmed copy and anchor */
export interface ReplayCommit {
  remove?: string[];
  put?: QueueEntry[];
  snapshot?: SnapshotRecord;
  anchor?: AnchorRecord;
}

export interface OfflineVault {
  readonly kind: 'indexeddb' | 'memory';
  getMeta<T>(key: string): Promise<T | null>;
  setMeta(key: string, value: unknown): Promise<void>;
  readSnapshot(key: string): Promise<SnapshotRecord | null>;
  writeSnapshot(rec: SnapshotRecord): Promise<void>;
  deleteSnapshots(accountUid: string | null): Promise<void>;
  listQueue(scope: string): Promise<QueueEntry[]>;
  countQueue(accountUid: string): Promise<number>;
  addCommand(entry: QueueEntry): Promise<void>;
  putCommand(entry: QueueEntry): Promise<void>;
  commit(c: ReplayCommit): Promise<void>;
  readAnchor(scope: string): Promise<AnchorRecord | null>;
  writeAnchor(rec: AnchorRecord): Promise<void>;
  readPrefs(key: string): Promise<DevicePrefsLocal | null>;
  writePrefs(rec: DevicePrefsLocal): Promise<void>;
  /** Leases of the single sender (fallback of Web Locks): true when acquired or renewed by `owner` */
  lease(name: string, owner: string, ttlMs: number, nowMs: number): Promise<boolean>;
  release(name: string, owner: string): Promise<void>;
  /** Everything of an account (keepQueue: except its queue and anchors — signing out keeps pending drafts private and recoverable) */
  wipeAccount(accountUid: string, keepQueue: boolean): Promise<void>;
}

export const scopeKey = (accountUid: string, planUid: string): string => `${accountUid}|${planUid}`;
export const prefsKey = (accountUid: string, planUid: string, deviceUuid: string): string => `${accountUid}|${planUid}|${deviceUuid}`;

/* ───────────── IndexedDB ───────────── */

const STORES = { meta: 'meta', snapshots: 'snapshots', queue: 'queue', anchors: 'anchors', prefs: 'prefs', leases: 'leases' } as const;
type StoreName = (typeof STORES)[keyof typeof STORES];
const BY_SCOPE = 'byScope';
const BY_ACCOUNT = 'byAccount';

function classify(e: unknown): VaultError {
  if (e instanceof VaultError) return e;
  const name = e instanceof DOMException || (typeof e === 'object' && e !== null && 'name' in e) ? String((e as { name: unknown }).name) : '';
  const message = e instanceof Error ? e.message : String(e);
  if (name === 'QuotaExceededError' || /quota/i.test(message)) return new VaultError('quota', message || 'The storage of the device is full');
  if (name === 'InvalidStateError' || name === 'UnknownError') return new VaultError('unavailable', message || 'The storage of the device is not available');
  if (name === 'DataError' || name === 'DataCloneError') return new VaultError('corrupt', message || 'A record could not be read');
  return new VaultError('unavailable', message || 'The storage of the device failed');
}

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(classify(tx.error));
    tx.onabort = () => reject(classify(tx.error ?? new DOMException('The write was aborted', 'AbortError')));
  });

const result = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(classify(req.error));
  });

/** Opens (and creates or upgrades, without losing data) the database */
export function openOfflineDb(factory: IDBFactory, name: string = OFFLINE_SYNC.dbName): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(name, OFFLINE_SYNC.dbVersion);
    } catch (e) {
      reject(classify(e));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      // Version 1: every store. A later version adds what it needs here, never dropping data
      if (!db.objectStoreNames.contains(STORES.meta)) db.createObjectStore(STORES.meta, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(STORES.snapshots)) db.createObjectStore(STORES.snapshots, { keyPath: 'key' }).createIndex(BY_ACCOUNT, 'accountUid');
      if (!db.objectStoreNames.contains(STORES.queue)) {
        const q = db.createObjectStore(STORES.queue, { keyPath: 'opId' });
        q.createIndex(BY_SCOPE, ['scope', 'order']);
        q.createIndex(BY_ACCOUNT, 'accountUid');
      }
      if (!db.objectStoreNames.contains(STORES.anchors)) db.createObjectStore(STORES.anchors, { keyPath: 'scope' }).createIndex(BY_ACCOUNT, 'accountUid');
      if (!db.objectStoreNames.contains(STORES.prefs)) db.createObjectStore(STORES.prefs, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(STORES.leases)) db.createObjectStore(STORES.leases, { keyPath: 'name' });
    };
    req.onblocked = () => reject(new VaultError('blocked', 'Another tab holds an older version of the storage: close it and try again'));
    req.onsuccess = () => {
      const db = req.result;
      // A newer tab upgrading: this one lets go (it reopens on its next start)
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(classify(req.error));
  });
}

export class IdbVault implements OfflineVault {
  readonly kind = 'indexeddb' as const;

  constructor(private readonly db: IDBDatabase) {}

  private async run<T>(stores: StoreName[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => Promise<T> | T): Promise<T> {
    let tx: IDBTransaction;
    try {
      tx = this.db.transaction(stores, mode);
    } catch (e) {
      throw classify(e);
    }
    const finished = done(tx);
    let out: T;
    try {
      out = await fn(tx);
    } catch (e) {
      try {
        tx.abort();
      } catch {
        /* already finished */
      }
      await finished.catch(() => undefined);
      throw classify(e);
    }
    await finished;
    return out;
  }

  async getMeta<T>(key: string): Promise<T | null> {
    return this.run([STORES.meta], 'readonly', async (tx) => {
      const r = (await result(tx.objectStore(STORES.meta).get(key))) as { value: T } | undefined;
      return r ? r.value : null;
    });
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.run([STORES.meta], 'readwrite', (tx) => result(tx.objectStore(STORES.meta).put({ key, value })));
  }

  async readSnapshot(key: string): Promise<SnapshotRecord | null> {
    return this.run([STORES.snapshots], 'readonly', async (tx) => ((await result(tx.objectStore(STORES.snapshots).get(key))) as SnapshotRecord | undefined) ?? null);
  }

  async writeSnapshot(rec: SnapshotRecord): Promise<void> {
    await this.run([STORES.snapshots], 'readwrite', (tx) => result(tx.objectStore(STORES.snapshots).put(rec)));
  }

  async deleteSnapshots(accountUid: string | null): Promise<void> {
    await this.run([STORES.snapshots], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORES.snapshots);
      if (accountUid === null) {
        await result(store.clear());
        return;
      }
      const keys = await result(store.index(BY_ACCOUNT).getAllKeys(IDBKeyRange.only(accountUid)));
      for (const k of keys) await result(store.delete(k));
    });
  }

  async listQueue(scope: string): Promise<QueueEntry[]> {
    return this.run([STORES.queue], 'readonly', async (tx) => {
      const range = IDBKeyRange.bound([scope, -Infinity], [scope, Infinity]);
      return (await result(tx.objectStore(STORES.queue).index(BY_SCOPE).getAll(range))) as QueueEntry[];
    });
  }

  async countQueue(accountUid: string): Promise<number> {
    return this.run([STORES.queue], 'readonly', (tx) => result(tx.objectStore(STORES.queue).index(BY_ACCOUNT).count(IDBKeyRange.only(accountUid))));
  }

  async addCommand(entry: QueueEntry): Promise<void> {
    await this.run([STORES.queue], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORES.queue);
      const range = IDBKeyRange.bound([entry.scope, -Infinity], [entry.scope, Infinity]);
      const n = await result(store.index(BY_SCOPE).count(range));
      if (n >= OFFLINE_SYNC.queueMax) throw new VaultError('full', 'Too many changes are waiting on this device');
      // add (not put): an identifier is never written twice
      await result(store.add(entry));
    });
  }

  async putCommand(entry: QueueEntry): Promise<void> {
    await this.run([STORES.queue], 'readwrite', (tx) => result(tx.objectStore(STORES.queue).put(entry)));
  }

  async commit(c: ReplayCommit): Promise<void> {
    const stores: StoreName[] = [STORES.queue];
    if (c.snapshot) stores.push(STORES.snapshots);
    if (c.anchor) stores.push(STORES.anchors);
    await this.run(stores, 'readwrite', async (tx) => {
      const q = tx.objectStore(STORES.queue);
      for (const id of c.remove ?? []) await result(q.delete(id));
      for (const e of c.put ?? []) await result(q.put(e));
      if (c.snapshot) await result(tx.objectStore(STORES.snapshots).put(c.snapshot));
      if (c.anchor) await result(tx.objectStore(STORES.anchors).put(c.anchor));
    });
  }

  async readAnchor(scope: string): Promise<AnchorRecord | null> {
    return this.run([STORES.anchors], 'readonly', async (tx) => ((await result(tx.objectStore(STORES.anchors).get(scope))) as AnchorRecord | undefined) ?? null);
  }

  async writeAnchor(rec: AnchorRecord): Promise<void> {
    await this.run([STORES.anchors], 'readwrite', (tx) => result(tx.objectStore(STORES.anchors).put(rec)));
  }

  async readPrefs(key: string): Promise<DevicePrefsLocal | null> {
    return this.run([STORES.prefs], 'readonly', async (tx) => ((await result(tx.objectStore(STORES.prefs).get(key))) as DevicePrefsLocal | undefined) ?? null);
  }

  async writePrefs(rec: DevicePrefsLocal): Promise<void> {
    await this.run([STORES.prefs], 'readwrite', (tx) => result(tx.objectStore(STORES.prefs).put(rec)));
  }

  async lease(name: string, owner: string, ttlMs: number, nowMs: number): Promise<boolean> {
    return this.run([STORES.leases], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORES.leases);
      const cur = (await result(store.get(name))) as { name: string; owner: string; until: number } | undefined;
      if (cur && cur.owner !== owner && cur.until > nowMs) return false;
      await result(store.put({ name, owner, until: nowMs + ttlMs }));
      return true;
    });
  }

  async release(name: string, owner: string): Promise<void> {
    await this.run([STORES.leases], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORES.leases);
      const cur = (await result(store.get(name))) as { owner: string } | undefined;
      if (cur?.owner === owner) await result(store.delete(name));
    });
  }

  async wipeAccount(accountUid: string, keepQueue: boolean): Promise<void> {
    const stores: StoreName[] = [STORES.snapshots, STORES.prefs];
    // The queue keeps its anchors (they decide whether it may be sent when the account comes back)
    if (!keepQueue) stores.push(STORES.queue, STORES.anchors);
    await this.run(stores, 'readwrite', async (tx) => {
      for (const name of keepQueue ? ([STORES.snapshots] as const) : ([STORES.snapshots, STORES.anchors] as const)) {
        const s = tx.objectStore(name);
        for (const k of await result(s.index(BY_ACCOUNT).getAllKeys(IDBKeyRange.only(accountUid)))) await result(s.delete(k));
      }
      const prefs = tx.objectStore(STORES.prefs);
      for (const k of await result(prefs.getAllKeys())) if (String(k).startsWith(`${accountUid}|`)) await result(prefs.delete(k));
      if (!keepQueue) {
        const q = tx.objectStore(STORES.queue);
        for (const k of await result(q.index(BY_ACCOUNT).getAllKeys(IDBKeyRange.only(accountUid)))) await result(q.delete(k));
      }
    });
  }
}

/* ───────────── Memory (no IndexedDB: private modes, some embedded browsers, tests) ───────────── */

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryVault implements OfflineVault {
  readonly kind = 'memory' as const;
  private meta = new Map<string, unknown>();
  private snapshots = new Map<string, SnapshotRecord>();
  private queue = new Map<string, QueueEntry>();
  private anchors = new Map<string, AnchorRecord>();
  private prefs = new Map<string, DevicePrefsLocal>();
  private leases = new Map<string, { owner: string; until: number }>();
  /** Tests: the next writes fail as if the device were full */
  failWrites: VaultErrorKind | null = null;

  private guard(): void {
    if (this.failWrites) throw new VaultError(this.failWrites, 'The storage of the device is full');
  }

  async getMeta<T>(key: string): Promise<T | null> {
    return this.meta.has(key) ? clone(this.meta.get(key) as T) : null;
  }
  async setMeta(key: string, value: unknown): Promise<void> {
    this.guard();
    this.meta.set(key, clone(value));
  }
  async readSnapshot(key: string): Promise<SnapshotRecord | null> {
    const r = this.snapshots.get(key);
    return r ? clone(r) : null;
  }
  async writeSnapshot(rec: SnapshotRecord): Promise<void> {
    this.guard();
    this.snapshots.set(rec.key, clone(rec));
  }
  async deleteSnapshots(accountUid: string | null): Promise<void> {
    for (const [k, v] of this.snapshots) if (accountUid === null || v.accountUid === accountUid) this.snapshots.delete(k);
  }
  async listQueue(scope: string): Promise<QueueEntry[]> {
    return [...this.queue.values()]
      .filter((e) => e.scope === scope)
      .sort((a, b) => a.order - b.order)
      .map(clone);
  }
  async countQueue(accountUid: string): Promise<number> {
    return [...this.queue.values()].filter((e) => e.accountUid === accountUid).length;
  }
  async addCommand(entry: QueueEntry): Promise<void> {
    this.guard();
    if (this.queue.has(entry.opId)) throw new VaultError('corrupt', 'This identifier is queued already');
    if ([...this.queue.values()].filter((e) => e.scope === entry.scope).length >= OFFLINE_SYNC.queueMax) throw new VaultError('full', 'Too many changes are waiting on this device');
    this.queue.set(entry.opId, clone(entry));
  }
  async putCommand(entry: QueueEntry): Promise<void> {
    this.guard();
    this.queue.set(entry.opId, clone(entry));
  }
  async commit(c: ReplayCommit): Promise<void> {
    this.guard();
    for (const id of c.remove ?? []) this.queue.delete(id);
    for (const e of c.put ?? []) this.queue.set(e.opId, clone(e));
    if (c.snapshot) this.snapshots.set(c.snapshot.key, clone(c.snapshot));
    if (c.anchor) this.anchors.set(c.anchor.scope, clone(c.anchor));
  }
  async readAnchor(scope: string): Promise<AnchorRecord | null> {
    const r = this.anchors.get(scope);
    return r ? clone(r) : null;
  }
  async writeAnchor(rec: AnchorRecord): Promise<void> {
    this.guard();
    this.anchors.set(rec.scope, clone(rec));
  }
  async readPrefs(key: string): Promise<DevicePrefsLocal | null> {
    const r = this.prefs.get(key);
    return r ? clone(r) : null;
  }
  async writePrefs(rec: DevicePrefsLocal): Promise<void> {
    this.guard();
    this.prefs.set(rec.key, clone(rec));
  }
  async lease(name: string, owner: string, ttlMs: number, nowMs: number): Promise<boolean> {
    const cur = this.leases.get(name);
    if (cur && cur.owner !== owner && cur.until > nowMs) return false;
    this.leases.set(name, { owner, until: nowMs + ttlMs });
    return true;
  }
  async release(name: string, owner: string): Promise<void> {
    if (this.leases.get(name)?.owner === owner) this.leases.delete(name);
  }
  async wipeAccount(accountUid: string, keepQueue: boolean): Promise<void> {
    for (const [k, v] of this.snapshots) if (v.accountUid === accountUid) this.snapshots.delete(k);
    for (const k of this.prefs.keys()) if (k.startsWith(`${accountUid}|`)) this.prefs.delete(k);
    if (keepQueue) return;
    for (const [k, v] of this.anchors) if (v.accountUid === accountUid) this.anchors.delete(k);
    for (const [k, v] of this.queue) if (v.accountUid === accountUid) this.queue.delete(k);
  }
}

/* ───────────── The vault of this page ───────────── */

let current: Promise<OfflineVault> | null = null;

/**
 * The vault of this page: IndexedDB when it opens, otherwise memory (nothing survives a reload; the
 * interface says so). Opened once; tests replace it with `installVault`.
 */
export function vault(): Promise<OfflineVault> {
  current ??= (async (): Promise<OfflineVault> => {
    try {
      const factory = typeof indexedDB !== 'undefined' ? indexedDB : null;
      if (!factory) return new MemoryVault();
      return new IdbVault(await openOfflineDb(factory));
    } catch (e) {
      console.warn('[plan] The offline storage is not available: working in memory', e);
      return new MemoryVault();
    }
  })();
  return current;
}

/** Tests (and «Reload everything»): another vault for this page */
export function installVault(v: OfflineVault | null): void {
  current = v ? Promise.resolve(v) : null;
}
