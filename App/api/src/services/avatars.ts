import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import sharp from 'sharp';
import type { Transaction } from 'kysely';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { nowIso } from '../db/util.ts';
import { conflict, notFound, unprocessable } from './errors.ts';
import type { ObjectStore } from './storage/objectStore.ts';
import { userPrefix } from './storage/objectStore.ts';
import { AVATAR_MAX_INPUT } from './avatarPolicy.ts';
export { AVATAR_MAX_INPUT, registrationAvatar, avatarRevision } from './avatarPolicy.ts';
export const AVATAR_EDGE = 256;
export const AVATAR_PENDING_DAYS = 30;
export const AVATAR_ORPHAN_GRACE_MS = 60 * 60 * 1000;
const MAX_INPUT_PIXELS = 16_777_216;

export class Avatars {
  constructor(private readonly db: Db, private readonly store: ObjectStore, private readonly log: Log) {}

  /** Decode, orient, resize and re-encode uploaded images, preventing active image content. */
  async normalize(input: Buffer): Promise<Buffer> {
    if (!Buffer.isBuffer(input) || !input.length || input.length > AVATAR_MAX_INPUT) throw unprocessable('avatar-invalid', 'Avatar exceeds the upload limit');
    try {
      const original = sharp(input, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS, animated: false });
      const metadata = await original.metadata();
      if (!['jpeg', 'png', 'webp'].includes(metadata.format ?? '') || !metadata.width || !metadata.height)
        throw new Error('Unsupported image');
      return await original.rotate().resize(AVATAR_EDGE, AVATAR_EDGE, { fit: 'cover' }).webp({ quality: 95 }).toBuffer();
    } catch {
      throw unprocessable('avatar-invalid', 'The selected avatar cannot be decoded as a safe image');
    }
    throw this.storageError();
  }

  async prepare(userUid: string, input: Buffer): Promise<string> {
    const packed = await this.normalize(input);
    const digest = createHash('sha256').update(packed).digest('hex');
    const key = `${userPrefix(userUid)}avatars/${Date.now()}-${digest}-${randomUUID()}.webp`;
    try {
      await this.store.put(key, packed, 'image/webp');
      const saved = await this.store.get(key);
      // A successful PUT is not enough: the object must be readable with exactly the expected bytes.
      if (!saved || saved.length !== packed.length || !timingSafeEqual(saved, packed))
        throw new Error('The avatar could not be verified after upload');
    } catch (error) {
      // A failed PUT may still have written bytes on S3. The periodic sweep is a second safety net.
      await this.store.delete([key]).catch((e: unknown) => this.log.warn(`Unverified avatar object could not be deleted: ${String(e)}`));
      throw error;
    }
    return key;
  }

  /** Delete only objects no longer referenced in the current committed database state. */
  async deleteIfUnreferenced(key: string): Promise<boolean> {
    const used = await this.db.kysely.selectFrom('users').select('id').where('avatar_key', '=', key).executeTakeFirst();
    if (used) return false;
    await this.store.delete([key]);
    return true;
  }

  /** Safe replacement: upload → verify → lock and compare revision → commit → cleanup. */
  async replace(userId: number, userUid: string, expectedRevision: number, input: Buffer | null): Promise<{ revision: number; hasAvatar: boolean }> {
    const key = input ? await this.prepare(userUid, input) : null;
    let old: string | null = null;
    try {
      const result = await this.db.kysely.transaction().execute(async (trx: Transaction<Database>) => {
        const row = await trx.selectFrom('users').select(['uid', 'avatar_key', 'avatar_revision', 'status'])
          .where('id', '=', userId).forUpdate().executeTakeFirst();
        if (!row || row.uid !== userUid || row.status !== 'active') throw notFound();
        if (Number(row.avatar_revision) !== expectedRevision) throw conflict('avatar-conflict', 'The avatar changed on another device; reload the profile and try again');
        if (row.avatar_key === null && key === null) return { revision: expectedRevision, hasAvatar: false };
        old = row.avatar_key;
        const revision = expectedRevision + 1;
        await trx.updateTable('users').set({ avatar_key: key, avatar_revision: revision, updated_at: nowIso() }).where('id', '=', userId).execute();
        return { revision, hasAvatar: key !== null };
      });
      // Cleanup failures do not roll back the new, already committed avatar: the periodic orphan sweep retries.
      if (old && old !== key) await this.deleteIfUnreferenced(old).catch((e: unknown) => this.log.warn(`Replaced avatar cleanup will be retried: ${String(e)}`));
      return result;
    } catch (error) {
      if (key) await this.deleteIfUnreferenced(key).catch((e: unknown) => this.log.warn(`Failed avatar replacement cleanup will be retried: ${String(e)}`));
      throw error;
    }
  }

  /** A private route checks authorization before invoking this method. */
  async read(userId: number): Promise<Buffer | null> {
    const row = await this.db.kysely.selectFrom('users').select('avatar_key').where('id', '=', userId).executeTakeFirst();
    if (!row?.avatar_key) return null;
    return this.store.get(row.avatar_key);
  }

  /** Sweep only verified-old avatar objects: pending uploads and slow transactions stay untouched. */
  async pruneOrphans(now = Date.now()): Promise<number> {
    const objects = await this.store.list('users/');
    const live = new Set((await this.db.kysely.selectFrom('users').select('avatar_key').where('avatar_key', 'is not', null).execute()).map((r) => r.avatar_key));
    let removed = 0;
    for (const object of objects) {
      if (!/^users\/[^/]+\/avatars\/[^/]+\.webp$/.test(object.key) || !object.modified) continue;
      const modified = Date.parse(object.modified);
      if (!Number.isFinite(modified) || now - modified < AVATAR_ORPHAN_GRACE_MS || live.has(object.key)) continue;
      if (await this.deleteIfUnreferenced(object.key)) removed++;
    }
    return removed;
  }
}
