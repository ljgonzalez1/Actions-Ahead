import { ATTACHMENT_KINDS, IMAGE, type AttachmentKind, type AttachmentOwnerKind } from '@plan/config';
import type { AttachmentMeta, AttachmentUploadResponse, Head, StorageUsage } from '@plan/core';
import { newUid } from '@plan/core';
import { displayName, kindOfFile, mimeFits, storedName } from '@plan/core/sanitize/text';
import type { Transaction } from 'kysely';
import type { Log } from '../../bootstrap.ts';
import type { ServerConfig } from '../../config/env.ts';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';
import { nowIso, sha256, withAccount, type Q } from '../../db/util.ts';
import type { Deadline } from '../ack.ts';
import type { Actor, Audit } from '../audit.ts';
import { appendChange } from '../changes.ts';
import { AppError, notFound } from '../errors.ts';
import type { PublishedObject, StorageCatalog } from '../storage/catalog.ts';
import { StorageError, userPrefix, type ObjectStore } from '../storage/objectStore.ts';
import { pack, unpack } from './compress.ts';
import { PROCESSORS } from './kinds.ts';
import type { ThumbWorker } from './thumbs.ts';

/**
 * Files attached to steps and to lines.
 *
 *  1. The kind comes from the name and type (ATTACHMENT_KINDS): photos, PDF, Markdown, text.
 *  2. Its processor checks it and produces the stored file and a square thumbnail (WebP).
 *  3. The displayed name is the uploaded one, cleaned; the real (stored and downloaded) name only
 *     uses [A-Za-z0-9., _-].
 *  4. The file (in a zip archive, deflated when that saves room) and its thumbnail go to the object
 *     store (S3) under keys of their own hashes (AP2_S3_CLAVES_USUARIO): «users/{uid}/documents/…» and
 *     «users/{uid}/thumbnails/…», each reserved in the catalog before it is written. The row, the
 *     references of both objects (the thumbnail points to its original) and the change of the account
 *     are written in one transaction that checks, again, the limits of the step or line and the
 *     account's quota (several devices may upload at once). When it fails, the objects are removed.
 *  5. Reading checks the owner through the references of the catalog, and failures of the store are
 *     told apart (AP2_S3_RECUPERAR): missing (404), denied (502), timeout or unavailable (503, retry).
 */

/** The reference kind of attachments in the catalog of stored objects */
export const ATTACHMENT_ENTITY = 'attachment';

export interface Owner {
  kind: AttachmentOwnerKind;
  uid: string;
}

export interface OwnerLookup {
  /** Whether the step or the line exists in the account's plan */
  hasOwner(q: Q, userId: number, owner: Owner): Promise<boolean>;
}

type Row = Database['attachments'];

function metaOf(r: Row): AttachmentMeta {
  return {
    uid: r.uid,
    owner: r.owner_uid,
    ownerKind: r.owner_kind as AttachmentOwnerKind,
    kind: r.kind as AttachmentKind,
    mime: r.mime,
    name: r.display_name,
    storedName: r.stored_name,
    size: Number(r.size),
    width: r.width,
    height: r.height,
    pages: r.pages,
    position: r.position,
    createdAt: r.created_at,
    thumb: r.thumb_key && r.thumb_size ? { w: r.thumb_size, h: r.thumb_size } : null,
  };
}

/**
 * The object store failed (AP2_S3_RECUPERAR): a missing object, refused keys and passing failures are
 * told apart; the details go to the log (never the keys).
 */
export function storageFailed(e: unknown, log: Log, missing: () => AppError = () => notFound('file-missing', 'The file is not in the storage any more')): never {
  if (e instanceof AppError) throw e;
  log.error(`File storage: ${e instanceof Error ? e.message : String(e)}`);
  if (e instanceof StorageError) {
    if (e.code === 'missing') throw missing();
    if (e.code === 'denied') throw new AppError(502, 'storage-denied', 'The file storage refused the keys of the app');
    if (e.code === 'timeout') throw new AppError(503, 'storage-timeout', 'The file storage did not answer in time: try again in a moment', { retryAfterS: 5 });
  }
  throw new AppError(503, 'storage-unavailable', 'The file storage is not available right now: try again in a moment', { retryAfterS: 5 });
}

export class Attachments {
  constructor(
    private readonly cfg: ServerConfig,
    private readonly db: Db,
    private readonly log: Log,
    private readonly catalog: StorageCatalog,
    private readonly worker: ThumbWorker,
    private readonly audit: Audit,
    private readonly owners: OwnerLookup,
  ) {}

