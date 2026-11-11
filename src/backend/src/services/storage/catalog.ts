import { STORAGE_CATALOG, STORAGE_KEYS } from '@plan/config';
import type { StorageDeletionEntry, StorageDeletionStatus, StorageObjectKind, StorageObjectState, StorageReconcileResult, StorageSummary } from '@plan/core';
import { sql, type Transaction } from 'kysely';
import type { Log } from '../../bootstrap.ts';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';
import { sha256, type Q } from '../../db/util.ts';
import { AppError } from '../errors.ts';
import { buildObjectKey, ownerUidOfKey, type KeyedKind } from './keys.ts';
import { StorageError, type ObjectStore } from './objectStore.ts';

/**
 * The catalog of stored objects and their references (AP2_S3_REFERENCIAS, AP2_S3_CLAVES_USUARIO,
 * AP2_S3_RECORTAR). PostgreSQL knows every object the app wrote (storage_objects, by store and key),
 * who uses it (storage_refs: an attachment, an avatar…) and the deletions still to do or done
 * (storage_deletions, the queue and its log). States of an object:
 *
 *   pending ──upload confirmed + reference──▶ available ──last reference removed──▶ deleting ──▶ (gone)
 *      │                                         ▲   │                                  │
 *      └─crash: reconcile─▶ review ◀─────────────┘   └─reconcile: no references──▶ review┘ (purge)
 *
 *  · A key is reserved (unique per store) before the object is written; the store is asked to refuse
 *    an existing key («If-None-Match: *») where it can. A collision takes the next millisecond.
 *  · An upload is confirmed only when the object exists AND its reference is registered, in the
 *    transaction that writes the entity (confirm()).
 *  · A deletion re-checks, in a transaction holding the row lock, that nothing references the object
 *    and that no restorable backup needs it (retention providers) before it touches the store; a new
 *    reference to an object being deleted is refused (storage-gone), so a purge and a new reference
 *    never cross. The store delete is conditional on the etag where the store supports it.
 */

/** Who uses an object */
export interface StorageEntity {
  /** attachment · avatar · (other areas may add their own kinds) */
  kind: string;
  uid: string;
  /** file · thumb · avatar */
  role: string;
  userId: number | null;
}

/**
 * Something outside the main database that still needs some objects, such as a restorable backup
 * (AP2_S3_RECORTAR: «objects still needed by a restorable backup»). The backup service registers one;
 * while it returns a key, that object is never deleted. It must answer quickly and may throw: a
 * provider that fails protects every key asked about (nothing is deleted on a guess).
 */
export interface RetentionProvider {
  readonly name: string;
  retainedKeys(store: string, keys: readonly string[]): Promise<ReadonlySet<string>>;
}

export interface PublishInput {
  /** The owner (null until the account exists: the picture of a request for an account) */
  userId: number | null;
  userUid: string;
  kind: KeyedKind;
  data: Buffer;
  contentType: string;
  ext: string;
  /** A thumbnail points to its original */
  originalId?: number | null;
}

export interface PublishedObject {
  id: number;
  key: string;
  sha256: string;
  size: number;
  etag: string | null;
}

export interface StoredRef {
  id: number;
  key: string;
  size: number;
  etag: string | null;
  state: StorageObjectState;
}

const LIVE_STATES: readonly StorageObjectState[] = ['pending', 'available', 'review', 'deleting'];

export const storageGone = () => new AppError(409, 'storage-gone', 'The object is being deleted: it cannot get a new reference');

/** The entry of the deletion log the administration shows */
interface DeletionFields {
  id: number;
  object_key: string;
  reason: string;
  status: string;
  detail: string | null;
  attempts: number;
  run_id: string | null;
  created_at: string;
  done_at: string | null;
}

export function deletionEntryOf(r: DeletionFields): StorageDeletionEntry {
  return {
    id: Number(r.id),
    key: r.object_key,
    reason: r.reason,
    status: r.status as StorageDeletionStatus,
    detail: r.detail,
    attempts: Number(r.attempts),
    runId: r.run_id,
    createdAt: r.created_at,
    doneAt: r.done_at,
  };
}

