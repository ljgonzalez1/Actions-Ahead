import { createHmac } from 'node:crypto';
import type { Selectable, Transaction } from 'kysely';
import type { Database } from '../db/schema.ts';
import { nowIso, sameSecret, type Q } from '../db/util.ts';
import { badRequest, conflict } from './errors.ts';

type Note = Omit<Selectable<Database['notes']>, 'user_id'>;
type Share = Omit<Selectable<Database['shares']>, 'id' | 'user_id'>;
type ObjectRef = Pick<Selectable<Database['attachments']>, 'uid' | 'owner_uid' | 'owner_kind' | 'object_key' | 'thumb_key' | 'sha256'>;
interface PrivatePayload {
  account_uid: string;
  notes: Note[];
  shares: Share[];
  objects: ObjectRef[];
}

const REF_FIELDS = ['uid', 'owner_uid', 'owner_kind', 'object_key', 'thumb_key', 'sha256'] as const;

function sign(secret: string, value: string): string {
  return createHmac('sha256', secret).update('action-plan:private-yaml:8\0').update(value).digest('base64url');
}

export async function renderPrivateBackup(q: Q, userId: number, secret: string): Promise<string> {
  const user = await q.selectFrom('users').select('uid').where('id', '=', userId).executeTakeFirstOrThrow();
  const [notes, shares, objects] = await Promise.all([
    q.selectFrom('notes').select(['uid', 'body', 'position', 'created_at', 'updated_at', 'archived_at']).where('user_id', '=', userId).orderBy('uid').execute(),
    q.selectFrom('shares').select(['token', 'label', 'tabs', 'created_at', 'expires_at', 'revoked_at', 'last_seen_at']).where('user_id', '=', userId).orderBy('token').execute(),
    q.selectFrom('attachments').select(REF_FIELDS).where('user_id', '=', userId).orderBy('uid').execute(),
  ]);
  // YAML import normalizes whitespace (including NBSP). Encode the signed bytes so
  // valid private data is never altered before the signature can be verified.
  const payload = Buffer.from(JSON.stringify({ account_uid: user.uid, notes, shares, objects } satisfies PrivatePayload), 'utf8').toString('base64url');
  return `private_backup: ${JSON.stringify({ payload, signature: sign(secret, payload) })}\n`;
}

export async function readPrivateBackup(q: Q, userId: number, input: unknown, secret: string): Promise<PrivatePayload | null> {
  if (input === undefined) return null;
  const invalid = () => badRequest('invalid-body', 'Invalid private backup or wrong account', { params: { field: 'private_backup' } });
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const { payload, signature } = input as Record<string, unknown>;
  if (typeof payload !== 'string' || !/^[A-Za-z0-9_-]+$/.test(payload) || typeof signature !== 'string' || !sameSecret(signature, sign(secret, payload))) throw invalid();
  let data: PrivatePayload;
  try {
    const decoded = Buffer.from(payload, 'base64url');
    if (decoded.toString('base64url') !== payload) throw invalid();
    data = JSON.parse(decoded.toString('utf8')) as PrivatePayload;
    if (!data || typeof data !== 'object' || !Array.isArray(data.notes) || !Array.isArray(data.shares) || !Array.isArray(data.objects)) throw invalid();
  } catch { throw invalid(); }
  const user = await q.selectFrom('users').select('uid').where('id', '=', userId).executeTakeFirstOrThrow();
  if (data.account_uid !== user.uid) throw invalid();
  const existing = await q.selectFrom('attachments').select(REF_FIELDS).where('user_id', '=', userId).execute();
  const byUid = new Map(existing.map((ref) => [ref.uid, ref]));
  for (const ref of data.objects) {
    const current = byUid.get(ref.uid);
    if (!current || REF_FIELDS.some((field) => current[field] !== ref[field])) throw conflict('plan-conflict', 'The backup references an unavailable attachment', { params: { uid: ref.uid } });
  }
  return data;
}

/** Keep newer notes and all revocation tombstones. Object keys can only be retained from the owned catalog. */
export async function restorePrivateBackup(trx: Transaction<Database>, userId: number, backup: PrivatePayload): Promise<void> {
  for (const note of backup.notes) {
    const current = await trx.selectFrom('notes').select(['user_id', 'updated_at']).where('uid', '=', note.uid).executeTakeFirst();
    if (current && current.user_id !== userId) throw conflict('plan-conflict', 'A note UID belongs to another account');
    if (!current) await trx.insertInto('notes').values({ ...note, user_id: userId }).execute();
    else if (note.updated_at > current.updated_at) await trx.updateTable('notes').set(note).where('uid', '=', note.uid).where('user_id', '=', userId).execute();
  }
  for (const share of backup.shares) {
    const current = await trx.selectFrom('shares').select(['user_id', 'expires_at', 'revoked_at']).where('token', '=', share.token).executeTakeFirst();
    if (current && current.user_id !== userId) throw conflict('plan-conflict', 'A share token belongs to another account');
    if (!current) {
      // A missing capability is imported as history; only explicitly creating a new share publishes it.
      const expired = share.expires_at && Date.parse(share.expires_at) <= Date.now();
      await trx.insertInto('shares').values({ ...share, user_id: userId, revoked_at: share.revoked_at ?? (expired ? null : nowIso()) }).execute();
    } else if (share.revoked_at && !current.revoked_at) {
      await trx.updateTable('shares').set({ revoked_at: share.revoked_at }).where('token', '=', share.token).where('user_id', '=', userId).execute();
    }
  }
}
