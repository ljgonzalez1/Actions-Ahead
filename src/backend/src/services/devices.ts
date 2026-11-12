import { DEVICES, OFFLINE_SYNC } from '@plan/config';
import type { DeviceInfo, DevicePrefsRecord } from '@plan/core/offline';
import { DEVICE_PREFS_DEFAULT, devicePrefsFit, isDeviceUuid, sanitizeDevicePrefs } from '@plan/core/offline';
import type { Db } from '../db/connection.ts';
import { nowIso, parseJson, type Q } from '../db/util.ts';
import { AppError, conflict, invalidBody, tooLarge } from './errors.ts';

/**
 * Devices of every account (AP2_DISPOSITIVO_UUID, AP2_DISPOSITIVO_AUTH) and their own view
 * preferences per plan (AP2_VISTA_DISPOSITIVO).
 *
 * A device is an installation of the PWA or a browser profile: it makes a UUID once
 * (crypto.randomUUID) and registers it. The uuid is the primary key, so it belongs to exactly one
 * account and never changes owner: registering it again from the same account returns the same row
 * (a retry, two tabs at once), from another account it is refused. The uuid is only a context for
 * the view (which tab, which zoom…): reading or changing the plan is always decided by the session
 * and the permissions of the account. Renewing the session (a new JWT) keeps the uuid, because the
 * uuid lives in the client and is resolved here on every request that carries it.
 */

export const deviceForbidden = () => new AppError(403, 'device-forbidden', 'This device belongs to another account');
export const deviceUnknown = () => new AppError(409, 'device-unknown', 'This device is not registered: register it first');

const CONTROL = /[\u0000-\u001f\u007f]/g;

/** A short label (free text from the client): one line, without control characters */
function cleanLabel(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return s ? [...s].slice(0, max).join('') : null;
}

const PLATFORM = /^[a-z][a-z0-9-]{0,31}$/;

type Row = { uuid: string; user_id: number; label: string | null; platform: string | null; created_at: string; last_seen_at: string | null };

const infoOf = (r: Row): DeviceInfo => ({ uuid: r.uuid, label: r.label, platform: r.platform, createdAt: r.created_at, lastSeenAt: r.last_seen_at });

export class Devices {
  /** uuid → owner (the owner of a uuid never changes: safe to keep for a while on every instance) */
  private owners = new Map<string, { userId: number; at: number }>();

  constructor(private readonly db: Db) {}

  /** Checks the identifier sent by a client (400 when it is not a UUID v4) */
  static uuidOf(v: unknown, field = 'device'): string {
    if (!isDeviceUuid(v)) throw invalidBody(field);
    return v;
  }

  private remember(uuid: string, userId: number): void {
    this.owners.set(uuid, { userId, at: Date.now() });
    if (this.owners.size > DEVICES.ownerCacheMax) this.owners.delete(this.owners.keys().next().value as string);
  }

  /**
   * Registers a device for an account (idempotent). Another account's uuid: 403. Too many devices:
   * 409 (old installations can be removed from the list).
   */
  async register(userId: number, uuid: string, label: unknown, platform: unknown): Promise<{ device: DeviceInfo; created: boolean }> {
    const now = nowIso();
    const clean = { label: cleanLabel(label, DEVICES.labelMax), platform: typeof platform === 'string' && PLATFORM.test(platform) ? platform : null };
    return this.db.kysely.transaction().execute(async (trx) => {
      const existing = await trx.selectFrom('devices').selectAll().where('uuid', '=', uuid).executeTakeFirst();
      if (existing) {
        if (Number(existing.user_id) !== userId) throw deviceForbidden();
        await trx
          .updateTable('devices')
          .set({ last_seen_at: now, ...(clean.label ? { label: clean.label } : {}), ...(clean.platform ? { platform: clean.platform } : {}) })
          .where('uuid', '=', uuid)
          .execute();
        this.remember(uuid, userId);
        return { device: infoOf({ ...existing, user_id: userId, last_seen_at: now, label: clean.label ?? existing.label, platform: clean.platform ?? existing.platform }), created: false };
      }
      const count = await trx
        .selectFrom('devices')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (Number(count?.n ?? 0) >= DEVICES.maxPerAccount) throw conflict('device-limit', 'This account has too many devices', { params: { max: DEVICES.maxPerAccount } });
      // Two tabs registering at once: one insert wins, the other finds the row
      const r = await trx
        .insertInto('devices')
        .values({ uuid, user_id: userId, label: clean.label, platform: clean.platform, created_at: now, last_seen_at: now })
        .onConflict((oc) => oc.column('uuid').doNothing())
        .executeTakeFirst();
      const row = await trx.selectFrom('devices').selectAll().where('uuid', '=', uuid).executeTakeFirstOrThrow();
      if (Number(row.user_id) !== userId) throw deviceForbidden();
      this.remember(uuid, userId);
      return { device: infoOf({ ...row, user_id: userId }), created: Number(r.numInsertedOrUpdatedRows ?? 0n) > 0 };
    });
  }