/** A failure of the store said without credentials (for the log and the panel) */
function describeFailure(e: unknown): string {
  if (e instanceof StorageError) return `${e.code}${e.status ? ` ${e.status}` : ''}: ${e.message}`.slice(0, 300);
  return (e instanceof Error ? e.message : String(e)).slice(0, 300);
}

export class StorageCatalog {
  private readonly providers: RetentionProvider[] = [];
  private reconciledAt: string | null = null;

  constructor(
    private readonly db: Db,
    readonly store: ObjectStore,
    private readonly log: Log,
    /** The clock (tests move it) */
    readonly now: () => number = Date.now,
  ) {}

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString();
  }

  /* ───────── retention providers ───────── */

  registerRetentionProvider(p: RetentionProvider): void {
    if (!this.providers.some((x) => x.name === p.name)) this.providers.push(p);
  }

  unregisterRetentionProvider(name: string): void {
    const i = this.providers.findIndex((p) => p.name === name);
    if (i >= 0) this.providers.splice(i, 1);
  }

  /** Keys some provider still needs (a provider that fails protects them all) */
  async retainedKeys(keys: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    if (!keys.length) return out;
    for (const p of this.providers) {
      try {
        for (const k of await p.retainedKeys(this.store.identity, keys)) out.add(k);
      } catch (e) {
        this.log.warn(`Storage: the retention provider «${p.name}» failed (${e instanceof Error ? e.message : String(e)}); nothing it may need is deleted`);
        for (const k of keys) out.add(k);
      }
    }
    return out;
  }

  /* ───────── publishing (AP2_S3_CLAVES_USUARIO) ───────── */

  /**
   * Reserves a key that nothing else uses (the next millisecond on a collision, `reserveAttempts`
   * times) and records the object as pending.
   */
  async reserve(input: Omit<PublishInput, 'data'> & { sha256: string; size: number }, startMs = this.now()): Promise<{ id: number; key: string; createdMs: number }> {
    for (let i = 0; i < STORAGE_KEYS.reserveAttempts; i++) {
      const createdMs = startMs + i;
      const key = buildObjectKey(input.userUid, input.kind, input.sha256, createdMs, input.ext);
      const now = this.iso();
      const row = await this.db.kysely
        .insertInto('storage_objects')
        .values({
          store: this.store.identity,
          object_key: key,
          user_id: input.userId,
          user_uid: input.userUid,
          kind: input.kind,
          sha256: input.sha256,
          size: input.size,
          content_type: input.contentType,
          etag: null,
          state: 'pending',
          original_id: input.originalId ?? null,
          created_at: now,
          updated_at: now,
        })
        .onConflict((oc) => oc.columns(['store', 'object_key']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (row) return { id: Number(row.id), key, createdMs };
    }
    throw new AppError(503, 'storage-busy', 'No free key could be reserved for the file', { retryAfterS: 2 });
  }

  /**
   * Reserves a key and writes the object (refusing an existing key where the store can). When the
   * store already has that key (an object the catalog does not know), another timestamp is reserved.
   * The object stays «pending» until confirm() runs in the transaction that references it.
   */
  async publish(input: PublishInput): Promise<PublishedObject> {
    const hash = sha256(input.data);
    let start = this.now();
    for (let attempt = 0; attempt < STORAGE_KEYS.publishAttempts; attempt++) {
      const r = await this.reserve({ ...input, sha256: hash, size: input.data.length }, start);
      try {
        const { etag } = await this.store.put(r.key, input.data, input.contentType, { ifAbsent: true });
        await this.db.kysely.updateTable('storage_objects').set({ etag, updated_at: this.iso() }).where('id', '=', r.id).execute();
        return { id: r.id, key: r.key, sha256: hash, size: input.data.length, etag };
      } catch (e) {
        await this.db.kysely
          .deleteFrom('storage_objects')
          .where('id', '=', r.id)
          .where('state', '=', 'pending')
          .execute()
          .catch(() => undefined);
        if (e instanceof StorageError && e.code === 'precondition') {
          this.log.warn(`Storage: the key ${r.key.slice(0, 90)}… already exists in the store; another one is reserved`);
          start = r.createdMs + 1;
          continue;
        }
        throw e;
      }
    }
    throw new AppError(503, 'storage-busy', 'No free key could be used for the file', { retryAfterS: 2 });
  }

  /** Confirms a published object: it gets its reference and becomes available (inside the caller's transaction) */
  async confirm(trx: Transaction<Database>, objectId: number, entity: StorageEntity): Promise<void> {
    await this.addRef(trx, objectId, entity);
  }

  /** A published object that will never be confirmed (its transaction failed): removed now, or by the reconciliation */
  async abandon(objects: ReadonlyArray<{ id: number; key: string }>): Promise<void> {
    for (const o of objects) {
      try {
        await this.store.deleteOne(o.key);
        await this.db.kysely.deleteFrom('storage_objects').where('id', '=', o.id).where('state', '=', 'pending').execute();
      } catch (e) {
        this.log.warn(`Storage: an unconfirmed upload was not removed (the reconciliation will): ${describeFailure(e)}`);
      }
    }
  }

  /* ───────── references (AP2_S3_REFERENCIAS) ───────── */

  /**
   * A new reference to an object (it becomes available). Refused when the object is being deleted:
   * the row lock makes it wait for a purge that is re-checking it, and then it sees the result.
   */
  async addRef(trx: Transaction<Database>, objectId: number, entity: StorageEntity): Promise<void> {
    const row = await trx.selectFrom('storage_objects').select(['id', 'state']).where('id', '=', objectId).forUpdate().executeTakeFirst();
    if (!row || row.state === 'deleting') throw storageGone();
    await trx
      .insertInto('storage_refs')
      .values({ object_id: objectId, entity_kind: entity.kind, entity_uid: entity.uid, role: entity.role, user_id: entity.userId, created_at: this.iso() })
      .onConflict((oc) => oc.columns(['object_id', 'entity_kind', 'entity_uid', 'role']).doNothing())
      .execute();
    if (row.state !== 'available') await trx.updateTable('storage_objects').set({ state: 'available', updated_at: this.iso() }).where('id', '=', objectId).execute();
  }

  /** The object a reference points to, for its owner only (the permission check of downloads) */
  async objectFor(q: Q, entity: Omit<StorageEntity, 'userId'>, userId: number): Promise<StoredRef | null> {
    const r = await q
      .selectFrom('storage_refs as r')
      .innerJoin('storage_objects as o', 'o.id', 'r.object_id')
      .select(['o.id', 'o.object_key', 'o.size', 'o.etag', 'o.state', 'o.user_id'])
      .where('r.entity_kind', '=', entity.kind)
      .where('r.entity_uid', '=', entity.uid)
      .where('r.role', '=', entity.role)
      .where('o.store', '=', this.store.identity)
      .executeTakeFirst();
    if (!r || Number(r.user_id) !== userId) return null;
    return { id: Number(r.id), key: r.object_key, size: Number(r.size), etag: r.etag, state: r.state as StorageObjectState };
  }

  /** The catalog id of a key of this store (null: unknown) */
  async idOfKey(q: Q, key: string): Promise<number | null> {
    const r = await q.selectFrom('storage_objects').select('id').where('store', '=', this.store.identity).where('object_key', '=', key).executeTakeFirst();
    return r ? Number(r.id) : null;
  }

  /**
   * Removes the references of some entities (inside the caller's transaction). Objects left without
   * references are queued for deletion with `reason` (processed after the commit by processDeletions);
   * the ids of the queued deletions are returned.
   */
  async release(trx: Transaction<Database>, entityKind: string, entityUids: readonly string[], reason: string): Promise<number[]> {
    if (!entityUids.length) return [];
    const refs = await trx
      .selectFrom('storage_refs')
      .select('object_id')
      .where('entity_kind', '=', entityKind)
      .where('entity_uid', 'in', [...entityUids])
      .execute();
    const objectIds = [...new Set(refs.map((r) => Number(r.object_id)))];
    if (!objectIds.length) return [];
    await trx
      .deleteFrom('storage_refs')
      .where('entity_kind', '=', entityKind)
      .where('entity_uid', 'in', [...entityUids])
      .execute();
    return this.queueUnreferenced(trx, objectIds, reason);
  }

  /** Removes one reference of one object; when nothing else uses the object, its deletion is queued */
  async releaseRef(trx: Transaction<Database>, objectId: number, entity: Omit<StorageEntity, 'userId'>, reason: string): Promise<number[]> {
    await trx.deleteFrom('storage_refs').where('object_id', '=', objectId).where('entity_kind', '=', entity.kind).where('entity_uid', '=', entity.uid).where('role', '=', entity.role).execute();
    return this.queueUnreferenced(trx, [objectId], reason);
  }

  /** Queues the deletion of the objects among `objectIds` that nothing references (an unused upload…) */
  async queueIfUnreferenced(trx: Transaction<Database>, objectIds: readonly number[], reason: string): Promise<number[]> {
    if (!objectIds.length) return [];
    return this.queueUnreferenced(trx, objectIds, reason);
  }

  /** Every object of an account (when it is deleted): references removed and deletions queued */
  async releaseUser(trx: Transaction<Database>, userId: number, reason: string): Promise<number[]> {
    const rows = await trx.selectFrom('storage_objects').select('id').where('user_id', '=', userId).where('store', '=', this.store.identity).execute();
    const ids = rows.map((r) => Number(r.id));
    if (!ids.length) return [];
    await trx.deleteFrom('storage_refs').where('object_id', 'in', ids).execute();
    return this.queueUnreferenced(trx, ids, reason);
  }

  /** Objects among `objectIds` without references: marked «deleting» and queued (one pending deletion each) */
  private async queueUnreferenced(trx: Transaction<Database>, objectIds: readonly number[], reason: string, runId: string | null = null): Promise<number[]> {
    const rows = await trx
      .selectFrom('storage_objects')
      .select(['id', 'object_key', 'state'])
      .where('id', 'in', [...objectIds])
      .orderBy('id')
      .forUpdate()
      .execute();
    const used = new Set(
      (
        await trx
          .selectFrom('storage_refs')
          .select('object_id')
          .where('object_id', 'in', [...objectIds])
          .execute()
      ).map((r) => Number(r.object_id)),
    );
    const queued: number[] = [];
    const now = this.iso();
    for (const r of rows) {
      if (used.has(Number(r.id))) continue;
      if (r.state !== 'deleting') await trx.updateTable('storage_objects').set({ state: 'deleting', updated_at: now }).where('id', '=', Number(r.id)).execute();
      const open = await trx.selectFrom('storage_deletions').select('id').where('object_id', '=', Number(r.id)).where('status', '=', 'pending').executeTakeFirst();
      if (open) {
        queued.push(Number(open.id));
        continue;
      }
      const d = await trx
        .insertInto('storage_deletions')
        .values({ object_id: Number(r.id), store: this.store.identity, object_key: r.object_key, reason, run_id: runId, status: 'pending', attempts: 0, detail: null, next_attempt_at: now, created_at: now, updated_at: now, done_at: null })
        .returning('id')
        .executeTakeFirstOrThrow();
      queued.push(Number(d.id));
    }
    return queued;
  }

  /**
   * Queues the deletion of one candidate of a purge, re-checking it under the row lock: it must still
   * be unreferenced (review) or an incomplete upload (pending), and no backup may need it.
   */
  async queueCandidate(objectId: number, runId: string, retained: ReadonlySet<string>): Promise<{ queued: number | null; detail: string | null }> {
    return this.db.kysely.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('storage_objects').select(['id', 'object_key', 'state']).where('id', '=', objectId).where('store', '=', this.store.identity).forUpdate().executeTakeFirst();
      if (!row) return { queued: null, detail: 'gone' };
      if (row.state !== 'review' && row.state !== 'pending' && row.state !== 'deleting') return { queued: null, detail: 'in use' };
      const refs = await trx.selectFrom('storage_refs').select('object_id').where('object_id', '=', objectId).executeTakeFirst();
      if (refs) {
        await trx.updateTable('storage_objects').set({ state: 'available', updated_at: this.iso() }).where('id', '=', objectId).execute();
        return { queued: null, detail: 'in use' };
      }
      if (retained.has(row.object_key)) return { queued: null, detail: 'retained by a backup' };
      const ids = await this.queueUnreferenced(trx, [objectId], 'purge', runId);
      return { queued: ids[0] ?? null, detail: null };
    });
  }

  /** A key found in the store only (no catalog row): recorded as «deleting» so no upload can take it meanwhile */
  async queueStray(key: string, runId: string): Promise<{ queued: number | null; detail: string | null }> {
    return this.db.kysely.transaction().execute(async (trx) => {
      const now = this.iso();
      const row = await trx
        .insertInto('storage_objects')
        .values({ store: this.store.identity, object_key: key, user_id: null, user_uid: ownerUidOfKey(key), kind: 'stray', sha256: '', size: 0, content_type: '', etag: null, state: 'deleting', original_id: null, created_at: now, updated_at: now })
        .onConflict((oc) => oc.columns(['store', 'object_key']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!row) return { queued: null, detail: 'now known' };
      const d = await trx
        .insertInto('storage_deletions')
        .values({ object_id: Number(row.id), store: this.store.identity, object_key: key, reason: 'purge', run_id: runId, status: 'pending', attempts: 0, detail: null, next_attempt_at: now, created_at: now, updated_at: now, done_at: null })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { queued: Number(d.id), detail: null };
    });
  }

  /* ───────── deletions ───────── */

  /**
   * Runs pending deletions (the given ones, or every due one): for each, a transaction re-checks the
   * object under its row lock (no references, no retention) before the store is touched; the result
   * is written to the log. A transient failure is retried later with backoff; after
   * deletionAttemptsMax tries (or a refusal of the store) it stays «failed», retryable by hand.
   */
  async processDeletions(opts: { ids?: readonly number[]; includeFailed?: boolean; limit?: number } = {}): Promise<StorageDeletionEntry[]> {
    let q = this.db.kysely.selectFrom('storage_deletions').select(['id']).where('store', '=', this.store.identity);
    if (opts.ids) {
      if (!opts.ids.length) return [];
      q = q.where('id', 'in', [...opts.ids]).where('status', 'in', opts.includeFailed ? ['pending', 'failed'] : ['pending']);
    } else q = opts.includeFailed ? q.where('status', 'in', ['pending', 'failed']) : q.where('status', '=', 'pending').where('next_attempt_at', '<=', this.iso());
    const due = await q
      .orderBy('id')
      .limit(opts.limit ?? STORAGE_CATALOG.purgeBatchMax)
      .execute();
    const out: StorageDeletionEntry[] = [];
    for (const d of due) {
      const entry = await this.runDeletion(Number(d.id));
      if (entry) out.push(entry);
    }
    return out;
  }

  private async finishDeletion(id: number, status: StorageDeletionStatus, detail: string | null, objectState: StorageObjectState | 'remove' | null): Promise<StorageDeletionEntry | null> {
    return this.db.kysely.transaction().execute(async (trx) => {
      const d = await trx.selectFrom('storage_deletions').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!d) return null;
      const now = this.iso();
      if (d.object_id !== null && objectState) {
        if (objectState === 'remove') await trx.deleteFrom('storage_objects').where('id', '=', Number(d.object_id)).where('state', '=', 'deleting').execute();
        else await trx.updateTable('storage_objects').set({ state: objectState, updated_at: now }).where('id', '=', Number(d.object_id)).execute();
      }
      await trx
        .updateTable('storage_deletions')
        .set({ status, detail, updated_at: now, done_at: status === 'pending' ? null : now })
        .where('id', '=', id)
        .execute();
      return deletionEntryOf({ ...d, id: Number(d.id), status, detail, done_at: status === 'pending' ? null : now });
    });
  }

  private async runDeletion(id: number): Promise<StorageDeletionEntry | null> {
    // 1. Re-check under the lock of the object (a new reference waits for this, and is refused after it)
    const check = await this.db.kysely.transaction().execute(async (trx) => {
      const d = await trx.selectFrom('storage_deletions').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!d || (d.status !== 'pending' && d.status !== 'failed')) return { go: false as const };
      const o = d.object_id === null ? null : await trx.selectFrom('storage_objects').select(['id', 'state', 'etag', 'object_key']).where('id', '=', Number(d.object_id)).forUpdate().executeTakeFirst();
      if (d.object_id !== null && !o) return { go: false as const, finish: { status: 'deleted' as const, detail: 'already gone' } };
      if (o) {
        const refs = await trx.selectFrom('storage_refs').select('object_id').where('object_id', '=', Number(o.id)).executeTakeFirst();
        if (refs) return { go: false as const, finish: { status: 'skipped' as const, detail: 'in use', state: 'available' as const } };
      }
      await trx
        .updateTable('storage_deletions')
        .set({ attempts: Number(d.attempts) + 1, updated_at: this.iso() })
        .where('id', '=', id)
        .execute();
      return { go: true as const, key: d.object_key, etag: o?.etag ?? null, attempts: Number(d.attempts) + 1 };
    });
    if (!check.go) {
      if (!('finish' in check) || !check.finish) return null;
      const f = check.finish;
      return this.finishDeletion(id, f.status, f.detail, 'state' in f && f.state ? f.state : f.status === 'deleted' ? 'remove' : null);
    }
    // 2. Retention: a restorable backup that still needs it protects it (it goes back to review)
    if ((await this.retainedKeys([check.key])).has(check.key)) return this.finishDeletion(id, 'skipped', 'retained by a backup', 'review');
    // 3. The store (conditional on the etag where supported)
    try {
      await this.store.deleteOne(check.key, { ifMatch: check.etag });
      return this.finishDeletion(id, 'deleted', null, 'remove');
    } catch (e) {
      if (e instanceof StorageError && e.code === 'precondition') return this.finishDeletion(id, 'skipped', 'changed in the store', 'review');
      const permanent = e instanceof StorageError && !e.transient;
      const detail = describeFailure(e);
      if (permanent || check.attempts >= STORAGE_CATALOG.deletionAttemptsMax) {
        this.log.warn(`Storage: deletion #${id} failed (${detail})`);
        return this.finishDeletion(id, 'failed', detail, null);
      }
      const wait = Math.min(STORAGE_CATALOG.deletionRetryEveryMs * 2 ** (check.attempts - 1), STORAGE_CATALOG.logKeepMs);
      await this.db.kysely
        .updateTable('storage_deletions')
        .set({ status: 'pending', detail, next_attempt_at: this.iso(wait), updated_at: this.iso() })
        .where('id', '=', id)
        .execute();
      const d = await this.db.kysely.selectFrom('storage_deletions').selectAll().where('id', '=', id).executeTakeFirst();
      return d ? deletionEntryOf({ ...d, id: Number(d.id) }) : null;
    }
  }

  async deletionLog(limit: number = STORAGE_CATALOG.logListMax): Promise<StorageDeletionEntry[]> {
    const rows = await this.db.kysely.selectFrom('storage_deletions').selectAll().where('store', '=', this.store.identity).orderBy('id', 'desc').limit(limit).execute();
    return rows.map((r) => deletionEntryOf({ ...r, id: Number(r.id) }));
  }

  /** Finished entries older than logKeepMs are removed from the log */
  async pruneLog(): Promise<number> {
    const r = await this.db.kysely.deleteFrom('storage_deletions').where('status', 'in', ['deleted', 'skipped']).where('updated_at', '<', this.iso(-STORAGE_CATALOG.logKeepMs)).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0n);
  }

  /* ───────── reconciliation (AP2_S3_REFERENCIAS) ───────── */

  /**
   * Finds what a crash or a lost answer left behind, without touching anything in use:
   *  · reservations older than pendingGraceMs: the object never arrived → the row is removed; it
   *    arrived but was never confirmed → a purge candidate (review);
   *  · available objects without references → review; review objects with references → available;
   *  · objects marked «deleting» without a queued deletion get one again.
   */
  async reconcile(): Promise<StorageReconcileResult> {
    const out: StorageReconcileResult = { incompleteRemoved: 0, incompleteKept: 0, orphansMarked: 0, repaired: 0 };
    const store = this.store.identity;
    const edge = this.iso(-STORAGE_CATALOG.pendingGraceMs);
    const stale = await this.db.kysely.selectFrom('storage_objects').select(['id', 'object_key']).where('store', '=', store).where('state', '=', 'pending').where('updated_at', '<', edge).limit(STORAGE_CATALOG.purgeBatchMax).execute();
    for (const p of stale) {
      let there: { size: number; etag: string | null } | null;
      try {
        there = await this.store.head(p.object_key);
      } catch (e) {
        this.log.warn(`Storage: reconciliation could not check an upload (${describeFailure(e)})`);
        continue;
      }
      await this.db.kysely.transaction().execute(async (trx) => {
        const row = await trx.selectFrom('storage_objects').select(['state']).where('id', '=', Number(p.id)).forUpdate().executeTakeFirst();
        if (!row || row.state !== 'pending') return;
        const refs = await trx.selectFrom('storage_refs').select('object_id').where('object_id', '=', Number(p.id)).executeTakeFirst();
        if (refs) {
          await trx.updateTable('storage_objects').set({ state: 'available', updated_at: this.iso() }).where('id', '=', Number(p.id)).execute();
          out.repaired++;
        } else if (!there) {
          await trx.deleteFrom('storage_objects').where('id', '=', Number(p.id)).execute();
          out.incompleteRemoved++;
        } else {
          await trx.updateTable('storage_objects').set({ state: 'review', etag: there.etag, updated_at: this.iso() }).where('id', '=', Number(p.id)).execute();
          out.incompleteKept++;
        }
      });
    }
    const orphans = await sql<{ id: number }>`
      update storage_objects set state = 'review', updated_at = ${this.iso()}
      where store = ${store} and state = 'available' and not exists (select 1 from storage_refs r where r.object_id = storage_objects.id)
      returning id`.execute(this.db.kysely);
    out.orphansMarked = orphans.rows.length;
    const back = await sql<{ id: number }>`
      update storage_objects set state = 'available', updated_at = ${this.iso()}
      where store = ${store} and state = 'review' and exists (select 1 from storage_refs r where r.object_id = storage_objects.id)
      returning id`.execute(this.db.kysely);
    out.repaired += back.rows.length;
    const lost = await sql<{ id: number; object_key: string }>`
      select o.id, o.object_key from storage_objects o
      where o.store = ${store} and o.state = 'deleting' and not exists (select 1 from storage_deletions d where d.object_id = o.id and d.status in ('pending', 'failed'))`.execute(this.db.kysely);
    for (const l of lost.rows) {
      await this.db.kysely.transaction().execute(async (trx) => {
        const refs = await trx.selectFrom('storage_refs').select('object_id').where('object_id', '=', Number(l.id)).executeTakeFirst();
        if (refs) {
          await trx.updateTable('storage_objects').set({ state: 'available', updated_at: this.iso() }).where('id', '=', Number(l.id)).execute();
          out.repaired++;
        } else await this.queueUnreferenced(trx, [Number(l.id)], 'reconcile');
      });
    }
    this.reconciledAt = this.iso();
    return out;
  }

  /* ───────── inventory ───────── */

  async summary(): Promise<StorageSummary> {
    const rows = await this.db.kysely
      .selectFrom('storage_objects')
      .select(['state', (eb) => eb.fn.countAll<number>().as('n'), (eb) => eb.fn.sum<number>('size').as('bytes')])
      .where('store', '=', this.store.identity)
      .groupBy('state')
      .execute();
    const states = Object.fromEntries(LIVE_STATES.map((s) => [s, { count: 0, bytes: 0 }])) as StorageSummary['states'];
    for (const r of rows) if ((LIVE_STATES as readonly string[]).includes(r.state)) states[r.state as StorageObjectState] = { count: Number(r.n), bytes: Number(r.bytes ?? 0) };
    const del = await this.db.kysely
      .selectFrom('storage_deletions')
      .select(['status', (eb) => eb.fn.countAll<number>().as('n')])
      .where('store', '=', this.store.identity)
      .where('status', 'in', ['pending', 'failed'])
      .groupBy('status')
      .execute();
    return {
      store: { kind: this.store.kind, ...this.store.describe() },
      capabilities: this.store.capabilities,
      states,
      deletions: { pending: Number(del.find((d) => d.status === 'pending')?.n ?? 0), failed: Number(del.find((d) => d.status === 'failed')?.n ?? 0) },
      reconciledAt: this.reconciledAt,
    };
  }

  /** Kind of an object kept by the catalog */
  static isKind(v: string): v is StorageObjectKind {
    return v === 'document' || v === 'thumbnail' || v === 'avatar' || v === 'stray';
  }
}
