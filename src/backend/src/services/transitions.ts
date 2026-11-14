import { previewTimerAction, previewTransition, validateTransitionCommit, type BrokenRule, type CompiledPlan, type TransitionAuditInfo, type TransitionCommitRequest, type TransitionCommitResponse, type TransitionPreview, type TransitionPreviewInfo, type TransitionPreviewResponse } from '@plan/core';
import type { Selectable, Transaction } from 'kysely';
import type { Db } from '../db/connection.ts';
import { keepOpResult, opScope } from '../db/opScope.ts';
import type { Database } from '../db/schema.ts';
import { nowIso, withAccount, type Q } from '../db/util.ts';
import type { Deadline } from './ack.ts';
import type { Actor, Audit } from './audit.ts';
import { appendChange, headOf } from './changes.ts';
import { AppError, conflict, notFound, unprocessable } from './errors.ts';
import type { Plans } from './plans.ts';

/**
 * Forced states and timer actions (AP2_FORZAR_ESTADO, AP2_TIMERS_FORZAR, AP2_CANCELAR_NODO).
 *
 * Preview and commit are separate commands. The preview evaluates the plan at its current revision
 * and returns the rules the change breaks, which of them can be confirmed, the effects and a digest.
 * The commit runs `validateTransitionCommit` again INSIDE the write transaction (under the account's
 * lock, so with the revision it holds): it is applied only when the confirmed exceptions cover the
 * rules broken now and the digest is the same; otherwise nothing changes and the answer asks to review
 * it again (409 transition-reconfirm), or says it can never be forced (409 transition-forbidden). Every
 * applied commit writes an audit row in the same commit: actor, rules, reason, effective instant,
 * transition and revision.
 */

const toUids = (plan: CompiledPlan, keys: readonly string[]): string[] => keys.map((k) => plan.nodes[k]?.uid ?? k);

/** The core preview with uids instead of keys */
export function describePreview(plan: CompiledPlan, p: TransitionPreview): TransitionPreviewInfo {
  return {
    nodeId: plan.nodes[p.nodeId]?.uid ?? p.nodeId,
    from: p.from,
    to: p.to,
    allowed: p.allowed,
    normal: p.normal,
    brokenRules: [...p.brokenRules],
    exceptionsNeeded: [...p.exceptionsNeeded],
    forbidden: [...p.forbidden],
    effects: {
      nowAvailable: toUids(plan, p.effects.nowAvailable),
      nowWaiting: toUids(plan, p.effects.nowWaiting),
      nowExcluded: toUids(plan, p.effects.nowExcluded),
      nowFailed: toUids(plan, p.effects.nowFailed),
      stillOpen: toUids(plan, p.effects.stillOpen),
      datesChanged: toUids(plan, p.effects.datesChanged),
    },
    explanation: p.explanation,
    digest: p.digest,
  };
}


type AuditRow = Selectable<Database['state_audit']>;

function auditInfo(r: AuditRow): TransitionAuditInfo {
  let rules: string[] = [];
  try {
    const v: unknown = JSON.parse(r.rules);
    if (Array.isArray(v)) rules = v.filter((x): x is string => typeof x === 'string');
  } catch {
    /* an unreadable list is shown empty */
  }
  return { id: Number(r.id), nodeId: r.node_uid, actor: r.actor, from: r.from_state, to: r.to_state, rules, reason: r.reason, effectiveAt: r.effective_at, createdAt: r.created_at, kind: r.kind as TransitionAuditInfo['kind'] };
}

/** Writes one audit row (inside the transaction of the change it describes) */
export async function writeStateAudit(
  trx: Transaction<Database>,
  entry: { userId: number; nodeUid: string; kind: TransitionAuditInfo['kind']; actor: string; from: string; to: string; rules: readonly string[]; reason: string | null; effectiveAt: string; rev: number },
): Promise<TransitionAuditInfo> {
  const createdAt = nowIso();
  const values = {
    user_id: entry.userId,
    node_uid: entry.nodeUid,
    kind: entry.kind,
    actor: entry.actor.slice(0, 255),
    op_id: opScope.getStore()?.opId ?? null,
    from_state: entry.from,
    to_state: entry.to,
    rules: JSON.stringify(entry.rules),
    reason: entry.reason,
    effective_at: entry.effectiveAt,
    rev: entry.rev,
    created_at: createdAt,
  };
  const r = await trx.insertInto('state_audit').values(values).returning('id').executeTakeFirstOrThrow();
  return auditInfo({ ...values, id: Number(r.id) });
}

export class Transitions {
  constructor(
    private readonly db: Db,
    private readonly plans: Plans,
    private readonly audit: Audit,
  ) {}

