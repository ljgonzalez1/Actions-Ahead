import { AVATAR } from '@plan/config';
import { newUid, resolveAvatarCrop, type AvatarCrop, type AvatarInfo } from '@plan/core';
import { randomBytes } from 'node:crypto';
import type { Transaction } from 'kysely';
import sharp from 'sharp';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { sha256, type Q } from '../db/util.ts';
import { storageFailed } from './attachments/service.ts';
import type { Actor, Audit } from './audit.ts';
import { AppError } from './errors.ts';
import type { PublishedObject, StorageCatalog } from './storage/catalog.ts';
import { StorageError } from './storage/objectStore.ts';

/**
 * Profile pictures (AP2_AVATAR_SUBIR, AP2_AVATAR_ALTA, AP2_AVATAR_AJUSTES, AP2_AVATAR_REEMPLAZAR).
 *
 *  · The server decodes the upload with a limit of pixels and recognises the format by its content
 *    (a text named «.png» is refused), applies the orientation the camera wrote, crops the square
 *    chosen in the preview (resolveAvatarCrop, shared with the app), scales it to AVATAR.sizePx and
 *    writes a compact WebP without metadata (sharp drops EXIF, GPS and ICC data unless asked).
 *  · Replacing: the new object is published and validated first; the reference of the profile
 *    switches to it only in a transaction holding the avatar row (one active avatar, a revision that
 *    grows); the old object, left without references, is queued for deletion and removed after the
 *    commit (retried when the store fails). A failure in any step keeps the previous avatar. Two
 *    replacements at once are serialised by the row: the last one wins and the other's object goes.
 *  · A request for an account may carry a picture: it is uploaded first (a one-use token that expires,
 *    the object under the uid the account will have) and bound to the request in the transaction
 *    that records it. The approval keeps it (the request already is the account). Rejected requests
 *    and pictures never used are removed.
 */

export const AVATAR_ENTITY = 'avatar';

export const avatarMissing = () => new AppError(404, 'avatar-missing', 'There is no profile picture');

export interface ProcessedAvatar {
  data: Buffer;
  width: number;
  height: number;
}

/** Decodes, checks, orients, crops, scales and re-encodes a picture (throws avatar-* errors) */
export async function processAvatar(input: Buffer, crop: AvatarCrop | null): Promise<ProcessedAvatar> {
  if (!input.length) throw new AppError(400, 'upload-empty', 'The file is empty');
  if (input.length > AVATAR.maxInputBytes) throw new AppError(413, 'avatar-too-large', 'The picture is too large', { params: { max: AVATAR.maxInputBytes } });
  let format: string | undefined;
  let width = 0;
  let height = 0;
  try {
    const meta = await sharp(input, { limitInputPixels: AVATAR.maxInputPixels, animated: false, failOn: 'error' }).metadata();
    format = meta.format;
    // The orientation the camera wrote turns width and height around (5–8)
    const turned = (meta.orientation ?? 1) >= 5;
    width = (turned ? meta.height : meta.width) ?? 0;
    height = (turned ? meta.width : meta.height) ?? 0;
  } catch (e) {
    if (e instanceof Error && /pixel limit/i.test(e.message)) throw new AppError(413, 'avatar-too-large', 'The picture has too many pixels', { params: { max: AVATAR.maxInputBytes } });
    throw new AppError(422, 'avatar-invalid', 'The file is not a picture that can be read');
  }
  if (!format || !(AVATAR.formats as readonly string[]).includes(format) || !width || !height) throw new AppError(422, 'avatar-invalid', 'The file is not a picture of an accepted format');
  // A header can claim any size: refused before decoding (decompression bombs)
  if (width * height > AVATAR.maxInputPixels) throw new AppError(413, 'avatar-too-large', 'The picture has too many pixels', { params: { max: AVATAR.maxInputBytes } });
  if (Math.min(width, height) < AVATAR.minSidePx) throw new AppError(422, 'avatar-too-small', 'The picture is too small', { params: { min: AVATAR.minSidePx } });
  const square = resolveAvatarCrop(width, height, crop);
  try {
    const { data, info } = await sharp(input, { limitInputPixels: AVATAR.maxInputPixels, animated: false })
      .rotate()
      .extract({ left: square.left, top: square.top, width: square.side, height: square.side })
      .resize(AVATAR.sizePx, AVATAR.sizePx, { fit: 'cover' })
      .webp({ quality: AVATAR.quality })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    throw new AppError(422, 'avatar-invalid', 'The picture could not be processed');
  }
}