  get objectStore(): ObjectStore {
    return this.catalog.store;
  }

  async usage(q: Q, userId: number): Promise<StorageUsage> {
    const r = await q.selectFrom('attachments').select((eb) => eb.fn.sum<number>('size').as('used')).where('user_id', '=', userId).executeTakeFirst();
    return { used: Number(r?.used ?? 0), quota: this.cfg.quota.bytes, warn: this.cfg.quota.warnBytes };
  }

  async list(q: Q, userId: number): Promise<AttachmentMeta[]> {
    const rows = await q.selectFrom('attachments').selectAll().where('user_id', '=', userId).orderBy('owner_uid').orderBy('position').execute();
    return rows.map(metaOf);
  }

  private async userUid(q: Q, userId: number): Promise<string> {
    const r = await q.selectFrom('users').select('uid').where('id', '=', userId).executeTakeFirst();
    if (!r) throw notFound();
    return r.uid;
  }

  async upload(user: Actor & { id: number }, owner: Owner, rawName: string, mime: string, input: Buffer, deadline: Deadline, ip: string): Promise<AttachmentUploadResponse> {
    const kind = kindOfFile(rawName, mime);
    if (!kind || !mimeFits(kind, mime || '')) throw new AppError(415, 'attachment-type', 'This kind of file is not accepted', { params: { name: rawName.slice(0, 80) } });
    const spec = ATTACHMENT_KINDS[kind];
    const proc = PROCESSORS[kind];
    if (!input.length) throw new AppError(400, 'upload-empty', 'The file is empty');
    if (input.length > (kind === 'image' ? IMAGE.maxInputBytes : proc.maxInput)) throw new AppError(413, 'attachment-too-large', 'The file is too large', { params: { max: kind === 'image' ? spec.maxBytes : proc.maxInput } });
    // Quick checks before the (possibly slow) processing; they are repeated in the transaction
    await this.checkLimits(this.db.kysely, user.id, owner, kind, 0);
    const p = await proc.process(input, this.worker);
    const name = displayName(rawName, p.ext);
    const stored = storedName(name);
    const uid = newUid();
    const packed = await pack(stored, p.data);
    const owned = await this.userUid(this.db.kysely, user.id);
    const written: PublishedObject[] = [];
    try {
      const doc = await this.catalog.publish({ userId: user.id, userUid: owned, kind: 'document', data: packed.data, contentType: 'application/zip', ext: 'zip' });
      written.push(doc);
      if (p.thumb) written.push(await this.catalog.publish({ userId: user.id, userUid: owned, kind: 'thumbnail', data: p.thumb.data, contentType: 'image/webp', ext: 'webp', originalId: doc.id }));
    } catch (e) {
      await this.catalog.abandon(written);
      storageFailed(e, this.log);
    }
    const [docObject, thumbObject] = written as [PublishedObject, PublishedObject | undefined];
    const objectKey = docObject.key;
    const thumb = thumbObject?.key ?? null;
    try {
      const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
        await this.checkLimits(trx, user.id, owner, kind, p.data.length);
        const pos = await trx
          .selectFrom('attachments')
          .select((eb) => eb.fn.max<number>('position').as('m'))
          .where('user_id', '=', user.id)
          .where('owner_kind', '=', owner.kind)
          .where('owner_uid', '=', owner.uid)
          .executeTakeFirst();
        const row: Row = {
          uid,
          user_id: user.id,
          owner_kind: owner.kind,
          owner_uid: owner.uid,
          kind,
          mime: p.mime,
          ext: p.ext,
          display_name: name,
          stored_name: stored,
          size: p.data.length,
          stored_size: packed.data.length,
          compression: packed.compression,
          sha256: sha256(p.data),
          width: p.width,
          height: p.height,
          pages: p.pages,
          position: Number(pos?.m ?? -1) + 1,
          object_key: objectKey,
          thumb_key: thumb,
          thumb_size: p.thumb ? p.thumb.w : null,
          created_at: nowIso(),
        };
        await trx.insertInto('attachments').values(row).execute();
        // The upload is confirmed only with its references (the thumbnail points to its original in the catalog)
        await this.catalog.confirm(trx, docObject.id, { kind: ATTACHMENT_ENTITY, uid, role: 'file', userId: user.id });
        if (thumbObject) await this.catalog.confirm(trx, thumbObject.id, { kind: ATTACHMENT_ENTITY, uid, role: 'thumb', userId: user.id });
        const attachment = metaOf(row);
        const storage = await this.usage(trx, user.id);
        const head = await appendChange(trx, user.id, { kind: 'files', added: [attachment], removed: [], storage }, [owner.uid]);
        deadline.check();
        return { ...head, attachment, storage };
      });
      await this.audit.log(user, 'file-added', `${name} (${kind}, ${p.data.length} B, ${owner.kind})`, ip);
      return out;
    } catch (e) {
      await this.catalog.abandon(written);
      throw e;
    }
  }

  /** Files of the step or line and of the kind, and the quota of the account */
  private async checkLimits(q: Q, userId: number, owner: Owner, kind: AttachmentKind, size: number): Promise<void> {
    if (!(await this.owners.hasOwner(q, userId, owner)))
      throw owner.kind === 'step' ? notFound('step-not-found', 'The step does not exist (any more)') : notFound('line-not-found', 'The line does not exist (any more)');
    const spec = ATTACHMENT_KINDS[kind];
    const same = await q
      .selectFrom('attachments')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('user_id', '=', userId)
      .where('owner_kind', '=', owner.kind)
      .where('owner_uid', '=', owner.uid)
      .where('kind', '=', kind)
      .executeTakeFirst();
    if (Number(same?.n ?? 0) >= spec.maxPerOwner) throw new AppError(409, 'attachment-limit', 'There are already as many files of this kind as allowed here', { params: { max: spec.maxPerOwner, kind } });
    const usage = await this.usage(q, userId);
    if (usage.used + size > usage.quota || (size === 0 && usage.used >= usage.quota))
      throw new AppError(413, 'attachment-quota', 'There is no room left for files: delete some first', { params: { used: usage.used, quota: usage.quota } });
  }

  private async row(userId: number, uid: string): Promise<Row> {
    const r = await this.db.kysely.selectFrom('attachments').selectAll().where('uid', '=', uid).where('user_id', '=', userId).executeTakeFirst();
    if (!r) throw notFound();
    return r;
  }

  /** The stored object of a file or thumbnail, for its owner only (through the references of the catalog) */
  private async objectOf(userId: number, uid: string, role: 'file' | 'thumb'): Promise<{ key: string; size: number } | null> {
    const ref = await this.catalog.objectFor(this.db.kysely, { kind: ATTACHMENT_ENTITY, uid, role }, userId);
    return ref ? { key: ref.key, size: ref.size } : null;
  }

  async download(userId: number, uid: string): Promise<{ meta: AttachmentMeta; data: Buffer }> {
    const r = await this.row(userId, uid);
    const object = await this.objectOf(userId, uid, 'file');
    if (!object) {
      this.log.warn(`File ${uid.slice(0, 12)}… has no stored object in the catalog`);
      throw notFound('file-missing', 'The file is not in the storage any more');
    }
    let stored: Buffer | null;
    try {
      stored = await this.catalog.store.get(object.key, object.size);
    } catch (e) {
      storageFailed(e, this.log);
    }
    if (!stored) {
      this.log.warn(`The object of file ${uid.slice(0, 12)}… is missing from the file storage`);
      throw notFound('file-missing', 'The file is not in the storage any more');
    }
    const data = r.compression === 'zip' ? await unpack(stored) : stored;
    return { meta: metaOf(r), data };
  }

  async thumb(userId: number, uid: string): Promise<Buffer | null> {
    const r = await this.db.kysely.selectFrom('attachments').select('thumb_key').where('uid', '=', uid).where('user_id', '=', userId).executeTakeFirst();
    if (!r?.thumb_key) return null;
    const object = await this.objectOf(userId, uid, 'thumb');
    if (!object) return null;
    try {
      return await this.catalog.store.get(object.key, object.size);
    } catch (e) {
      storageFailed(e, this.log);
    }
  }

  async remove(user: Actor & { id: number }, uid: string, deadline: Deadline, ip: string): Promise<Head & { storage: StorageUsage }> {
    const r = await this.row(user.id, uid);
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const gone = await this.removeRows(trx, user.id, [uid]);
      if (!gone.uids.length) throw notFound();
      const storage = await this.usage(trx, user.id);
      const head = await appendChange(trx, user.id, { kind: 'files', added: [], removed: gone.uids, storage }, [r.owner_uid]);
      deadline.check();
      return { ...head, storage, objects: gone.objects };
    });
    await this.deleteObjects(out.objects);
    await this.audit.log(user, 'file-removed', r.display_name, ip);
    return { seq: out.seq, hash: out.hash, storage: out.storage };
  }

  /** Deletes the rows of some files (inside a transaction); the caller deletes the objects after it */
  async removeRows(trx: Transaction<Database>, userId: number, uids: readonly string[]): Promise<{ uids: string[]; objects: string[] }> {
    if (!uids.length) return { uids: [], objects: [] };
    const rows = await trx.selectFrom('attachments').select(['uid', 'object_key', 'thumb_key']).where('user_id', '=', userId).where('uid', 'in', [...uids]).execute();
    if (!rows.length) return { uids: [], objects: [] };
    const found = rows.map((r) => r.uid);
    await trx.deleteFrom('attachments').where('user_id', '=', userId).where('uid', 'in', found).execute();
    // Their objects lose these references; the ones nothing else uses are queued for deletion
    await this.catalog.release(trx, ATTACHMENT_ENTITY, found, 'attachment-removed');
    return { uids: found, objects: rows.flatMap((r) => (r.thumb_key ? [r.object_key, r.thumb_key] : [r.object_key])) };
  }

  /** Files of steps and lines that are not in `keep*`: their uids, and how many each step has */
  async orphansOf(q: Q, userId: number, keepSteps: ReadonlySet<string>, keepLines: ReadonlySet<string>): Promise<{ uids: string[]; perStep: Record<string, number>; perLine: Record<string, number> }> {
    const rows = await q.selectFrom('attachments').select(['uid', 'owner_kind', 'owner_uid']).where('user_id', '=', userId).execute();
    const perStep: Record<string, number> = {};
    const perLine: Record<string, number> = {};
    const uids: string[] = [];
    for (const r of rows) {
      const line = r.owner_kind === 'line';
      if (line ? keepLines.has(r.owner_uid) : keepSteps.has(r.owner_uid)) continue;
      uids.push(r.uid);
      const map = line ? perLine : perStep;
      map[r.owner_uid] = (map[r.owner_uid] ?? 0) + 1;
    }
    return { uids, perStep, perLine };
  }

  /**
   * After the transaction that dropped their rows: the deletions queued for these objects run now (each
   * re-checked: an object still referenced elsewhere, or needed by a backup, stays). A failure only
   * leaves the deletion pending: the maintenance retries it.
   */
  async deleteObjects(keys: readonly string[]): Promise<void> {
    if (!keys.length) return;
    try {
      const ids: number[] = [];
      const list = [...new Set(keys)];
      for (let i = 0; i < list.length; i += 1000) {
        const rows = await this.db.kysely.selectFrom('storage_deletions').select('id').where('store', '=', this.catalog.store.identity).where('status', '=', 'pending').where('object_key', 'in', list.slice(i, i + 1000)).execute();
        ids.push(...rows.map((r) => Number(r.id)));
      }
      await this.catalog.processDeletions({ ids });
    } catch (e) {
      this.log.warn(`Stored files not deleted yet (they stay queued): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** The rows of everything of an account (when it is deleted); its objects are queued, see deleteUserObjects */
  async deleteUser(trx: Transaction<Database>, userId: number): Promise<string> {
    const owned = await this.userUid(trx, userId);
    await trx.deleteFrom('attachments').where('user_id', '=', userId).execute();
    await this.catalog.releaseUser(trx, userId, 'account-deleted');
    return owned;
  }

  /**
   * Every object of an account after its rows are gone: the queued deletions run, and objects found
   * only in the store under its prefix are deleted through the same checked path.
   */
  async deleteUserObjects(userUid: string): Promise<void> {
    const prefix = userPrefix(userUid);
    try {
      const pending = await this.db.kysely.selectFrom('storage_deletions').select('id').where('store', '=', this.catalog.store.identity).where('status', '=', 'pending').where('object_key', 'like', `${prefix}%`).execute();
      await this.catalog.processDeletions({ ids: pending.map((r) => Number(r.id)) });
      const left = await this.catalog.store.list(prefix);
      const ids: number[] = [];
      for (const o of left) {
        if ((await this.catalog.idOfKey(this.db.kysely, o.key)) !== null) continue;
        const q = await this.catalog.queueStray(o.key, 'account');
        if (q.queued !== null) ids.push(q.queued);
      }
      await this.catalog.processDeletions({ ids });
    } catch (e) {
      this.log.warn(`The files of a deleted account were not all removed from the storage yet (they stay queued): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
