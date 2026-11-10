import { ASSISTANT_DRAFT, FALLBACK_LOCALE } from '@plan/config';
import { isUid, newUid, type AssistantDraft } from '@plan/core';
import { minimalDocument, renderYaml, isoDay } from '@plan/core/file';
import type { Readable } from 'node:stream';
import type { Db } from '../db/connection.ts';
import { withAccount, type Q } from '../db/util.ts';
import { buildAssistantDocxStream, STAMP_PATTERN, type AssistantMode } from '../docs/assistant.ts';
import type { UserRow } from './accounts.ts';
import { badRequest, conflict, invalidBody } from './errors.ts';
import { offlineConflict, verifyOfflineWrite } from './offline.ts';
import type { Plans } from './plans.ts';

const APP_NAME = 'Action Plan';

const emptyDraft: AssistantDraft = { revision: null, request: '', structure: '' };

function draftMode(input: unknown): AssistantMode {
  if (input !== 'create' && input !== 'update') throw invalidBody('mode');
  return input;
}

function draftText(body: Record<string, unknown>, field: 'request' | 'structure', max: number): string {
  const text = body[field] ?? '';
  if (typeof text !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text)) throw invalidBody(field);
  if (text.length > max && [...text].length > max) throw badRequest('invalid-body', `The ${field} is too long`, { params: { field, max } });
  return text;
}

/**
 * Documents for assistants, built from what the person wrote: «create» (a new plan from scratch)
 * or «update» (changes to the current plan, which goes inside the document), in the language the
 * person works in.
 */
export class Docs {
  constructor(
    private readonly plans: Plans,
    private readonly limits: { maxSteps: number; maxUploadBytes: number },
    private readonly db: Db,
    private readonly secret: string,
  ) {}

  private async draftPlan(q: Q, userId: number, mode: AssistantMode, planUid: unknown) {
    const plan = await q.selectFrom('plans').select(['uid', 'epoch', 'seq', 'seq_hash']).where('user_id', '=', userId).executeTakeFirst();
    if (!plan || (mode === 'update' && plan.uid !== planUid)) throw conflict('plan-conflict', 'The draft belongs to a different plan');
    return { plan, scope: mode === 'create' ? 'create' : plan.uid };
  }

  private async readDraft(q: Q, userId: number, scope: string): Promise<AssistantDraft> {
    return await q.selectFrom('assistant_drafts').select(['revision', 'request', 'structure']).where('user_id', '=', userId).where('scope', '=', scope).executeTakeFirst() ?? emptyDraft;
  }

  async draft(userId: number, query: Record<string, unknown>): Promise<AssistantDraft> {
    return this.db.kysely.transaction().setIsolationLevel('repeatable read').execute(async (q) => {
      const { scope } = await this.draftPlan(q, userId, draftMode(query.mode), query.planUid);
      return this.readDraft(q, userId, scope);
    });
  }

  async saveDraft(userId: number, body: Record<string, unknown>): Promise<AssistantDraft> {
    const mode = draftMode(body.mode);
    const revision = body.revision;
    if (revision !== null && !isUid(revision)) throw invalidBody('revision');
    const request = draftText(body, 'request', ASSISTANT_DRAFT.requestChars);
    const structure = mode === 'update' ? draftText(body, 'structure', ASSISTANT_DRAFT.structureChars) : '';
    return withAccount(this.db, userId, null, async (q) => {
      const { plan, scope } = await this.draftPlan(q, userId, mode, body.planUid);
      const current = await this.readDraft(q, userId, scope);
      if (current.request === request && current.structure === structure) return current;
      if (body.offline !== undefined) {
        const base = await verifyOfflineWrite(q, this.secret, userId, plan.uid, plan.epoch, body.offline);
        if (base.seq !== Number(plan.seq) || base.hash !== plan.seq_hash) throw offlineConflict();
      }
      if (revision !== current.revision) throw conflict('state-conflict', 'A newer assistant draft exists');
      const next = { revision: newUid(), request, structure };
      await q.insertInto('assistant_drafts').values({ ...next, user_id: userId, scope })
        .onConflict((oc) => oc.columns(['user_id', 'scope']).doUpdateSet(next)).execute();
      return next;
    });
  }

  async assistant(user: UserRow, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ data: Readable; fileName: string }> {
    const mode = draftMode(body.mode);
    const request = draftText(body, 'request', ASSISTANT_DRAFT.requestChars);
    // Editing only: the changes to the structure (C.2, optional)
    const structure = mode === 'update' ? draftText(body, 'structure', ASSISTANT_DRAFT.structureChars) : '';
    const stamp = typeof body['stamp'] === 'string' && STAMP_PATTERN.test(body['stamp']) ? body['stamp'] : undefined;
    const locale = user.locale ?? FALLBACK_LOCALE;
    const c = await this.plans.current(user.id);
    const today = isoDay(new Date());
    let yaml: string;
    if (mode === 'update') yaml = await this.plans.yaml(user.id);
    else {
      const doc = minimalDocument(c.doc.plan.title);
      doc.plan.uid = c.doc.plan.uid;
      yaml = renderYaml(doc);
    }
    const data = await buildAssistantDocxStream({ mode: mode as AssistantMode, locale, request, structure, stamp, yaml, today, planTitle: c.doc.plan.title, appName: APP_NAME, maxSteps: this.limits.maxSteps, maxBytes: this.limits.maxUploadBytes }, signal);
    return { data, fileName: `assistant-${mode}-${today}.docx` };
  }
}