  /**
   * Resolves the device of a request and checks it belongs to the signed-in account: 403 for
   * another account's uuid, 409 «device-unknown» when it was never registered (or was removed).
   */
  async resolve(userId: number, uuid: string, q: Q = this.db.kysely): Promise<void> {
    const hit = this.owners.get(uuid);
    if (hit && Date.now() - hit.at < DEVICES.ownerCacheMs) {
      if (hit.userId !== userId) throw deviceForbidden();
      return;
    }
    const row = await q.selectFrom('devices').select(['user_id']).where('uuid', '=', uuid).executeTakeFirst();
    if (!row) throw deviceUnknown();
    this.remember(uuid, Number(row.user_id));
    if (Number(row.user_id) !== userId) throw deviceForbidden();
  }

  async list(userId: number): Promise<DeviceInfo[]> {
    const rows = await this.db.kysely.selectFrom('devices').selectAll().where('user_id', '=', userId).orderBy('created_at').execute();
    return rows.map((r) => infoOf({ ...r, user_id: Number(r.user_id) }));
  }

  /** Removes a device of the account with its preferences and anchors (a reinstalled phone…) */
  async forget(userId: number, uuid: string): Promise<boolean> {
    await this.resolve(userId, uuid);
    const removed = await this.db.kysely.transaction().execute(async (trx) => {
      await trx.deleteFrom('device_prefs').where('device_uuid', '=', uuid).where('user_id', '=', userId).execute();
      await trx.deleteFrom('sync_anchors').where('device_uuid', '=', uuid).where('user_id', '=', userId).execute();
      // v0.8.1 · server area (AP2_PUSH_SUSCRIPCION): a removed device stops receiving reminders
      await trx.deleteFrom('push_subscriptions').where('device_uuid', '=', uuid).where('user_id', '=', userId).execute();
      const r = await trx.deleteFrom('devices').where('uuid', '=', uuid).where('user_id', '=', userId).executeTakeFirst();
      return Number(r.numDeletedRows ?? 0n) > 0;
    });
    this.owners.delete(uuid);
    return removed;
  }

  /** The view preferences of a device for a plan (version 0 and the defaults when none were saved) */
  async readPrefs(userId: number, uuid: string, planUid: string): Promise<DevicePrefsRecord> {
    await this.resolve(userId, uuid);
    const row = await this.db.kysely.selectFrom('device_prefs').selectAll().where('device_uuid', '=', uuid).where('plan_uid', '=', planUid).where('user_id', '=', userId).executeTakeFirst();
    if (!row) return { version: 0, data: { ...DEVICE_PREFS_DEFAULT }, updatedAt: null };
    return { version: Number(row.version), data: sanitizeDevicePrefs(parseJson<unknown>(row.data, {})), updatedAt: row.updated_at };
  }

  /**
   * Saves them when `baseVersion` is still the stored one (optimistic: two tabs of the same device
   * never overwrite each other blindly; the loser gets 409 with the current record and merges).
   */
  async savePrefs(userId: number, uuid: string, planUid: string, baseVersion: unknown, raw: unknown): Promise<DevicePrefsRecord> {
    if (typeof baseVersion !== 'number' || !Number.isInteger(baseVersion) || baseVersion < 0) throw invalidBody('version');
    const data = sanitizeDevicePrefs(raw);
    if (!devicePrefsFit(data)) throw tooLarge('invalid-body', OFFLINE_SYNC.devicePrefsMaxBytes);
    await this.resolve(userId, uuid);
    const now = nowIso();
    const text = JSON.stringify(data);
    return this.db.kysely.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('device_prefs').select(['version', 'data', 'updated_at', 'user_id']).where('device_uuid', '=', uuid).where('plan_uid', '=', planUid).forUpdate().executeTakeFirst();
      const current = row ? Number(row.version) : 0;
      if (current !== baseVersion) {
        const stored: DevicePrefsRecord = row ? { version: current, data: sanitizeDevicePrefs(parseJson<unknown>(row.data, {})), updatedAt: row.updated_at } : { version: 0, data: { ...DEVICE_PREFS_DEFAULT }, updatedAt: null };
        throw conflict('device-prefs-conflict', 'The view preferences changed in the meantime', { params: { version: current }, detail: JSON.stringify(stored) });
      }
      const version = current + 1;
      if (row) await trx.updateTable('device_prefs').set({ version, data: text, updated_at: now }).where('device_uuid', '=', uuid).where('plan_uid', '=', planUid).execute();
      else {
        // Two tabs saving the first record at once: one insert wins, the other is told to merge
        const ins = await trx
          .insertInto('device_prefs')
          .values({ user_id: userId, device_uuid: uuid, plan_uid: planUid, version, data: text, updated_at: now })
          .onConflict((oc) => oc.columns(['device_uuid', 'plan_uid']).doNothing())
          .executeTakeFirst();
        if (!Number(ins.numInsertedOrUpdatedRows ?? 0n)) throw conflict('device-prefs-conflict', 'The view preferences changed in the meantime', { params: { version: 1 } });
      }
      await trx.updateTable('devices').set({ last_seen_at: now }).where('uuid', '=', uuid).execute();
      return { version, data, updatedAt: now };
    });
  }
}
