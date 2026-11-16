import { PLATFORM } from '@plan/config';
import type { DraftInfo } from '@plan/core';
import { cleanNoteText } from '@plan/core/policy';
import type { Selectable } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { nowIso } from '../db/util.ts';
import { AppError, conflict, invalidBody } from './errors.ts';
import type { Plans } from './plans.ts';

/**
 * Drafts of the request for the assistant document (REQ_DOC_DRAFTS): the literal text a person
 * writes, per account + flow (create · update) and, for an update, per plan. Every save raises the
 * revision; a save based on an older revision than the stored one is refused (409 draft-conflict with
 * the stored revision), so a late answer or another device never overwrites a newer text in silence.
 * The draft is independent of generating or downloading the Word and is restored when the flow opens.
 * An «update» draft names the plan it was written for: when the account's plan was replaced since
 * (another device, an upload), the save is refused (409 draft-plan-changed) instead of filing that
 * text under the new plan. Every draft may name the account that wrote it: when another account is
 * signed in now (a device that changed accounts while the text waited), the save is refused (409
 * draft-account-changed). The account of the session decides where a draft goes; the one named in
 * the body is only compared with it.
 */

export type DraftFlow = DraftInfo['flow'];
type Row = Selectable<Database['assistant_drafts']>;

const info = (r: Row): DraftInfo => ({ flow: r.flow === 'update' ? 'update' : 'create', planUid: r.plan_uid || null, text: r.text, revision: Number(r.revision), updatedAt: r.updated_at });

export const isDraftFlow = (v: string): v is DraftFlow => v === 'create' || v === 'update';

export class Drafts {
  constructor(
    private readonly db: Db,
    private readonly plans: Plans,
  ) {}

  /** The plan an «update» draft belongs to (the account's current plan); '' for «create» */
  private async planKey(userId: number, flow: DraftFlow): Promise<string> {
    if (flow === 'create') return '';
    return (await this.plans.current(userId)).doc.plan.uid;
  }

  async get(userId: number, flow: DraftFlow): Promise<DraftInfo | null> {
    const planUid = await this.planKey(userId, flow);
    const r = await this.db.kysely.selectFrom('assistant_drafts').selectAll().where('user_id', '=', userId).where('flow', '=', flow).where('plan_uid', '=', planUid).executeTakeFirst();
    return r ? info(r) : null;
  }

  async save(userId: number, flow: DraftFlow, body: Record<string, unknown>, accountUid: string | null = null): Promise<DraftInfo> {
    const writer = body['accountUid'];
    if (writer !== null && writer !== undefined && typeof writer !== 'string') throw invalidBody('accountUid');
    if (typeof writer === 'string' && writer !== '' && writer !== accountUid) throw conflict('draft-account-changed', 'This draft was written by another account: it was not saved for the one signed in');
    if (typeof body['text'] !== 'string') throw invalidBody('text');
    const text = cleanNoteText(body['text']);
    if ([...text].length > PLATFORM.drafts.textMax) throw new AppError(413, 'invalid-body', 'The draft is too long', { params: { field: 'text', max: PLATFORM.drafts.textMax } });
    const base = body['baseRevision'];
    if (base !== null && base !== undefined && (typeof base !== 'number' || !Number.isInteger(base) || base < 0)) throw invalidBody('baseRevision');
    const baseRevision = typeof base === 'number' ? base : null;
    const asked = body['planUid'];
    if (asked !== null && asked !== undefined && typeof asked !== 'string') throw invalidBody('planUid');
    const planUid = await this.planKey(userId, flow);
    if (flow === 'update' && typeof asked === 'string' && asked !== '' && asked !== planUid) throw conflict('draft-plan-changed', 'The plan was replaced after this draft was written', { params: { planUid } });
    return this.db.kysely.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('assistant_drafts').selectAll().where('user_id', '=', userId).where('flow', '=', flow).where('plan_uid', '=', planUid).forUpdate().executeTakeFirst();
      const now = nowIso();
      if (!row) {
        // A draft that existed on the client (base > 0) but not here was saved for another plan or erased: kept as new
        const values = { user_id: userId, flow, plan_uid: planUid, text, revision: 1, created_at: now, updated_at: now };
        const ins = await trx.insertInto('assistant_drafts').values(values).onConflict((oc) => oc.columns(['user_id', 'flow', 'plan_uid']).doNothing()).executeTakeFirst();
        if (Number(ins.numInsertedOrUpdatedRows ?? 0n) === 0) throw conflict('draft-conflict', 'The draft was saved elsewhere meanwhile', { params: { revision: 1 } });
        return info(values);
      }
      const current = Number(row.revision);
      if (baseRevision !== current) {
        // The same text again is not a conflict (a retry whose answer was lost)
        if (row.text === text) return info(row);
        throw conflict('draft-conflict', 'The draft was saved elsewhere with a newer version', { params: { revision: current, updatedAt: row.updated_at } });
      }
      if (row.text === text) return info(row);
      const updated = now > row.updated_at ? now : new Date(Date.parse(row.updated_at) + 1).toISOString();
      await trx.updateTable('assistant_drafts').set({ text, revision: current + 1, updated_at: updated }).where('user_id', '=', userId).where('flow', '=', flow).where('plan_uid', '=', planUid).execute();
      return info({ ...row, text, revision: current + 1, updated_at: updated });
    });
  }
}