  private previewFor(plan: CompiledPlan, byKey: Parameters<typeof previewTransition>[1], linesByKey: Parameters<typeof previewTransition>[4], key: string, req: TransitionCommitRequest, now: Date): TransitionPreview {
    if (req.timer) return previewTimerAction(plan, byKey, now, key, req.timer, linesByKey);
    return previewTransition(plan, byKey, now, { nodeId: key, to: req.to ?? 'pending', ...(req.at ? { at: req.at } : {}), reason: req.reason ?? null }, linesByKey);
  }

  async preview(userId: number, req: TransitionCommitRequest): Promise<TransitionPreviewResponse> {
    return this.db.kysely.transaction().execute(async (trx) => {
      const ctx = await this.plans.progressContext(trx, userId);
      const key = ctx.plan.uidToId[req.nodeId];
      if (!key) throw notFound('step-not-found', 'The step does not exist (any more)');
      const p = this.previewFor(ctx.plan, ctx.byKey, ctx.linesByKey, key, req, new Date());
      return { preview: describePreview(ctx.plan, p), rev: ctx.c.rev, version: ctx.states[req.nodeId]?.version ?? 0 };
    });
  }

  async commit(user: Actor & { id: number }, req: TransitionCommitRequest, deadline: Deadline, ip: string): Promise<TransitionCommitResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const ctx = await this.plans.progressContext(trx, user.id);
      const key = ctx.plan.uidToId[req.nodeId];
      if (!key) throw notFound('step-not-found', 'The step does not exist (any more)');
      const current = ctx.states[req.nodeId];
      if (req.version !== undefined && (current?.version ?? 0) !== req.version) throw conflict('state-conflict', 'The step changed on another device: reload it');
      const now = new Date();
      // The same request as the preview, re-evaluated on the revision this transaction holds
      const asked = this.previewFor(ctx.plan, ctx.byKey, ctx.linesByKey, key, req, now);
      const check = validateTransitionCommit(ctx.plan, ctx.byKey, now, { nodeId: key, to: asked.to, ...(req.at ? { at: req.at } : {}), reason: req.reason ?? null, confirmed: req.confirmed as BrokenRule[], digest: req.digest }, ctx.linesByKey);
      if (!check.ok) {
        const p = describePreview(ctx.plan, check.preview);
        if (check.code === 'not-allowed') throw unprocessable('transition-not-allowed', 'That state does not exist for this kind of step', { params: { to: p.to } });
        if (check.code === 'forbidden') throw conflict('transition-forbidden', 'This state cannot be forced: resolve its origin first', { params: { rules: p.forbidden.join(','), digest: p.digest } });
        throw conflict('transition-reconfirm', 'The situation changed since the preview: review it again', { params: { rules: p.exceptionsNeeded.join(','), digest: p.digest } });
      }
      const records = check.ops.length ? await this.plans.writeRecords(trx, user.id, ctx.plan, ctx.states, ctx.byKey, check.ops, now, null) : {};
      await this.plans.runWriteHooks({ trx, userId: user.id, rev: ctx.c.rev, reason: 'state', plan: ctx.plan, def: ctx.c.def, touched: Object.keys(records) });
      const audit = await writeStateAudit(trx, {
        userId: user.id,
        nodeUid: req.nodeId,
        kind: req.timer ? 'timer-action' : 'transition',
        actor: user.username,
        from: check.preview.from,
        to: check.preview.to,
        rules: check.preview.exceptionsNeeded,
        reason: req.reason ?? null,
        effectiveAt: req.at ?? now.toISOString(),
        rev: ctx.c.rev,
      });
      const head = Object.keys(records).length ? await appendChange(trx, user.id, { kind: 'state', records }, Object.keys(records)) : await headOf(trx, user.id);
      deadline.check();
      const answer: TransitionCommitResponse = { ...head, records, preview: describePreview(ctx.plan, check.preview), audit };
      await keepOpResult(trx, user.id, answer);
      return answer;
    });
    await this.audit.log(user, out.audit.rules.length ? 'step-forced' : `step-${out.preview.to}`, `${out.preview.from} → ${out.preview.to}${out.audit.rules.length ? ` (${out.audit.rules.join(', ')})` : ''}`.slice(0, 200), ip);
    return out;
  }

  /** The audit of one step, newest first */
  async history(q: Q, userId: number, nodeUid: string, limit = 100): Promise<TransitionAuditInfo[]> {
    const rows = await q.selectFrom('state_audit').selectAll().where('user_id', '=', userId).where('node_uid', '=', nodeUid).orderBy('id', 'desc').limit(limit).execute();
    return rows.map((r) => auditInfo({ ...r, id: Number(r.id) }));
  }
}

export type { AppError };
