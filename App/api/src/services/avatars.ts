import { AVATAR } from '@plan/config';
import { newUid } from '@plan/core';
import sharp from 'sharp';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import { nowIso, sha256, type Q } from '../db/util.ts';
import { unprotectedObjects, withStorageCleanup } from './backup/references.ts';
import { AppError, conflict, notFound } from './errors.ts';
import { userPrefix, type ObjectStore } from './storage/objectStore.ts';

const UPLOAD_LEASE_MS = 60 * 60_000;
const RETIRE_DELAY_MS = 60 * 60_000;
const encodedMax = Math.ceil(AVATAR.maxBytes / 3) * 4;
export const PROFILE_BODY_MAX = encodedMax + 64 * 1024;

export const avatarVersion = (key: string | null): string | null => key ? sha256(key) : null;

async function processAvatar(value: unknown): Promise<Buffer> {
  if (typeof value === 'string' && value.length > encodedMax) throw new AppError(413, 'attachment-too-large', 'The photo is too large', { params: { max: AVATAR.maxBytes } });
  if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new AppError(422, 'attachment-invalid', 'Invalid profile photo');
  const input = Buffer.from(value, 'base64');
  if (input.length > AVATAR.maxBytes) throw new AppError(413, 'attachment-too-large', 'The photo is too large', { params: { max: AVATAR.maxBytes } });
  try {
    const image = sharp(input, { limitInputPixels: AVATAR.maxPixels, failOn: 'warning' });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height || (metadata.pages ?? 1) > 1 || !['jpeg', 'png', 'webp'].includes(metadata.format ?? ''))
      throw new Error();
    return await image.rotate().resize(AVATAR.maxSide, AVATAR.maxSide, { fit: 'cover', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch {
    throw new AppError(422, 'attachment-invalid', 'Choose a still JPEG, PNG or WebP photo within the pixel limit');
  }
}

export class Avatars {
  constructor(private readonly db: Db, private readonly store: ObjectStore, private readonly log: Log) {}

  async prepare(owner: string, raw: unknown): Promise<string> {
    const image = await processAvatar(raw);
    const digest = sha256(image);
    const time = Date.now();
    for (let attempt = 0; attempt < 5; attempt++) {
      const key = `${userPrefix(owner)}avatars/${digest}-${time}-${newUid()}.webp`;
      const inserted = await this.db.kysely.insertInto('avatar_objects')
        .values({ object_key: key, owner_uid: owner, retire_after: new Date(time + UPLOAD_LEASE_MS).toISOString() })
        .onConflict((oc) => oc.column('object_key').doNothing()).returning('object_key').executeTakeFirst();
      if (!inserted) continue;
      let created: boolean;
      try {
        created = await this.store.create(key, image, AVATAR.mime);
      } catch {
        // The durable reservation remains so GC can recover an incomplete or unacknowledged write.
        throw this.storageError();
      }
      if (created) return key;
      await this.db.kysely.deleteFrom('avatar_objects').where('object_key', '=', key).execute();
    }
    throw this.storageError();
  }

  async activate(q: Q, owner: string, key: string): Promise<void> {
    const row = await q.updateTable('avatar_objects').set({ retire_after: null })
      .where('object_key', '=', key).where('owner_uid', '=', owner).where('retire_after', '>', nowIso()).returning('object_key').executeTakeFirst();
    if (!row) throw conflict('state-conflict', 'The photo upload expired. Select it again.');
  }

  async retire(q: Q, key: string | null): Promise<void> {
    if (!key) return;
    await q.updateTable('avatar_objects').set({ retire_after: new Date(Date.now() + RETIRE_DELAY_MS).toISOString() }).where('object_key', '=', key).execute();
  }

  async read(key: string | null): Promise<Buffer> {
    if (!key) throw notFound('file-missing', 'This account has no profile photo');
    const image = await this.store.get(key).catch(() => { throw this.storageError(); });
    if (!image) throw notFound('file-missing', 'The profile photo could not be found');
    return image;
  }

  async collect(): Promise<void> {
    await withStorageCleanup(this.db, async (trx) => {
      const unused = await trx.selectFrom('avatar_objects').select('object_key').where('retire_after', '<=', nowIso())
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom('users').select('id').whereRef('avatar_key', '=', 'avatar_objects.object_key'))))
        .orderBy('retire_after').limit(20).forUpdate().skipLocked().execute();
      const keys = await unprotectedObjects(trx, unused.map((row) => row.object_key));
      if (!keys.length) return;
      await this.store.delete(keys);
      await trx.deleteFrom('avatar_objects').where('object_key', 'in', keys).execute();
    });
  }

  private storageError(): AppError {
    this.log.warn('Profile photo storage request failed');
    return new AppError(503, 'storage-unavailable', 'The profile photo storage is unavailable. Try again in a moment.', { retryAfterS: 5 });
  }
}
