import { NOTES } from '@plan/config';
import { newUid, type NoteInfo } from '@plan/core';
import { cleanNoteText } from '@plan/core/policy';
import type { Selectable } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { affected, nowIso, withAccount } from '../db/util.ts';
import { AppError, badRequest, conflict, notFound } from './errors.ts';

/**
 * Notes of an account (APP_NOTAS): plain text, as many active as NOTES.maxPerUser (v0.8.3: archived ones are
 * kept apart, with their identity and text, and can be restored), each one its own row of the «notes» table. Nothing of the plan points at them nor they at the plan: uploading, replacing
 * or rolling back a plan never touches them. A save says which version it was read from, so two
 * devices never overwrite each other in silence (note-changed: the app keeps its copy apart).
 */

type Row = Selectable<Database['notes']>;

const info = (r: Row): NoteInfo => ({ uid: r.uid, body: r.body, archivedAt: r.archived_at, position: Number(r.position), createdAt: r.created_at, updatedAt: r.updated_at, archivedAt: r.archived_at ?? null });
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

  /** Newest first (the position grows with each new note); active ones, or the archived ones (v0.8.3) */
  async list(userId: number, archived = false): Promise<NoteInfo[]> {
    let q = this.db.kysely.selectFrom('notes').selectAll().where('user_id', '=', userId);
    q = archived ? q.where('archived_at', 'is not', null) : q.where('archived_at', 'is', null);
    const rows = await q.orderBy('position', 'desc').orderBy('created_at', 'desc').execute();
    return rows.map(info);
  }

  /**
   * Archives a note or brings it back (owner's request «Archivar y recuperar notas»): the same uid,
   * the same text, the same creation; only `archivedAt` changes. Idempotent (archiving twice keeps the
   * first instant). Archived notes do not count toward the limit of active notes.
   */
  async setArchived(userId: number, uid: string, archived: boolean): Promise<NoteInfo> {
    return withAccount(this.db, userId, null, async (trx) => {
      const row = await trx.selectFrom('notes').selectAll().where('user_id', '=', userId).where('uid', '=', uid).forUpdate().executeTakeFirst();
      if (!row) throw missing();
      if (archived === !!row.archived_at) return info(row);
      if (!archived) {
        const active = await trx.selectFrom('notes').select((eb) => eb.fn.countAll<number>().as('n')).where('user_id', '=', userId).where('archived_at', 'is', null).executeTakeFirst();
        if (Number(active?.n ?? 0) >= NOTES.maxPerUser) throw conflict('note-limit', 'Too many notes', { params: { max: NOTES.maxPerUser } });
      }
      const archivedAt = archived ? nowIso() : null;
      await trx.updateTable('notes').set({ archived_at: archivedAt }).where('uid', '=', uid).execute();
      return info({ ...row, archived_at: archivedAt });
    });
  }

  async create(userId: number, input: Record<string, unknown>): Promise<NoteInfo> {
    const body = bodyOf(input['body']);
    return withAccount(this.db, userId, null, async (trx) => {
      const stats = await trx
        .selectFrom('notes')
        .select((eb) => [eb.fn.count<number>('archived_at').as('archived'), eb.fn.countAll<number>().as('n'), eb.fn.max<number>('position').as('top')])
        .where('user_id', '=', userId)
        .executeTakeFirst();
      // v0.8.3: archived notes are kept apart and do not count toward the limit of active notes
      if (Number(stats?.n ?? 0) - Number(stats?.archived ?? 0) >= NOTES.maxPerUser) throw conflict('note-limit', 'Too many notes', { params: { max: NOTES.maxPerUser } });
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