export class Avatars {
  constructor(
    private readonly db: Db,
    private readonly catalog: StorageCatalog,
    private readonly log: Log,
    private readonly audit: Audit,
    private readonly now: () => number = Date.now,
  ) {}

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString();
  }

  /** The avatar of an account for its session or the administration (null: none) */
  async infoOf(q: Q, userId: number, url: (rev: number) => string): Promise<AvatarInfo | null> {
    const r = await q.selectFrom('user_avatars').select(['object_id', 'rev']).where('user_id', '=', userId).executeTakeFirst();
    if (!r || r.object_id === null) return null;
    return { rev: Number(r.rev), url: url(Number(r.rev)) };
  }

  /** Every avatar at once (the list of the administration) */
  async infoOfAll(q: Q): Promise<Map<number, number>> {
    const rows = await q.selectFrom('user_avatars').select(['user_id', 'rev']).where('object_id', 'is not', null).execute();
    return new Map(rows.map((r) => [Number(r.user_id), Number(r.rev)]));
  }

  /** The current revision of the avatar of an account (0: none yet) */
  async revOf(q: Q, userId: number): Promise<number> {
    const r = await q.selectFrom('user_avatars').select('rev').where('user_id', '=', userId).executeTakeFirst();
    return r ? Number(r.rev) : 0;
  }

  /** The stored picture of an account (AP2_S3_RECUPERAR: missing, refused and passing failures told apart) */
  async read(userId: number): Promise<Buffer> {
    const ref = await this.db.kysely.selectFrom('user_avatars as a').innerJoin('storage_objects as o', 'o.id', 'a.object_id').select(['o.object_key', 'o.size', 'o.user_id']).where('a.user_id', '=', userId).executeTakeFirst();
    if (!ref || Number(ref.user_id) !== userId) throw avatarMissing();
    try {
      const data = await this.catalog.store.get(ref.object_key, Number(ref.size));
      if (!data) throw new StorageError('missing', 'The avatar is not in the store');
      return data;
    } catch (e) {
      storageFailed(e, this.log, avatarMissing);
    }
  }

  private async publish(userId: number, userUid: string, data: Buffer): Promise<PublishedObject> {
    try {
      return await this.catalog.publish({ userId, userUid, kind: 'avatar', data, contentType: 'image/webp', ext: 'webp' });
    } catch (e) {
      storageFailed(e, this.log);
    }
  }

  /**
   * Sets the avatar (AP2_AVATAR_REEMPLAZAR): upload and validate first, then switch the reference in
   * a transaction (with `expectedRev`, a change made elsewhere meanwhile is refused: avatar-conflict),
   * then remove the old object once nothing references it.
   */
  async replace(user: Actor & { id: number; uid: string }, input: Buffer, crop: AvatarCrop | null, expectedRev: number | null, ip: string): Promise<number> {
    const processed = await processAvatar(input, crop);
    const object = await this.publish(user.id, user.uid, processed.data);
    let queued: number[] = [];
    let rev: number;
    try {
      const out = await this.db.kysely.transaction().execute((trx) => this.switchTo(trx, user.id, user.uid, object.id, expectedRev));
      queued = out.queued;
      rev = out.rev;
    } catch (e) {
      await this.catalog.abandon([object]);
      throw e;
    }
    await this.runDeletions(queued);
    await this.audit.log(user, 'avatar', `rev ${rev}`, ip);
    return rev;
  }

  /** Inside a transaction: the avatar row switches to `objectId` (or to none), the old object is queued */
  private async switchTo(trx: Transaction<Database>, userId: number, userUid: string, objectId: number | null, expectedRev: number | null): Promise<{ rev: number; queued: number[] }> {
    await trx
      .insertInto('user_avatars')
      .values({ user_id: userId, object_id: null, rev: 0, updated_at: this.iso() })
      .onConflict((oc) => oc.column('user_id').doNothing())
      .execute();
    const cur = await trx.selectFrom('user_avatars').select(['object_id', 'rev']).where('user_id', '=', userId).forUpdate().executeTakeFirstOrThrow();
    // «0» is what a screen without an avatar shows: it agrees with any revision that has no picture
    const agrees = expectedRev === null || Number(cur.rev) === expectedRev || (expectedRev === 0 && cur.object_id === null);
    if (!agrees) throw new AppError(409, 'avatar-conflict', 'The avatar changed elsewhere meanwhile', { params: { rev: Number(cur.rev) } });
    if (objectId === null && cur.object_id === null) return { rev: Number(cur.rev), queued: [] };
    const rev = Number(cur.rev) + 1;
    const entity = { kind: AVATAR_ENTITY, uid: userUid, role: 'avatar' };
    // The new picture gets its reference first (refused when it is being deleted), then the old one loses it
    if (objectId !== null) await this.catalog.confirm(trx, objectId, { ...entity, userId });
    const queued = cur.object_id !== null && Number(cur.object_id) !== objectId ? await this.catalog.releaseRef(trx, Number(cur.object_id), entity, 'avatar-replaced') : [];
    // The key of the active picture is repeated here: the backup's retention and restore checks read key columns
    const key = objectId === null ? null : ((await trx.selectFrom('storage_objects').select('object_key').where('id', '=', objectId).executeTakeFirst())?.object_key ?? null);
    await trx.updateTable('user_avatars').set({ object_id: objectId, object_key: key, rev, updated_at: this.iso() }).where('user_id', '=', userId).execute();
    return { rev, queued };
  }

  /** Removes the avatar (the old object is deleted when nothing references it) */
  async remove(user: Actor & { id: number; uid: string }, expectedRev: number | null, ip: string): Promise<number> {
    const out = await this.db.kysely.transaction().execute((trx) => this.switchTo(trx, user.id, user.uid, null, expectedRev));
    await this.runDeletions(out.queued);
    await this.audit.log(user, 'avatar-removed', '', ip);
    return out.rev;
  }

  private async runDeletions(ids: readonly number[]): Promise<void> {
    if (!ids.length) return;
    try {
      await this.catalog.processDeletions({ ids });
    } catch (e) {
      this.log.warn(`An old avatar was not deleted yet (it stays queued): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /* ───────── the picture of a request for an account (AP2_AVATAR_ALTA) ───────── */

  /**
   * A picture for a request not sent yet: processed and stored under the uid the account will have,
   * with a one-use token (only its hash is kept) that expires.
   */
  async uploadForRegistration(input: Buffer, crop: AvatarCrop | null): Promise<{ token: string; expiresAt: string }> {
    const processed = await processAvatar(input, crop);
    const userUid = newUid();
    let object: PublishedObject;
    try {
      object = await this.catalog.publish({ userId: null, userUid, kind: 'avatar', data: processed.data, contentType: 'image/webp', ext: 'webp' });
    } catch (e) {
      storageFailed(e, this.log);
    }
    const token = randomBytes(24).toString('base64url');
    const expiresAt = this.iso(AVATAR.registrationTokenTtlMs);
    try {
      await this.db.kysely
        .insertInto('registration_avatars')
        .values({ token_hash: sha256(token), user_uid: userUid, object_id: object.id, created_at: this.iso(), expires_at: expiresAt, used_at: null })
        .execute();
    } catch (e) {
      await this.catalog.abandon([object]);
      throw e;
    }
    return { token, expiresAt };
  }

  /**
   * Inside the transaction that records the request: takes the token (once, not expired) and returns
   * the uid the account must have; bindRegistration() then links the picture to the new account.
   */
  async claimRegistration(trx: Transaction<Database>, token: unknown): Promise<{ userUid: string; objectId: number } | null> {
    if (token === undefined || token === null || token === '') return null;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new AppError(422, 'avatar-token', 'The picture of the request is not valid any more');
    const row = await trx
      .updateTable('registration_avatars')
      .set({ used_at: this.iso() })
      .where('token_hash', '=', sha256(token))
      .where('used_at', 'is', null)
      .where('expires_at', '>', this.iso())
      .returning(['user_uid', 'object_id'])
      .executeTakeFirst();
    if (!row) throw new AppError(422, 'avatar-token', 'The picture of the request expired or was already used');
    return { userUid: row.user_uid, objectId: Number(row.object_id) };
  }

  /** The new account (pending) gets the picture: its owner, its reference and its avatar row */
  async bindRegistration(trx: Transaction<Database>, userId: number, claim: { userUid: string; objectId: number }): Promise<void> {
    await trx.updateTable('storage_objects').set({ user_id: userId, updated_at: this.iso() }).where('id', '=', claim.objectId).execute();
    await this.switchTo(trx, userId, claim.userUid, claim.objectId, null);
  }

  /** The avatar row of an account that is deleted (its objects go with the account's, see the catalog) */
  async forgetUser(trx: Transaction<Database>, userId: number): Promise<void> {
    await trx.deleteFrom('user_avatars').where('user_id', '=', userId).execute();
  }

  /** Pictures of requests never sent (their token expired): removed from the catalog and the store */
  async cleanExpiredRegistrations(): Promise<number> {
    const rows = await this.db.kysely.selectFrom('registration_avatars').select(['token_hash', 'object_id']).where('used_at', 'is', null).where('expires_at', '<=', this.iso()).limit(500).execute();
    let removed = 0;
    for (const r of rows) {
      const queued = await this.db.kysely.transaction().execute(async (trx) => {
        const taken = await trx.deleteFrom('registration_avatars').where('token_hash', '=', r.token_hash).where('used_at', 'is', null).executeTakeFirst();
        if (!Number(taken.numDeletedRows ?? 0n)) return [];
        return this.catalog.queueIfUnreferenced(trx, [Number(r.object_id)], 'registration-expired');
      });
      await this.catalog.processDeletions({ ids: queued });
      removed += queued.length;
    }
    // Used tokens are only a record: removed after their expiry
    await this.db.kysely.deleteFrom('registration_avatars').where('used_at', 'is not', null).where('expires_at', '<=', this.iso()).execute();
    return removed;
  }
}
