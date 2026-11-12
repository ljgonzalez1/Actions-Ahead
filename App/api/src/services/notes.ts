import { NOTES } from '@plan/config';
import { newUid, type NoteInfo } from '@plan/core';
import { cleanNoteText } from '@plan/core/policy';
import type { Selectable } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { affected, nowIso, withAccount } from '../db/util.ts';
import { AppError, badRequest, conflict, notFound } from './errors.ts';

/**
 * Notes of an account (APP_NOTAS): plain text, as many as NOTES.maxPerUser, each one its own row of
 * the «notes» table. Nothing of the plan points at them nor they at the plan: uploading, replacing
 * or rolling back a plan never touches them. A save says which version it was read from, so two
 * devices never overwrite each other in silence (note-changed: the app keeps its copy apart).
 */

type Row = Selectable<Database['notes']>;

const info = (r: Row): NoteInfo => ({ uid: r.uid, body: r.body, archivedAt: r.archived_at, position: Number(r.position), createdAt: r.created_at, updatedAt: r.updated_at });
const missing = () => notFound('note-not-found', 'There is no such note');

/** The text received: cleaned, and refused when it is too long (never cut in silence) */
function bodyOf(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw badRequest('invalid-body', 'The text of a note must be a string', { params: { field: 'body' } });
  const body = cleanNoteText(v);
  if ([...body].length > NOTES.bodyMax) throw new AppError(413, 'note-too-long', 'The note is too long', { params: { max: NOTES.bodyMax } });
  return body;
}

export class Notes {
  constructor(private readonly db: Db) {}

  /** Newest first (the position grows with each new note) */
  async list(userId: number): Promise<NoteInfo[]> {
    const rows = await this.db.kysely.selectFrom('notes').selectAll().where('user_id', '=', userId).orderBy('position', 'desc').orderBy('created_at', 'desc').execute();
    return rows.map(info);
  }

  async create(userId: number, input: Record<string, unknown>): Promise<NoteInfo> {
    const body = bodyOf(input['body']);
    return withAccount(this.db, userId, null, async (trx) => {
      const stats = await trx
        .selectFrom('notes')
        .select((eb) => [eb.fn.countAll<number>().as('n'), eb.fn.max<number>('position').as('top')])
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (Number(stats?.n ?? 0) >= NOTES.maxPerUser) throw conflict('note-limit', 'Too many notes', { params: { max: NOTES.maxPerUser } });
      const now = nowIso();
      const uid = newUid();
      await trx
        .insertInto('notes')
        .values({ uid, user_id: userId, body, position: Number(stats?.top ?? 0) + 1, created_at: now, updated_at: now })
        .execute();
      return info(await trx.selectFrom('notes').selectAll().where('uid', '=', uid).executeTakeFirstOrThrow());
    });
  }

  /** Saves the text of a note (the floppy-disk button: a POST) */
  async save(userId: number, uid: string, input: Record<string, unknown>): Promise<NoteInfo> {
    const body = bodyOf(input['body']);
    const base = typeof input['base'] === 'string' ? input['base'] : null;
    return withAccount(this.db, userId, null, async (trx) => {
      const row = await trx.selectFrom('notes').selectAll().where('user_id', '=', userId).where('uid', '=', uid).executeTakeFirst();
      if (!row) throw missing();
      // Saved from somewhere else since this copy was read: nothing is overwritten
      if (base !== null && base !== row.updated_at && body !== row.body) throw conflict('note-changed', 'The note was saved from another device meanwhile', { params: { updatedAt: row.updated_at } });
      if (body === row.body) return info(row);
      // A later instant than the one stored, even within the same millisecond
      const now = nowIso();
      const updated = now > row.updated_at ? now : new Date(Date.parse(row.updated_at) + 1).toISOString();
      await trx.updateTable('notes').set({ body, updated_at: updated }).where('uid', '=', uid).execute();
      return info({ ...row, body, updated_at: updated });
    });
  }

  async setArchived(userId: number, uid: string, archived: boolean): Promise<NoteInfo> {
    return withAccount(this.db, userId, null, async (trx) => {
      const row = await trx.selectFrom('notes').selectAll().where('user_id', '=', userId).where('uid', '=', uid).executeTakeFirst();
      if (!row) throw missing();
      if (!!row.archived_at === archived) return info(row);
      const time = new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1)).toISOString();
      const patch = { archived_at: archived ? time : null, updated_at: time };
      await trx.updateTable('notes').set(patch).where('user_id', '=', userId).where('uid', '=', uid).execute();
      return info({ ...row, ...patch });
    });
  }

  async remove(userId: number, uid: string): Promise<void> {
    const n = await withAccount(this.db, userId, null, async (trx) => affected(await trx.deleteFrom('notes').where('user_id', '=', userId).where('uid', '=', uid).execute()));
    if (!n) throw missing();
  }
}
