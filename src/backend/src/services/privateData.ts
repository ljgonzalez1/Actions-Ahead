import { SHARES } from '@plan/config';
import { mergePrivateSections, type ObjectRef, type PrivateMergeReport, type PrivateSections, type ShareRecord } from '@plan/core/file';
import type { Transaction } from 'kysely';
import type { Database } from '../db/schema.ts';
import { nowIso, parseJson, sha256, type Q } from '../db/util.ts';
import { ATTACHMENT_ENTITY } from './attachments/service.ts';
import type { StorageCatalog } from './storage/catalog.ts';

/**
 * The owner-only sections of the private YAML export (owner's request «Compartidos, notas, YAML y
 * Word»): the share-link history (active, expired and revoked), the standalone notes (active and
 * archived) and the authorised references to the account's S3 objects (attachments with their
 * thumbnails, the avatar). Read from the database for `GET /api/plan/yaml?private=1`, merged back on
 * an upload that carries them (`mergePrivateSections` of the core: upsert by token / uid, never a
 * duplicate, never a revoked or expired link made active again, never an object repointed).
 *
 * Objects are references only: a re-import renames an existing attachment and restores its catalog
 * reference when it is missing (always through the services catalog: `idOfKey` + `addRef`); an object
 * whose attachment no longer exists is reported, not recreated.
 */

const thumbUid = (attachmentUid: string): string => sha256(`${attachmentUid}:thumb`);

/** Everything the account has, as private sections (tab uids written as their keys) */
export async function readAccountPrivate(q: Q, userId: number, userUid: string): Promise<PrivateSections> {
  const [shares, notes, files, tabs, avatar] = await Promise.all([
    q.selectFrom('shares').selectAll().where('user_id', '=', userId).orderBy('created_at').execute(),
    q.selectFrom('notes').selectAll().where('user_id', '=', userId).orderBy('position').execute(),
    q.selectFrom('attachments').selectAll().where('user_id', '=', userId).orderBy('created_at').execute(),
    q.selectFrom('tabs').select(['uid', 'tab_key']).where('user_id', '=', userId).execute(),
    q.selectFrom('user_avatars as a').innerJoin('storage_objects as o', 'o.id', 'a.object_id').select(['o.object_key', 'o.sha256', 'o.size', 'o.content_type', 'o.created_at']).where('a.user_id', '=', userId).executeTakeFirst(),
  ]);
  const keyOfTab = new Map(tabs.map((t) => [t.uid, t.tab_key]));
  const thumbKeys = files.map((f) => f.thumb_key).filter((k): k is string => !!k);
  const thumbs = thumbKeys.length ? await q.selectFrom('storage_objects').select(['object_key', 'sha256', 'size', 'created_at']).where('object_key', 'in', thumbKeys).execute() : [];
  const thumbOf = new Map(thumbs.map((t) => [t.object_key, t]));
  const shareRecords: ShareRecord[] = shares.map((s) => {
    const list = parseJson<unknown>(s.tabs, []);
    const uids = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    return {
      token: s.token,
      label: s.label,
      tabs: uids.includes(SHARES.allTabs) ? 'all' : uids.map((u) => keyOfTab.get(u) ?? u),
      createdAt: s.created_at,
      expiresAt: s.expires_at,
      revokedAt: s.revoked_at,
      lastSeenAt: s.last_seen_at,
    };
  });
  const objects: ObjectRef[] = [];
  for (const f of files) {
    objects.push({ uid: f.uid, owner: f.owner_uid, ownerKind: f.owner_kind === 'line' ? 'line' : 'step', kind: f.kind === 'image' ? 'image' : 'document', name: f.display_name, mime: f.mime, sizeBytes: Number(f.size), sha256: f.sha256, key: f.object_key, createdAt: f.created_at });
    const t = f.thumb_key ? thumbOf.get(f.thumb_key) : undefined;
    if (f.thumb_key && t) objects.push({ uid: thumbUid(f.uid), owner: f.owner_uid, ownerKind: f.owner_kind === 'line' ? 'line' : 'step', kind: 'thumbnail', name: `${f.display_name}.webp`, mime: 'image/webp', sizeBytes: Number(t.size), sha256: t.sha256, key: f.thumb_key, createdAt: t.created_at });
  }
  if (avatar) objects.push({ uid: sha256(`${userUid}:avatar`), owner: userUid, ownerKind: 'user', kind: 'avatar', name: 'avatar.webp', mime: avatar.content_type || 'image/webp', sizeBytes: Number(avatar.size), sha256: avatar.sha256, key: avatar.object_key, createdAt: avatar.created_at });
  return {
    shares: shareRecords,
    notes: notes.map((n) => ({ uid: n.uid, body: n.body, createdAt: n.created_at, updatedAt: n.updated_at, archivedAt: n.archived_at ?? null, position: Number(n.position) })),
    objects,
  };
}

/**
 * Merges the private sections of an upload into the account (inside the upload's transaction).
 * `knownOwners`: uids of the elements of the plan being written (the objects must belong to one).
 */
