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
import { avatarObject, unprotectedObjects, withStorageCleanup } from '../backup/references.ts';
import { appendChange } from '../changes.ts';
import { AppError, conflict, notFound } from '../errors.ts';
import { fileKey, thumbKey, userPrefix, type ObjectStore } from '../storage/objectStore.ts';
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
 *  4. The file (in a zip archive, deflated when that saves room) and its thumbnail go to the object store (S3);
 *     the row and the change of the account are written in one transaction that checks, again,
 *     the limits of the step or line and the account's quota (several devices may upload at once).
 *     When the transaction fails, the objects just written are deleted.
 */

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

/** The object store failed: the person is told to try again later, the details go to the log */
function storageFailed(e: unknown, log: Log): never {
  if (e instanceof AppError) throw e;
  log.error(`File storage: ${e instanceof Error ? e.message : String(e)}`);
  throw new AppError(503, 'storage-unavailable', 'The file storage is not available right now: try again in a moment', { retryAfterS: 5 });
}

export class Attachments {
  constructor(
    private readonly cfg: ServerConfig,
    private readonly db: Db,
    private readonly log: Log,
    private readonly store: ObjectStore,
    private readonly worker: ThumbWorker,
    private readonly audit: Audit,
    private readonly owners: OwnerLookup,
  ) {}

  get objectStore(): ObjectStore {
    return this.store;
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
    const packed = await pack(stored, p.data);
    const owned = await this.userUid(this.db.kysely, user.id);
    const digest = sha256(p.data);
    const { uid, objectKey, thumb } = await this.writeUpload(owned, packed.data, digest, p.thumb?.data ?? null);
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
          sha256: digest,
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
        const attachment = metaOf(row);
        const storage = await this.usage(trx, user.id);
        const head = await appendChange(trx, user.id, { kind: 'files', added: [attachment], removed: [], storage }, [owner.uid]);
        deadline.check();
        return { ...head, attachment, storage };
      });
      await this.audit.log(user, 'file-added', `${name} (${kind}, ${p.data.length} B, ${owner.kind})`, ip);
      return out;
    } catch (e) {
      await this.deleteObjects(thumb ? [objectKey, thumb] : [objectKey]);
      throw e;
    }
  }

  private async writeUpload(ownerUid: string, content: Buffer, digest: string, thumbnail: Buffer | null): Promise<{ uid: string; objectKey: string; thumb: string | null }> {
    const thumbDigest = thumbnail ? sha256(thumbnail) : null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const uid = newUid();
      const stamp = Date.now();
      const objectKey = fileKey(ownerUid, uid, digest, stamp);
      const thumb = thumbDigest ? thumbKey(ownerUid, uid, thumbDigest, stamp) : null;
      let created = false;
      try {
        created = await this.store.create(objectKey, content, 'application/zip');
        if (!created) continue;
        if (!thumb || !thumbnail || await this.store.create(thumb, thumbnail, 'image/webp')) return { uid, objectKey, thumb };
      } catch (error) {
        if (created) await this.deleteObjects([objectKey]);
        storageFailed(error, this.log);
      }
      await this.deleteObjects([objectKey]);
    }
    throw conflict('state-conflict', 'The file identifier could not be allocated. Try the upload again.');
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

  async download(userId: number, uid: string): Promise<{ meta: AttachmentMeta; data: Buffer }> {
    const r = await this.row(userId, uid);
    let stored: Buffer | null;
    try {
      stored = await this.store.get(r.object_key);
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
    try {
      return await this.store.get(r.thumb_key);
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

  /** Objects deleted after the transaction that dropped their rows (a failure only leaves an orphan that trimming finds) */
  async deleteObjects(keys: readonly string[]): Promise<void> {
    if (!keys.length) return;
    await withStorageCleanup(this.db, async (trx) => {
      const unused = await unprotectedObjects(trx, keys);
      if (unused.length) await this.store.delete(unused);
    }).catch(() => this.log.warn('Stored files could not be checked or deleted. Database trimming can retry.'));
  }

  /** The rows of everything of an account (when it is deleted); the objects go with deleteUserObjects */
  async deleteUser(trx: Transaction<Database>, userId: number): Promise<string> {
    const owned = await this.userUid(trx, userId);
    await trx.deleteFrom('attachments').where('user_id', '=', userId).execute();
    return owned;
  }

  /** Every object of an account (its whole prefix), after its rows are gone */
  async deleteUserObjects(userUid: string): Promise<void> {
    try {
      const all = await this.store.list(userPrefix(userUid));
      await this.deleteObjects(all.map((o) => o.key).filter((key) => !avatarObject(key)));
    } catch (e) {
      this.log.warn(`The files of a deleted account were not all removed from the storage (the database trimming will find them): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
