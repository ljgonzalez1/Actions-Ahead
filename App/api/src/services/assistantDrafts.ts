import { assistantTextFits, cleanAssistantRequest } from '@plan/core/policy';
import { ASSISTANT_TEXT_LIMITS, UID_PATTERN } from '@plan/config';
import type { AssistantDraft } from '@plan/core';
import type { Db } from '../db/connection.ts';
import { nowIso, withAccount, type Q } from '../db/util.ts';
import { badRequest, conflict } from './errors.ts';

/** Account-scoped assistant requests, kept apart from the plan and its snapshots. */
type DraftMode = AssistantDraft['mode'];

/** Preserve the literal request, including significant whitespace, while removing unsafe controls. */
function textOf(input: unknown, max: number, field: string): string {
  if (typeof input !== 'string') throw badRequest('invalid-body', `Invalid assistant draft ${field}`, { params: { field } });
  const safe = cleanAssistantRequest(input);
  if (!assistantTextFits(safe, max)) throw badRequest('invalid-body', `Too many characters in ${field}`, { params: { field, max } });
  return safe;
}

function scope(mode: unknown, planUid: unknown): { mode: DraftMode; planUid: string } {
  if (mode === 'create' && (planUid === undefined || planUid === '')) return { mode, planUid: '' };
  if (mode === 'update' && typeof planUid === 'string' && UID_PATTERN.test(planUid)) return { mode, planUid };
  throw badRequest('invalid-body', 'Invalid assistant draft scope', { params: { field: 'mode or planUid' } });
}

export class AssistantDrafts {
  constructor(private readonly db: Db) {}

  private async getIn(q: Q, userId: number, mode: DraftMode, planUid: string): Promise<AssistantDraft> {
    if (mode === 'update') {
      const plan = await q.selectFrom('plans').select('uid').where('user_id', '=', userId).executeTakeFirst();
      if (!plan || plan.uid !== planUid) throw conflict('plan-conflict', 'The plan was replaced: review the draft against the current plan');
    }
    const row = await q.selectFrom('assistant_drafts').selectAll().where('user_id', '=', userId).where('plan_uid', '=', planUid).where('mode', '=', mode).executeTakeFirst();
    return { mode, planUid, request: row?.request ?? '', structure: row?.structure ?? '', revision: Number(row?.revision ?? 0), updatedAt: row?.updated_at ?? null };
  }

  async read(userId: number, query: Record<string, unknown>): Promise<AssistantDraft> {
    const { mode, planUid } = scope(query['mode'], query['planUid']);
    return this.getIn(this.db.kysely, userId, mode, planUid);
  }

  async save(userId: number, input: Record<string, unknown>): Promise<AssistantDraft> {
    const { mode, planUid } = scope(input['mode'], input['planUid']);
    const request = textOf(input['request'], ASSISTANT_TEXT_LIMITS.request, 'request');
    const structure = textOf(input['structure'], ASSISTANT_TEXT_LIMITS.structure, 'structure');
    if (mode === 'create' && structure) throw badRequest('invalid-body', 'Creation drafts cannot have structural edits');
    const baseVersion = input['baseVersion'];
    if (typeof baseVersion !== 'number' || !Number.isSafeInteger(baseVersion) || baseVersion < 0) throw badRequest('invalid-body', 'Invalid draft revision');
    return withAccount(this.db, userId, null, async (trx) => {
      const current = await this.getIn(trx, userId, mode, planUid);
      if (current.request === request && current.structure === structure) return current;
      if (current.revision !== baseVersion) throw conflict('draft-changed', 'The assistant request was changed by another device', { params: { revision: current.revision } });
      const nextVersion = current.revision + 1;
      const updatedAt = nowIso();
      if (current.revision === 0) {
        await trx.insertInto('assistant_drafts').values({ user_id: userId, plan_uid: planUid, mode, request, structure, revision: nextVersion, updated_at: updatedAt }).execute();
      } else {
        await trx.updateTable('assistant_drafts').set({ request, structure, revision: nextVersion, updated_at: updatedAt }).where('user_id', '=', userId).where('plan_uid', '=', planUid).where('mode', '=', mode).execute();
      }
      return { mode, planUid, request, structure, revision: nextVersion, updatedAt };
    });
  }
}