export async function importAccountPrivate(trx: Transaction<Database>, catalog: StorageCatalog, userId: number, userUid: string, incoming: PrivateSections, knownOwners: ReadonlySet<string>): Promise<PrivateMergeReport> {
  const current = await readAccountPrivate(trx, userId, userUid);
  const { sections, report } = mergePrivateSections(current, incoming, { now: Date.now(), userUid, knownOwnerUids: knownOwners });
  const changed = new Set([...report.added, ...report.updated].map((r) => `${r.kind}:${r.id}`));
  const tabs = await trx.selectFrom('tabs').select(['uid', 'tab_key']).where('user_id', '=', userId).execute();
  const tabUid = new Map(tabs.flatMap((t) => [[t.tab_key, t.uid] as const, [t.uid, t.uid] as const]));
  const reject = (kind: 'share' | 'note' | 'object', id: string, code: PrivateMergeReport['rejected'][number]['code']) => {
    for (const list of [report.added, report.updated]) {
      const i = list.findIndex((r) => r.kind === kind && r.id === id);
      if (i >= 0) list.splice(i, 1);
    }
    report.rejected.push({ kind, id, code });
  };

  for (const s of sections.shares) {
    if (!changed.has(`share:${s.token}`)) continue;
    const tabList = s.tabs === 'all' ? [SHARES.allTabs] : s.tabs.map((k) => tabUid.get(k)).filter((u): u is string => !!u);
    if (s.tabs !== 'all' && !tabList.length) {
      reject('share', s.token, 'private-tabs-invalid');
      continue;
    }
    const existing = await trx.selectFrom('shares').select(['id', 'user_id']).where('token', '=', s.token).executeTakeFirst();
    if (existing && Number(existing.user_id) !== userId) {
      // A token is the identity of a link of another account: never taken over
      reject('share', s.token, 'private-duplicate');
      continue;
    }
    const values = { label: s.label, tabs: JSON.stringify(tabList), created_at: s.createdAt, expires_at: s.expiresAt, revoked_at: s.revokedAt, last_seen_at: s.lastSeenAt };
    if (existing) await trx.updateTable('shares').set(values).where('id', '=', Number(existing.id)).execute();
    else await trx.insertInto('shares').values({ user_id: userId, token: s.token, ...values }).execute();
  }

  const top = await trx.selectFrom('notes').select((eb) => eb.fn.max<number>('position').as('m')).where('user_id', '=', userId).executeTakeFirst();
  let position = Number(top?.m ?? 0);
  for (const n of sections.notes) {
    if (!changed.has(`note:${n.uid}`)) continue;
    const existing = await trx.selectFrom('notes').select(['uid', 'user_id']).where('uid', '=', n.uid).executeTakeFirst();
    if (existing && Number(existing.user_id) !== userId) {
      reject('note', n.uid, 'private-duplicate');
      continue;
    }
    const values = { body: n.body, created_at: n.createdAt, updated_at: n.updatedAt, archived_at: n.archivedAt };
    if (existing) await trx.updateTable('notes').set(values).where('uid', '=', n.uid).execute();
    else await trx.insertInto('notes').values({ uid: n.uid, user_id: userId, position: n.position ?? ++position, ...values }).execute();
  }

  const files = new Map((await trx.selectFrom('attachments').select(['uid', 'object_key', 'thumb_key', 'display_name']).where('user_id', '=', userId).execute()).map((f) => [f.uid, f]));
  const thumbOwner = new Map([...files.values()].map((f) => [thumbUid(f.uid), f]));
  for (const o of incoming.objects) {
    if (report.rejected.some((r) => r.kind === 'object' && r.id === o.uid)) continue;
    const attachment = files.get(o.uid) ?? thumbOwner.get(o.uid);
    const isAvatar = o.kind === 'avatar';
    if (!attachment && !isAvatar) {
      // The attachment is gone: its object is never re-attached behind the person's back
      reject('object', o.uid, 'private-object-owner-unknown');
      continue;
    }
    const id = await catalog.idOfKey(trx, o.key);
    const own = id === null ? null : await trx.selectFrom('storage_objects').select(['user_id', 'state']).where('id', '=', id).executeTakeFirst();
    if (id === null || !own || Number(own.user_id) !== userId) {
      reject('object', o.uid, 'private-object-unauthorised');
      continue;
    }
    if (isAvatar) continue;
    const role = o.kind === 'thumbnail' ? 'thumb' : 'file';
    const expectedKey = role === 'thumb' ? attachment?.thumb_key : attachment?.object_key;
    if (!attachment || expectedKey !== o.key) {
      reject('object', o.uid, 'private-object-conflict');
      continue;
    }
    // The reference to the object is restored through the catalog when it went missing
    await catalog.addRef(trx, id, { kind: ATTACHMENT_ENTITY, uid: attachment.uid, role, userId });
    if (role === 'file' && changed.has(`object:${o.uid}`) && o.name && o.name !== attachment.display_name) await trx.updateTable('attachments').set({ display_name: o.name.slice(0, 255) }).where('uid', '=', attachment.uid).execute();
  }
  void nowIso;
  return report;
}
