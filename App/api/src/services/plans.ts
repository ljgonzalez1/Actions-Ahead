import { issueOfflineAnchor, offlineConflict, registerOfflineDevice, verifyOfflineWrite } from './offline.ts';
import { PLAN_LIMITS, REMOVE_LINES_CONFIRMATION, REPLACE_CONFIRMATIONS, SERVER, TAB_ICONS, TAB_LIMITS, UID_PATTERN } from '@plan/config';
import type {
  BackupInfo,
  CorrectionPreview,
  CorrectionRequest,
  CorrectionResponse,
  EditResponse,
  Head,
  IntentRequest,
  IntentResponse,
  PlanChangeResponse,
  PlanResponse,
  StepAttempts,
  TabInfo,
  TabsResponse,
  UploadChangeDetail,
  UploadChangePage,
  UploadIntent,
  UploadPreviewResponse,
} from '@plan/core';
import { assertFunds, assertMetricsRecord, type MetricsRecord } from '@plan/core';
import { applyDecisionFields, applyOps, blockingIssues, checklistLeaves, evaluatePlan, hasConfirmedDecision, newUid, planIntent, previewCorrection, sameConfirmedOptions, summarizeChanges, type CompiledPlan, type DeclaredState, type DecisionState, type Issue, type LineState, type NodeRecord, type PlanDefinition, type StateExceptions, type StateExceptionRule } from '@plan/core';
import { canRebaseOfflineEdits, checkEditOps, isOfflineEdit, planEdit, type EditOp } from '@plan/core/edit';
import { compareUpload, loadPlanDocument, loadPlanParts, renderYaml, sanitizeId, splitDocument, stepUidsOf, type LoadResult, type PlanDocument, type TabDoc } from '@plan/core/file';
import { readPrivateBackup, renderPrivateBackup, restorePrivateBackup } from './privatePlan.ts';
import { selectionComponents } from './selectionWork.ts';
import { readPrivateBackup, renderPrivateBackup, restorePrivateBackup } from './privatePlan.ts';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { getSetting, nowIso, parseJson, sameSecret, sha256, toBool, withAccount, type Q } from '../db/util.ts';
import type { UploadFiles } from '../http/input.ts';
import type { Deadline } from './ack.ts';
import type { Actor, Audit } from './audit.ts';
import type { Attachments, Owner, OwnerLookup } from './attachments/service.ts';
import type { BackupFiles } from './backups.ts';
import { appendChange, headOf, touchedSince } from './changes.ts';
import { issueOfflineAnchor, verifyOfflineWrite } from './offline.ts';
import { AppError, badRequest, conflict, notFound, unprocessable } from './errors.ts';

/**
 * The plan of every account and everything around it: progress, view state of the lines, tabs,
 * edits, uploads (preview and apply), the backup of the replaced plan and the YAML download.
 *
 * Every change runs inside the account's lock (withAccount), checks the acknowledgement deadline
 * before committing, and appends its change to the account's log for the other devices.
 */

type Record2 = NodeRecord & { version: number };

interface Compiled {
  rev: number;
  hash: string;
  doc: PlanDocument;
  load: LoadResult;
  plan: CompiledPlan | null;
  def: PlanDefinition | null;
  steps: Set<string>;
}

/** Compiled plans kept in memory per instance (by account and revision) */
const CACHE_MAX = 50;
const PREVIEW_PAGE_SIZE = 40;
const PREVIEW_WRITE_BATCH = 32;
const PREVIEW_CANDIDATE = -1;
const CORRECTION_VALID_MS = 5 * 60_000;
const CORRECTION_EFFECTS_SHOWN = 20;

interface UploadCandidate {
  document: PlanDocument;
  intent: UploadIntent;
  mode: LoadResult['mode'];
  removedLines: number;
  privateBackup?: unknown;
  now: number;
}

const invalidPreview = () => badRequest('upload-token', 'The preview expired or the plan changed: preview the file again');

const conflictError = (rev: number) => conflict('plan-conflict', 'The plan changed on another device: reload it', { params: { rev } });

export class Plans implements OwnerLookup {
  private cache = new Map<number, Compiled>();
  attachments!: Attachments;

  constructor(
    private readonly cfg: ServerConfig,
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly backups: BackupFiles,
    private readonly secret: string,
  ) {}

  /** The account lock protects XOR acquisition from concurrent requests and replica races.
   * It also prevents imports and edits from silently creating a second occupant.
   */
  private assertXorCapacity(plan: CompiledPlan, states: Record<string, Record2>): void {
    const byKey: Record<string, NodeRecord> = {};
    for (const [uid, record] of Object.entries(states)) {
      const id = plan.uidToId[uid];
      if (id) byKey[id] = record;
    }
    const conflicts = evaluatePlan(plan, byKey, new Date()).xorConflicts;
    const clash = Object.entries(conflicts)[0];
    if (clash) throw conflict('state-conflict', `Exclusive group ${clash[0]} has multiple active occupants: ${clash[1].join(', ')}`);
  }

  /** Every balance and every payment is checked under withAccount's PostgreSQL lock. */
  private assertMoneyCapacity(plan: CompiledPlan, states: Record<string, Record2> | Record<string, NodeRecord>): void {
    const byKey: Record<string, NodeRecord> = {};
    for (const [uid, rec] of Object.entries(states)) {
      const key = plan.uidToId[uid];
      if (key) byKey[key] = rec;
    }
    try {
      for (const [id, rec] of Object.entries(byKey)) if (rec.metrics) assertMetricsRecord(plan.nodes[id] ?? {}, rec.metrics, plan.funds ?? []);
      assertFunds(plan.funds ?? [], plan.nodes, byKey);
    }
    catch (e) { throw conflict('state-conflict', (e as Error).message); }
  }

  /* ───────── reading ───────── */

  private async planRow(q: Q, userId: number) {
    const r = await q.selectFrom('plans').selectAll().where('user_id', '=', userId).executeTakeFirst();
    if (!r) throw notFound('not-found', 'This account has no plan');
    return { ...r, rev: Number(r.rev), doc: parseJson<PlanDocument | null>(r.document, null) };
  }

  /** Document, definition and compiled plan of the current revision (cached) */
  async compiled(q: Q, userId: number): Promise<Compiled> {
    const row = await this.planRow(q, userId);
    const hit = this.cache.get(userId);
    if (hit && hit.rev === row.rev && hit.hash === row.hash) return hit;
    // A stored plan is always read (even if PLAN_STEPS_MAX was lowered later): only new changes are limited
    const load = loadPlanDocument(row.doc ?? {}, { now: new Date(), maxSteps: Number.POSITIVE_INFINITY });
    const doc = (load.document ?? row.doc) as PlanDocument;
    const c: Compiled = { rev: row.rev, hash: row.hash, doc, load, plan: load.plan, def: load.definition, steps: load.definition ? stepUidsOf(load.definition) : new Set() };
    this.cache.set(userId, c);
    if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value as number);
    return c;
  }

  /** Reject cardinality downgrades that would silently lose confirmed routes.
   * This check runs during preview and again under the account's write lock on apply.
   */
  private ensureDecisionCardinality(previous: PlanDefinition | null, next: PlanDefinition, states: Record<string, Record2>, declared: Record<string, DeclaredState>): void {
    for (const candidate of next.tasks) {
      if (candidate.kind !== 'decision' || candidate.selection !== 'single') continue;
      const old = previous?.tasks.find((task) => task.uid === candidate.uid);
      if (old?.kind !== 'decision' || old.selection !== 'multiple') continue;
      const record = states[candidate.uid];
      const existing = record?.choices ?? (record?.choice ? (old.options ?? []).filter((option) => option.label === record.choice).map((option) => option.uid) : []);
      if (existing.length <= 1) continue;
      const requested = declared[candidate.uid];
      if (requested?.choice === undefined && requested?.choices === undefined)
        throw conflict('state-conflict', 'Multiple routes are selected: resolve the decision before reducing it to single-choice');
      const resolved = requested.choices ?? (requested.choice ? [requested.choice] : []);
      if (resolved.length > 1) throw conflict('state-conflict', 'A single-choice decision cannot retain multiple selected routes');
    }
  }

  /** Compiled plan of an account (outside any transaction) */
  current(userId: number): Promise<Compiled> {
    return this.compiled(this.db.kysely, userId);
  }

  async hasOwner(q: Q, userId: number, owner: Owner): Promise<boolean> {
    const c = await this.compiled(q, userId);
    return owner.kind === 'line' ? c.doc.lines.some((l) => l.uid === owner.uid) : c.steps.has(owner.uid);
  }

  async states(q: Q, userId: number): Promise<Record<string, Record2>> {
    const rows = await q.selectFrom('node_state').selectAll().where('user_id', '=', userId).execute();
    const out: Record<string, Record2> = {};
    for (const r of rows)
      out[r.node_uid] = {
        checked: toBool(r.checked),
        ...(r.phase === 'doing' || r.phase === 'cancelled' ? { phase: r.phase } : {}),
        choice: r.choice,
        ...(r.choices !== null ? { choices: parseJson<string[]>(r.choices, []).filter((v) => typeof v === 'string') } : {}),
        ...(r.discarded !== null ? { discarded: parseJson<string[]>(r.discarded, []).filter((v) => typeof v === 'string') } : {}),
        value: r.value,
        iteration: r.iteration,
        doneAt: r.done_at,
        ...(r.started_at ? { startedAt: r.started_at } : {}),
        failedAck: r.failed_ack,
        updatedAt: r.updated_at,
        version: Number(r.version ?? 1),
        ...(r.checklist ? { checklist: parseJson<string[]>(r.checklist, []).filter((x) => typeof x === 'string') } : {}),
        ...(r.metrics ? { metrics: parseJson<MetricsRecord>(r.metrics, {}) } : {}),
      };
    return out;
  }

  async lineStates(q: Q, userId: number): Promise<Record<string, LineState & { version: number }>> {
    const rows = await q.selectFrom('line_state').selectAll().where('user_id', '=', userId).execute();
    const out: Record<string, LineState & { version: number }> = {};
    for (const r of rows) out[r.line_uid] = { collapsed: toBool(r.collapsed), updatedAt: r.updated_at, version: Number(r.version ?? 1) };
    return out;
  }

  async tabs(q: Q, userId: number): Promise<{ tabs: TabInfo[]; lineTabs: Record<string, string[]> }> {
    const rows = await q.selectFrom('tabs').selectAll().where('user_id', '=', userId).orderBy('position').orderBy('tab_key').execute();
    const links = await q.selectFrom('tab_lines').select(['tab_uid', 'line_uid']).where('user_id', '=', userId).execute();
    const lineTabs: Record<string, string[]> = {};
    for (const l of links) (lineTabs[l.line_uid] ??= []).push(l.tab_uid);
    return { tabs: rows.map((r) => ({ uid: r.uid, key: r.tab_key, name: r.name, icon: r.icon, color: r.color, position: r.position })), lineTabs };
  }

  async backupInfo(q: Q, userId: number): Promise<BackupInfo | null> {
    const b = await q.selectFrom('plan_backups').select(['reason', 'title', 'created_at']).where('user_id', '=', userId).executeTakeFirst();
    return b ? { reason: b.reason === 'restore' ? 'restore' : 'upload', title: b.title, createdAt: b.created_at } : null;
  }

  async snapshot(userId: number, device?: unknown): Promise<PlanResponse> {
    return this.db.kysely.transaction().setIsolationLevel('repeatable read').execute(async (q) => {
      const row = await this.planRow(q, userId);
      const c = await this.compiled(q, userId);
      const [nodes, lines, tabs, attachments, storage, backup, head] = await Promise.all([
        this.states(q, userId),
        this.lineStates(q, userId),
        this.tabs(q, userId),
        this.attachments.list(q, userId),
        this.attachments.usage(q, userId),
        this.backupInfo(q, userId),
        headOf(q, userId),
      ]);
      return {
        document: c.doc,
        rev: row.rev,
        hash: row.hash,
        updatedAt: row.updated_at,
        nodes,
        lines,
        tabs: tabs.tabs,
        lineTabs: tabs.lineTabs,
        attachments,
        storage,
        backup,
        issues: c.load.issues.filter((i) => i.severity !== 'info'),
        seq: head.seq,
        seqHash: head.hash,
        offlineAnchor: await this.offlineAnchor(userId, c.doc.plan.uid, device, q),
        serverNow: Date.now(),
      };
    });
  }

  async offlineAnchor(userId: number, planUid: string, device: unknown, query: Q = this.db.kysely) {
    const epoch = (await getSetting(query, 'offline_epoch')) ?? 'initial';
    return issueOfflineAnchor(`${this.secret}:${epoch}`, userId, planUid, device);
  }

  /* ───────── writing helpers ───────── */

  private async saveDocument(trx: Transaction<Database>, userId: number, doc: PlanDocument, rev: number, epoch?: number): Promise<void> {
    const text = JSON.stringify(doc);
    const has_timers = doc.lines.some((line) => line.steps.some((step) => step.auto_complete || step.type === 'wait' && step.date));
    await trx
      .updateTable('plans')
      .set({ document: text, has_timers, hash: sha256(text).slice(0, 32), rev, ...(epoch === undefined ? {} : { epoch }), uid: doc.plan.uid, title: doc.plan.title.slice(0, 255), updated_at: nowIso() })
      .where('user_id', '=', userId)
      .execute();
  }

  /** Progress, files and tab links of steps and lines that no longer exist */
  private async cascade(trx: Transaction<Database>, userId: number, keepSteps: ReadonlySet<string>, keepLines: ReadonlySet<string>) {
    const states = await trx.selectFrom('node_state').select('node_uid').where('user_id', '=', userId).execute();
    const goneStates = states.map((s) => s.node_uid).filter((u) => !keepSteps.has(u));
    if (goneStates.length) await trx.deleteFrom('node_state').where('user_id', '=', userId).where('node_uid', 'in', goneStates).execute();
    const lineRows = await trx.selectFrom('line_state').select('line_uid').where('user_id', '=', userId).execute();
    const goneLines = lineRows.map((l) => l.line_uid).filter((u) => !keepLines.has(u));
    if (goneLines.length) await trx.deleteFrom('line_state').where('user_id', '=', userId).where('line_uid', 'in', goneLines).execute();
    const links = await trx.selectFrom('tab_lines').select('line_uid').where('user_id', '=', userId).execute();
    const goneLinks = [...new Set(links.map((l) => l.line_uid).filter((u) => !keepLines.has(u)))];
    if (goneLinks.length) await trx.deleteFrom('tab_lines').where('user_id', '=', userId).where('line_uid', 'in', goneLinks).execute();
    const orphans = await this.attachments.orphansOf(trx, userId, keepSteps, keepLines);
    const files = await this.attachments.removeRows(trx, userId, orphans.uids);
    return { files, tabsChanged: goneLinks.length > 0 };
  }

  private async appendTabs(trx: Transaction<Database>, userId: number): Promise<Head> {
    const t = await this.tabs(trx, userId);
    return appendChange(trx, userId, { kind: 'tabs', tabs: t.tabs, lineTabs: t.lineTabs });
  }

  private async appendFiles(trx: Transaction<Database>, userId: number, removed: string[]): Promise<Head> {
    return appendChange(trx, userId, { kind: 'files', added: [], removed, storage: await this.attachments.usage(trx, userId) });
  }

  /* ───────── edits ───────── */

  async edit(user: Actor & { id: number }, body: Record<string, unknown>, deadline: Deadline, ip: string): Promise<EditResponse> {
    const rev = body['rev'];
    if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0) throw badRequest('invalid-body', 'Invalid request (rev)', { params: { field: 'rev' } });
    const check = checkEditOps(body['ops']);
    if (!check.ok) throw badRequest('invalid-body', 'Invalid operations', { params: check.params });
    const ops = check.ops;
    const lineTabsIn = this.readLineTabs(body['lineTabs']);
    const offline = body['offline'];
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const row = await this.planRow(trx, user.id);
      if (!row.doc) throw conflictError(row.rev);
      let merged = false;
      if (offline !== undefined) {
        if (!isOfflineEdit(ops) || lineTabsIn) throw offlineConflict();
        const base = await verifyOfflineWrite(trx, this.secret, user.id, row.uid, row.epoch, offline);
        const log = await changesSince(this.db, user.id, base.seq, base.hash, trx);
        if (log.reset || (base.seq === log.seq && rev !== row.rev)) throw offlineConflict();
        if (base.seq !== log.seq) {
          const remote: EditOp[] = [];
          for (const item of log.changes) {
            if (item.kind !== 'plan') continue;
            if (!item.ops) throw offlineConflict();
            remote.push(...item.ops);
          }
          if (!canRebaseOfflineEdits(ops, remote)) throw offlineConflict();
          merged = true;
        }
      } else if (rev !== row.rev) {
        // Edits made on another device in between: accepted when they touched other things
        const touched = await touchedSince(trx, user.id, rev);
        const mine = touchedBy(ops);
        if (!touched || [...mine].some((u) => touched.has(u))) throw conflictError(row.rev);
        merged = true;
      }
      const before = await this.compiled(trx, user.id);
      const needsProgress = before.plan?.gates?.length || ops.some((op) =>
        op.op === 'step.update' && (op.set.gate !== undefined || op.set.options !== undefined || op.set.decision_mode !== undefined || op.set.type !== undefined)
        || op.op === 'step.create' && op.step.gate !== undefined);
      const r = planEdit(row.doc, ops, { now: new Date(), previous: before.def, maxSteps: this.cfg.maxSteps, states: needsProgress ? await this.states(trx, user.id) : undefined });
      if (!r.ok || !r.load?.document || !r.load.definition) throw unprocessable('plan-invalid', 'The change leaves the plan inconsistent', { issues: blockingIssues(r.issues).length ? r.issues : r.issues });
      if (offline !== undefined && Object.keys(r.edit.uidMap).length) throw offlineConflict();
      const doc = r.load.document;
      const currentStates = await this.states(trx, user.id);
      for (const newDecision of r.load.definition.tasks) {
        if (newDecision.kind !== 'decision' || newDecision.selection !== 'single') continue;
        const oldDecision = before.def?.tasks.find((t) => t.uid === newDecision.uid);
        if (!oldDecision || oldDecision.selection !== 'multiple') continue;
        const rec = currentStates[newDecision.uid];
        const selected = rec?.choices ?? (rec?.choice ? oldDecision.options?.filter((o) => o.label === rec.choice).map((o) => o.uid) ?? [] : []);
        if (selected.length > 1) throw conflict('state-conflict', 'Multiple options are still selected: resolve them before switching to single-choice');
      }
      if (r.load.plan) { this.assertXorCapacity(r.load.plan, currentStates); this.assertMoneyCapacity(r.load.plan, currentStates); }
      const newRev = row.rev + 1;
      await this.saveDocument(trx, user.id, doc, newRev);
      const steps = stepUidsOf(r.load.definition);
      const lines = new Set(doc.lines.map((l) => l.uid));
      const gone = await this.cascade(trx, user.id, steps, lines);
      let tabsChanged = gone.tabsChanged;
      if (lineTabsIn) {
        const valid = new Set((await this.tabs(trx, user.id)).tabs.map((t) => t.uid));
        for (const [lineUid, tabUids] of Object.entries(lineTabsIn)) {
          const real = r.edit.uidMap[lineUid] ?? lineUid;
          if (!lines.has(real)) continue;
          for (const t of tabUids.filter((u) => valid.has(u))) {
            await trx.insertInto('tab_lines').values({ user_id: user.id, tab_uid: t, line_uid: real }).execute();
            tabsChanged = true;
          }
        }
      }
      // Other devices replay the same operations (when the uids were kept); otherwise they reload
      const replay = Object.keys(r.edit.uidMap).length === 0;
      let head = await appendChange(trx, user.id, { kind: 'plan', rev: newRev, ops: replay ? ops : null, reason: 'edit' }, [...new Set([...touchedBy(ops), ...r.edit.relatedSteps])]);
      if (gone.files.uids.length) head = await this.appendFiles(trx, user.id, gone.files.uids);
      if (tabsChanged) head = await this.appendTabs(trx, user.id);
      deadline.check();
      return { head, rev: newRev, uidMap: r.edit.uidMap, issues: r.issues.filter((i) => i.severity === 'warning'), merged, objects: gone.files.objects, title: doc.plan.title };
    });
    this.cache.delete(user.id);
    await this.attachments.deleteObjects(out.objects);
    this.backups.schedule(user.id);
    await this.audit.log(user, 'plan-edit', ops.map((o) => o.op).join(', ').slice(0, 200), ip);
    return { ...out.head, rev: out.rev, uidMap: out.uidMap, issues: out.issues, merged: out.merged };
  }

  private readLineTabs(v: unknown): Record<string, string[]> | null {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('invalid-body', 'Invalid request (lineTabs)', { params: { field: 'lineTabs' } });
    const out: Record<string, string[]> = {};
    for (const [k, list] of Object.entries(v as Record<string, unknown>)) {
      if (!UID_PATTERN.test(k) || !Array.isArray(list) || list.length > TAB_LIMITS.tabs || !list.every((x) => typeof x === 'string' && UID_PATTERN.test(x)))
        throw badRequest('invalid-body', 'Invalid request (lineTabs)', { params: { field: 'lineTabs' } });
      out[k] = [...new Set(list as string[])];
    }
    return out;
  }

  /* ───────── progress ───────── */

  async intent(user: Actor & { id: number }, req: IntentRequest, deadline: Deadline, ip: string, offline?: unknown): Promise<IntentResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const c = await this.compiled(trx, user.id);
      if (!c.plan) throw unprocessable('plan-invalid', 'The plan has problems: fix them first');
      const plan = c.plan;
      const head0 = await headOf(trx, user.id);
      const epoch = (await getSetting(trx, 'offline_epoch')) ?? 'initial';
      verifyOfflineWrite(`${this.secret}:${epoch}`, user.id, c.doc.plan.uid, head0, offline);
      const uidToKey = plan.uidToId;
      const key = uidToKey[req.intent.nodeId];
      if (!key) throw notFound('step-not-found', 'The step does not exist (any more)');
      const states = await this.states(trx, user.id);
      const current = states[req.intent.nodeId];
      if ((current?.version ?? 0) !== req.version) throw conflict('state-conflict', 'The step changed on another device: reload it');
      const byKey: Record<string, NodeRecord> = {};
      for (const [uid, rec] of Object.entries(states)) {
        const k = uidToKey[uid];
        if (k) byKey[k] = rec;
      }
      const lines = await this.lineStates(trx, user.id);
      const linesByKey: Record<string, LineState> = {};
      for (const l of plan.lanes) {
        const st = lines[l.uid];
        if (st) linesByKey[l.uid] = st;
      }
      const now = new Date();
      const ev = evaluatePlan(plan, byKey, now, linesByKey);
      const intent = { ...req.intent, nodeId: key } as typeof req.intent;
      const result = planIntent(plan, ev, intent);
      // A selected route must be deselected explicitly before it can be discarded.
      // Reject atomically so HTTP clients cannot mistake an unsuccessful intent for a committed change.
      if (result.rejected && result.msg.code === 'option-selected')
        throw conflict('option-selected', 'Deselect this route before discarding it', { params: result.msg.params });
      if (result.detail) throw badRequest('invalid-body', result.detail);
      if (result.rejected || !result.ops.length)
        return { head: head0, records: {}, result, late: false };
      const late = result.msg.code === 'done-late';
      const next = applyOps(byKey, result.ops, now.toISOString());
      if (intent.type.startsWith('money.')) {
        const recordByUid: Record<string, NodeRecord> = {};
        for (const [k, r] of Object.entries(next)) if (plan.nodes[k]) recordByUid[plan.nodes[k]!.uid] = r;
        this.assertMoneyCapacity(plan, recordByUid);
      }
      const records: Record<string, Record2> = {};
      for (const op of result.ops) {
        const node = plan.nodes[op.nodeId];
        const rec = next[op.nodeId];
        if (!node || !rec) continue;
        const version = (states[node.uid]?.version ?? 0) + 1;
        records[node.uid] = { ...rec, version };
        await this.upsertState(trx, user.id, node.uid, rec, version, late && op.nodeId === key);
      }
      const node = plan.nodes[key];
      if (node?.restarts === key && (intent.type === 'retry' || (next[key]?.checked && !current?.checked))) {
        const attempt = ev.nodes[key]!.record;
        await trx.insertInto('node_attempts').values({
          user_id: user.id, node_uid: node.uid, version: req.version + 1, attempt: attempt.iteration + 1,
          started_at: attempt.startedAt ?? null, ended_at: now.toISOString(), outcome: intent.type === 'retry' ? 'retry' : 'done',
          state: JSON.stringify(intent.type === 'retry' ? attempt : next[key]),
        }).execute();
      }
      const head = await appendChange(trx, user.id, { kind: 'state', records }, Object.keys(records));
      deadline.check();
      return { head, records, result, late };
    });
    if (!out.result.rejected && out.result.ops.length) {
      this.backups.schedule(user.id);
      // Ticking the items of a checklist is not worth an entry of the log each
      if (out.result.msg.code !== 'checklist-saved') await this.audit.log(user, out.late ? 'step-done-late' : `step-${out.result.msg.code}`, String(out.result.msg.params['title'] ?? '').slice(0, 120), ip);
    }
    const r = out.result;
    return {
      ...out.head,
      records: out.records,
      msg: r.msg,
      ...(r.needsInput ? { needsInput: true } : {}),
      ...(r.needsLateConfirm ? { needsLateConfirm: true } : {}),
      ...(r.needsCorrection ? { needsCorrection: r.needsCorrection } : {}),
      ...(r.loopRestarted ? { loopRestarted: r.loopRestarted } : {}),
    };
  }

  async completeSelection(userId: number, requests: readonly IntentRequest[], deadline: Deadline): Promise<Head & { records: Record<string, Record2> }> {
    const result = await withAccount(this.db, userId, deadline.remaining(), async (trx) => {
      const c = await this.compiled(trx, userId);
      if (!c.plan) throw unprocessable('plan-invalid', 'The plan has problems');
      const plan = c.plan;
      const states = await this.states(trx, userId);
      const byKey: Record<string, NodeRecord> = {};
      for (const [uid, value] of Object.entries(states)) {
        const key = plan.uidToId[uid];
        if (key) byKey[key] = value;
      }
      const wanted = new Map(requests.map((req) => [plan.uidToId[req.intent.nodeId], req]));
      if (wanted.has(undefined) || wanted.size !== requests.length) throw badRequest('invalid-body', 'Unknown or duplicate selection');
      const now = new Date();
      const iso = now.toISOString();
      const records: Record<string, Record2> = {};
      const componentOf = selectionComponents(plan);
      const changedComponents = new Set<string>();
      // A single evaluation is reusable for independent components. If an earlier
      // completion could affect a later selection, recalculate against the current
      // transactional state rather than trusting its old availability.
      let evaluation = evaluatePlan(plan, byKey, now);
      let evaluatedNodes = plan.topo.length;
      deadline.check();
      for (const key of plan.topo) {
        const req = wanted.get(key);
        if (!req) continue;
        deadline.check();
        const component = componentOf(key);
        if (changedComponents.has(component)) {
          // Full graph evaluation can be expensive even with a tiny response.
          // Bound synchronous JS work while the account's write lock is held.
          if (evaluatedNodes + plan.topo.length > 8_000_000) throw unprocessable('selection-too-complex', 'The selection requires too much dependent work: submit smaller groups');
          evaluation = evaluatePlan(plan, byKey, now);
          evaluatedNodes += plan.topo.length;
          deadline.check();
        }
        const uid = req.intent.nodeId;
        if ((states[uid]?.version ?? 0) !== req.version || evaluation.nodes[key]?.status !== 'available') throw conflict('state-conflict', 'The selection changed or is no longer available');
        const action = planIntent(plan, evaluation, { type: 'check', nodeId: key });
        if (action.rejected || action.needsInput || action.loopRestarted || action.ops.length !== 1) throw badRequest('invalid-body', 'A selected step must be completed individually');
        const next = applyOps({ [key]: byKey[key] }, action.ops, iso)[key];
        if (!next) throw badRequest('invalid-body', 'Invalid selection');
        byKey[key] = next;
        changedComponents.add(component);
        const version = req.version + 1;
        records[uid] = { ...next, version };
        await this.upsertState(trx, userId, uid, next, version, false);
        deadline.check();
      }
      deadline.check();
      const head = await appendChange(trx, userId, { kind: 'state', records }, Object.keys(records));
      deadline.check();
      return { ...head, records };
    });
    this.backups.schedule(userId);
    return result;
  }

  private async upsertState(trx: Transaction<Database>, userId: number, nodeUid: string, rec: NodeRecord, version: number, late: boolean): Promise<void> {
    const row = {
      user_id: userId,
      node_uid: nodeUid,
      checked: rec.checked,
      phase: rec.phase ?? null,
      choice: rec.choice,
      choices: rec.choices === undefined ? null : JSON.stringify(rec.choices),
      discarded: rec.discarded === undefined ? null : JSON.stringify(rec.discarded),
      value: rec.value,
      iteration: rec.iteration,
      done_at: rec.doneAt,
      started_at: rec.startedAt ?? null,
      failed_ack: rec.failedAck,
      late,
      version,
      updated_at: rec.updatedAt ?? nowIso(),
      checklist: rec.checklist?.length ? JSON.stringify(rec.checklist) : null,
      metrics: rec.metrics ? JSON.stringify(rec.metrics) : null,
    };
    const set = { checked: row.checked, phase: row.phase, choice: row.choice, choices: row.choices, discarded: row.discarded, value: row.value, iteration: row.iteration, done_at: row.done_at, failed_ack: row.failed_ack, late: row.late, version, updated_at: row.updated_at, checklist: row.checklist, metrics: row.metrics };
    const ins = trx.insertInto('node_state').values(row);
    await ins.onConflict((oc) => oc.columns(['user_id', 'node_uid']).doUpdateSet(set)).execute();
  }

  async lineState(user: Actor & { id: number }, lineUid: string, collapsed: boolean, deadline: Deadline): Promise<Head> {
    return withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const c = await this.compiled(trx, user.id);
      if (!c.doc.lines.some((l) => l.uid === lineUid)) throw notFound();
      const prev = (await this.lineStates(trx, user.id))[lineUid];
      const version = (prev?.version ?? 0) + 1;
      const row = { user_id: user.id, line_uid: lineUid, collapsed, version, updated_at: nowIso() };
      const ins = trx.insertInto('line_state').values(row);
      await ins.onConflict((oc) => oc.columns(['user_id', 'line_uid']).doUpdateSet({ collapsed, version, updated_at: row.updated_at })).execute();
      const head = await appendChange(trx, user.id, { kind: 'lines', records: { [lineUid]: { collapsed, updatedAt: row.updated_at, version } } }, [lineUid]);
      deadline.check();
      return head;
    });
  }

  /* ───────── tabs ───────── */

  private tabFields(body: Record<string, unknown>): { name: string; icon: string | null; color: string | null } {
    const name = typeof body['name'] === 'string' ? body['name'].normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
    if (!name || [...name].length > TAB_LIMITS.name) throw unprocessable('tab-invalid', 'The tab needs a name', { params: { max: TAB_LIMITS.name } });
    const icon = typeof body['icon'] === 'string' && (TAB_ICONS as readonly string[]).includes(body['icon']) ? body['icon'] : null;
    const color = typeof body['color'] === 'string' && /^(#[0-9a-fA-F]{6}|[a-z]{3,10}|\d{1,3})$/.test(body['color']) ? body['color'] : null;
    return { name, icon, color };
  }

  private async tabResult(trx: Transaction<Database>, userId: number, deadline: Deadline): Promise<TabsResponse> {
    const head = await this.appendTabs(trx, userId);
    deadline.check();
    const t = await this.tabs(trx, userId);
    return { ...head, ...t };
  }

  async createTab(user: Actor & { id: number }, body: Record<string, unknown>, deadline: Deadline, ip: string): Promise<TabsResponse> {
    const f = this.tabFields(body);
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const existing = await this.tabs(trx, user.id);
      if (existing.tabs.length >= TAB_LIMITS.tabs) throw conflict('tab-limit', 'There are too many tabs', { params: { max: TAB_LIMITS.tabs } });
      const taken = new Set(existing.tabs.map((t) => t.key));
      let key = sanitizeId(f.name, TAB_LIMITS.keyMax) || 'TAB';
      if (!TAB_LIMITS.keyPattern.test(key)) key = `T_${key}`.slice(0, TAB_LIMITS.keyMax);
      for (let n = 2; taken.has(key); n++) key = `${key.slice(0, TAB_LIMITS.keyMax - String(n).length - 1)}_${n}`;
      const now = nowIso();
      await trx
        .insertInto('tabs')
        .values({ user_id: user.id, uid: newUid(), tab_key: key, name: f.name, icon: f.icon, color: f.color, position: existing.tabs.length, created_at: now, updated_at: now })
        .execute();
      return this.tabResult(trx, user.id, deadline);
    });
    await this.audit.log(user, 'tab-created', f.name, ip);
    this.backups.schedule(user.id);
    return out;
  }

  async updateTab(user: Actor & { id: number }, uid: string, body: Record<string, unknown>, deadline: Deadline): Promise<TabsResponse> {
    const f = this.tabFields(body);
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const r = await trx.updateTable('tabs').set({ name: f.name, icon: f.icon, color: f.color, updated_at: nowIso() }).where('user_id', '=', user.id).where('uid', '=', uid).executeTakeFirst();
      if (!Number(r.numUpdatedRows ?? 0n)) throw notFound('tab-not-found', 'The tab does not exist');
      return this.tabResult(trx, user.id, deadline);
    });
    this.backups.schedule(user.id);
    return out;
  }

  async deleteTab(user: Actor & { id: number }, uid: string, deadline: Deadline, ip: string): Promise<TabsResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      await trx.deleteFrom('tab_lines').where('user_id', '=', user.id).where('tab_uid', '=', uid).execute();
      const r = await trx.deleteFrom('tabs').where('user_id', '=', user.id).where('uid', '=', uid).executeTakeFirst();
      if (!Number(r.numDeletedRows ?? 0n)) throw notFound('tab-not-found', 'The tab does not exist');
      return this.tabResult(trx, user.id, deadline);
    });
    await this.audit.log(user, 'tab-deleted', uid.slice(0, 8), ip);
    this.backups.schedule(user.id);
    return out;
  }

  async orderTabs(user: Actor & { id: number }, order: string[], deadline: Deadline): Promise<TabsResponse> {
    return withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const tabs = (await this.tabs(trx, user.id)).tabs;
      const rank = new Map(order.map((u, i) => [u, i]));
      const sorted = [...tabs].sort((a, b) => (rank.get(a.uid) ?? Infinity) - (rank.get(b.uid) ?? Infinity) || a.position - b.position);
      for (let i = 0; i < sorted.length; i++) {
        const t = sorted[i];
        if (t && t.position !== i) await trx.updateTable('tabs').set({ position: i }).where('user_id', '=', user.id).where('uid', '=', t.uid).execute();
      }
      return this.tabResult(trx, user.id, deadline);
    });
  }

  async setLineTabs(user: Actor & { id: number }, lineUid: string, tabUids: string[], deadline: Deadline): Promise<TabsResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const c = await this.compiled(trx, user.id);
      if (!c.doc.lines.some((l) => l.uid === lineUid)) throw notFound();
      const valid = new Set((await this.tabs(trx, user.id)).tabs.map((t) => t.uid));
      await trx.deleteFrom('tab_lines').where('user_id', '=', user.id).where('line_uid', '=', lineUid).execute();
      for (const t of tabUids.filter((u) => valid.has(u))) await trx.insertInto('tab_lines').values({ user_id: user.id, tab_uid: t, line_uid: lineUid }).execute();
      return this.tabResult(trx, user.id, deadline);
    });
    this.backups.schedule(user.id);
    return out;
  }

  /** The lines of a tab, all at once (the tab's own «add lines» list: archived lines included) */
  async setTabLines(user: Actor & { id: number }, tabUid: string, lineUids: string[], deadline: Deadline): Promise<TabsResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      if (!(await this.tabs(trx, user.id)).tabs.some((t) => t.uid === tabUid)) throw notFound('tab-not-found', 'The tab does not exist');
      const c = await this.compiled(trx, user.id);
      const lines = new Set(c.doc.lines.map((l) => l.uid));
      await trx.deleteFrom('tab_lines').where('user_id', '=', user.id).where('tab_uid', '=', tabUid).execute();
      for (const l of [...new Set(lineUids)].filter((u) => lines.has(u))) await trx.insertInto('tab_lines').values({ user_id: user.id, tab_uid: tabUid, line_uid: l }).execute();
      return this.tabResult(trx, user.id, deadline);
    });
    this.backups.schedule(user.id);
    return out;
  }

  /* ───────── files: YAML download, upload (preview → apply), backup ───────── */

  /** Tabs of the account as they are written in a file (keys instead of uids) */
  private async fileTabs(q: Q, userId: number): Promise<{ tabs: TabDoc[]; lineTabs: Record<string, string[]> }> {
    const t = await this.tabs(q, userId);
    const keyOf = new Map(t.tabs.map((x) => [x.uid, x.key]));
    const tabs: TabDoc[] = t.tabs.map((x) => ({ uid: x.uid, id: x.key, name: x.name, ...(x.icon ? { icon: x.icon } : {}), ...(x.color ? { color: /^\d+$/.test(x.color) ? Number(x.color) : x.color } : {}), order: x.position + 1 }));
    const lineTabs: Record<string, string[]> = {};
    for (const [line, uids] of Object.entries(t.lineTabs)) lineTabs[line] = uids.map((u) => keyOf.get(u)).filter((k): k is string => !!k);
    return { tabs, lineTabs };
  }

  /** The plan as a format 8 file: tabs, priorities and progress included; never the files */
  async yaml(userId: number, header: string[] = [], includePrivate = false): Promise<string> {
    return this.db.kysely.transaction().setIsolationLevel('repeatable read').execute(async (q) => {
      const c = await this.compiled(q, userId);
      const states = await this.states(q, userId);
      const ft = await this.fileTabs(q, userId);
      const plan = renderYaml(c.doc, { states, tabs: ft.tabs, lineTabs: ft.lineTabs, header, schemaPath: undefined });
      return includePrivate ? plan + await renderPrivateBackup(q, userId, this.secret) : plan;
    });
  }

  /** Current document with its tabs (what a «mode: lines» upload is merged into) */
  private async currentWithTabs(q: Q, userId: number): Promise<PlanDocument> {
    const c = await this.compiled(q, userId);
    const ft = await this.fileTabs(q, userId);
    const doc = structuredClone(c.doc);
    doc.tabs = ft.tabs;
    for (const l of doc.lines) l.tabs = ft.lineTabs[l.uid] ?? [];
    return doc;
  }

  private sign(userId: number, rev: number, seq: number, textHash: string, at: number): string {
    return createHmac('sha256', this.secret).update('action-plan:preview:8\0').update(`${userId}|${rev}|${seq}|${textHash}|${at}`).digest('base64url');
  }

  /** One hash for the files of an upload and what it does (a preview is valid only for both) */
  private uploadHash(files: UploadFiles['files'], intent: UploadIntent): string {
    const hash = createHash('sha256').update(`${intent}\0`);
    for (const file of files) hash.update(`${Buffer.byteLength(file.name)}:`).update(file.name).update(file.digest);
    return hash.digest('hex');
  }

  private previewToken(userId: number, rev: number, seq: number, epoch: number, digest: string, at: number): string {
    const head = `${at}.${rev}.${seq}.${epoch}.${randomUUID()}`;
    return `${head}.${this.signPreview(userId, digest, head)}`;
  }

  private previewToken(userId: number, rev: number, seq: number, hash: string): string {
    const at = Date.now();
    return `${at}.${rev}.${seq}.${this.sign(userId, rev, seq, hash, at)}`;
  }

  private checkToken(userId: number, token: unknown, hash: string, rev: number, seq: number): void {
    const parts = typeof token === 'string' ? token.split('.') : [];
    const at = Number(parts[0]);
    const tokenRev = Number(parts[1]);
    const age = Date.now() - at;
    const ok = parts.length === 4 && age >= 0 && age < SERVER.uploadTokenTtlMs && tokenRev === rev && Number(parts[2]) === seq && parts[3] === this.sign(userId, rev, seq, hash, at);
    if (!ok) throw badRequest('upload-token', 'The preview expired or the plan changed: preview the file again');
  }

  /** What the current plan has (a replacement of a plan with content needs both confirmations) */
  private async contentOf(q: Q, userId: number, c: Compiled): Promise<{ confirm: boolean; lines: number; steps: number; files: number }> {
    const files = Number((await q.selectFrom('attachments').select((eb) => eb.fn.countAll<number>().as('n')).where('user_id', '=', userId).executeTakeFirst())?.n ?? 0);
    const lines = c.doc.lines?.length ?? 0;
    const steps = c.def?.tasks.length ?? 0;
    return { confirm: lines > 0 || steps > 0 || files > 0, lines, steps, files };
  }

  /**
   * The files of an upload, read as one plan (several files: the parts of one plan). «replace»
   * reads them as a whole new plan (a file of some lines cannot replace a plan); «modify» updates
   * the current plan: a file of some lines is merged, a whole plan must be the same plan (its uid).
   * Without an intent (tools, older apps) it is inferred: some lines or the same plan → modify.
   */
  private async loadUpload(userId: number, files: UploadFiles['files'], asked: UploadIntent | null, q: Q = this.db.kysely) {
    const c = await this.compiled(q, userId);
    const current = await this.currentWithTabs(q, userId);
    // The progress the file declares is checked against the current one (steps it does not mention)
    const states = await this.states(q, userId);
    const now = new Date();
    // A new plan starts from nothing: no identities nor progress are taken from the one it replaces by key
    const asNew = () => loadPlanParts(files, null, { now, previous: null, states: {}, maxSteps: this.cfg.maxSteps });
    const asUpdate = () => loadPlanParts(files, current, { now, previous: c.def, states, maxSteps: this.cfg.maxSteps });
    let r = asked === 'replace' ? asNew() : asUpdate();
    const sameOrEmpty = (x: typeof r) => !c.doc.lines?.length || !x.document?.plan?.uid || !c.doc.plan?.uid || x.document.plan.uid === c.doc.plan.uid;
    const intent: UploadIntent = asked ?? (r.declaredMode === 'lines' || sameOrEmpty(r) ? 'modify' : 'replace');
    if (!asked && intent === 'replace') r = asNew();
    if (intent === 'replace' && r.declaredMode === 'lines')
      throw unprocessable('upload-intent', 'This file only changes some lines: use «Modify the current plan»', { params: { expected: 'modify' } });
    if (intent === 'modify' && r.declaredMode === 'full' && r.ok && !sameOrEmpty(r))
      throw unprocessable('upload-intent', 'This file is another plan: use «Replace the whole plan»', { params: { expected: 'replace' } });
    if (intent === 'modify' && r.ok && r.document && r.definition) {
      const allowed = new Set(r.removeLines);
      const retainedLines = new Set(r.document.lines.map((line) => line.uid));
      const retainedSteps = new Set(r.definition.tasks.map((step) => step.uid));
      for (const line of current.lines) {
        if (!retainedLines.has(line.uid) && (allowed.has(line.uid) || allowed.has(line.id))) continue;
        if (!retainedLines.has(line.uid) || line.steps.some((step) => !retainedSteps.has(step.uid))) {
          throw unprocessable('upload-intent', 'An update must keep existing step UIDs. Remove steps explicitly in the editor or use remove_lines for a whole line.', { params: { expected: 'modify' } });
        }
      }
      const retainedTabs = new Set(r.definition.tabs.map((tab) => tab.uid));
      if (current.tabs?.some((tab) => !retainedTabs.has(tab.uid))) throw unprocessable('upload-intent', 'An update must keep existing tab UIDs', { params: { expected: 'modify' } });
    }
    return { c, current, states, now, r, intent, hash: this.uploadHash(files, intent) };
  }

  async preview(userId: number, up: UploadFiles, asked: UploadIntent | null): Promise<UploadPreviewResponse> {
    return this.db.kysely.transaction().setIsolationLevel('repeatable read').execute(async (q) => {
      const { c, r, intent, hash } = await this.loadUpload(userId, up.files, asked, q);
      if (!r.ok || !r.document || !r.definition) throw unprocessable('plan-invalid', 'The file has problems', { issues: r.issues, llm: llmText(r.issues, r.files) });
      await readPrivateBackup(q, userId, r.privateBackup, this.secret);
      const states = await this.states(q, userId);
      this.ensureDecisionCardinality(c.def, r.definition, states, splitDocument(r.document, r.definition).states);
      const files = await this.attachments.orphansOf(q, userId, stepUidsOf(r.definition), new Set(r.document.lines.map((l) => l.uid)));
      const summary = summarizeChanges(c.def, r.definition, states, files.perStep);
      return {
        token: this.previewToken(userId, c.rev, (await headOf(q, userId)).seq, hash),
        mode: r.mode,
        intent,
        files: r.files,
        bytes: up.bytes,
        issues: r.issues.filter((i) => i.severity !== 'info' || i.code === 'format-english'),
        summary,
        // Steps as written in the file (a repeated step counts once, as in the administration)
        stats: { lines: r.document.lines.length, steps: r.document.lines.reduce((n, l) => n + l.steps.length, 0), tabs: r.definition.tabs.length },
        filesLost: files.uids.length,
        replace: intent === 'replace' ? await this.contentOf(q, userId, c) : null,
      };
    });
  }

  async apply(user: Actor & { id: number }, token: unknown, up: UploadFiles, asked: UploadIntent | null, confirmations: readonly string[], deadline: Deadline, ip: string): Promise<PlanChangeResponse> {
    if (typeof token !== 'string') throw invalidPreview();
    const preview = await this.readPreview(this.db.kysely, user.id, token, PREVIEW_CANDIDATE);
    const candidate = JSON.parse(preview.payload) as UploadCandidate;
    const { intent, mode } = candidate;
    const hash = this.uploadHash(up.files, asked ?? intent);
    if (hash !== preview.digest) throw invalidPreview();
    if (candidate.removedLines > 0 && !confirmations.includes(REMOVE_LINES_CONFIRMATION)) {
      throw badRequest('invalid-body', 'Removing the listed lines requires explicit confirmation', { params: { field: 'confirmations' } });
    }
    const r = loadPlanDocument(candidate.document, { now: new Date(candidate.now), maxSteps: this.cfg.maxSteps });
    if (!r.ok || !r.document || !r.definition) throw invalidPreview();
    const split = splitDocument(r.document, r.definition);
    const def = r.definition;
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const row = await this.planRow(trx, user.id);
      this.checkToken(user.id, token, hash, row.rev, (await headOf(trx, user.id)).seq);
      const privateBackup = await readPrivateBackup(trx, user.id, r.privateBackup, this.secret);
      // Replacing a plan with content: both confirmations, checked here, against the plan as it is now
      if (intent === 'replace') {
        const content = await this.contentOf(trx, user.id, await this.compiled(trx, user.id));
        if (content.confirm && !REPLACE_CONFIRMATIONS.every((c) => confirmations.includes(c)))
          throw badRequest('replace-unconfirmed', 'Replacing the whole plan needs both confirmations', { params: { needed: REPLACE_CONFIRMATIONS.join(',') } });
      }
      const previous = await this.compiled(trx, user.id);
      const persisted = await this.states(trx, user.id);
      this.ensureDecisionCardinality(previous.def, def, persisted, split.states);
      await this.backup(trx, user.id, 'upload');
      const newRev = row.rev + 1;
      await this.saveDocument(trx, user.id, split.document, newRev, row.epoch + 1);
      await this.replaceTabs(trx, user.id, split.tabs, split.lineTabs, mode === 'lines' ? new Set(split.document.lines.map((l) => l.uid)) : null);
      const steps = stepUidsOf(def);
      const lineUids = new Set(split.document.lines.map((l) => l.uid));
      if (privateBackup) {
        if (privateBackup.objects.some((ref) => !(ref.owner_kind === 'line' ? lineUids : steps).has(ref.owner_uid))) throw conflict('plan-conflict', 'A private backup would detach a file');
        await restorePrivateBackup(trx, user.id, privateBackup);
      }
      const gone = await this.cascade(trx, user.id, steps, lineUids);
      await this.applyDeclared(trx, user.id, split.states, def);
      if (r.plan) { const statesAfter = await this.states(trx, user.id); this.assertXorCapacity(r.plan, statesAfter); this.assertMoneyCapacity(r.plan, statesAfter); }
      let head = await appendChange(trx, user.id, { kind: 'plan', rev: newRev, ops: null, reason: 'upload' }, []);
      if (gone.files.uids.length) head = await this.appendFiles(trx, user.id, gone.files.uids);
      head = await this.appendTabs(trx, user.id);
      deadline.check();
      return { head, rev: newRev, objects: gone.files.objects };
    });
    this.cache.delete(user.id);
    await this.attachments.deleteObjects(out.objects);
    this.backups.schedule(user.id);
    await this.audit.log(user, intent === 'replace' ? 'plan-replace' : 'plan-upload', `${mode}${up.files.length > 1 ? ` (${up.files.length} files)` : ''}: ${def.lanes.length} lines, ${def.tasks.length} steps`, ip);
    return { ...out.head, rev: out.rev };
  }

  /** Tabs of a file: they replace the account's tabs («full»), or are added/updated («lines») */
  private async replaceTabs(trx: Transaction<Database>, userId: number, tabs: TabDoc[], lineTabs: Record<string, string[]>, onlyLines: Set<string> | null): Promise<void> {
    const now = nowIso();
    const existing = await trx.selectFrom('tabs').select(['uid', 'tab_key']).where('user_id', '=', userId).execute();
    const fileUids = new Set(tabs.map((t) => t.uid));
    if (!onlyLines) {
      const gone = existing.filter((e) => !fileUids.has(e.uid)).map((e) => e.uid);
      if (gone.length) {
        await trx.deleteFrom('tab_lines').where('user_id', '=', userId).where('tab_uid', 'in', gone).execute();
        await trx.deleteFrom('tabs').where('user_id', '=', userId).where('uid', 'in', gone).execute();
      }
    }
    const kept = new Set(existing.map((e) => e.uid));
    // Keys must stay unique per account: a key taken by another tab is freed first
    for (const [i, t] of tabs.entries()) {
      const values = { name: t.name.slice(0, 255), tab_key: t.id, icon: t.icon ?? null, color: t.color === undefined ? null : String(t.color), position: t.order !== undefined ? t.order - 1 : i, updated_at: now };
      await trx.deleteFrom('tabs').where('user_id', '=', userId).where('tab_key', '=', t.id).where('uid', '!=', t.uid).execute();
      if (kept.has(t.uid)) await trx.updateTable('tabs').set(values).where('user_id', '=', userId).where('uid', '=', t.uid).execute();
      else await trx.insertInto('tabs').values({ user_id: userId, uid: t.uid, created_at: now, ...values }).execute();
    }
    const lines = onlyLines ?? null;
    if (lines) {
      if (lines.size) await trx.deleteFrom('tab_lines').where('user_id', '=', userId).where('line_uid', 'in', [...lines]).execute();
    } else await trx.deleteFrom('tab_lines').where('user_id', '=', userId).execute();
    const validTabs = new Set((await trx.selectFrom('tabs').select('uid').where('user_id', '=', userId).execute()).map((t) => t.uid));
    for (const [line, uids] of Object.entries(lineTabs)) {
      if (lines && !lines.has(line)) continue;
      for (const u of uids) if (validTabs.has(u)) await trx.insertInto('tab_lines').values({ user_id: userId, tab_uid: u, line_uid: line }).execute();
    }
  }

  /** Progress declared in a file («state»): applied to those steps; the others keep theirs */
  private async applyDeclared(trx: Transaction<Database>, userId: number, declared: Record<string, DeclaredState>, def: PlanDefinition): Promise<void> {
    if (!Object.keys(declared).length) return;
    const states = await this.states(trx, userId);
    const tasks = new Map(def.tasks.map((t) => [t.uid, t]));
    const now = nowIso();
    for (const [uid, d] of Object.entries(declared)) {
      const prev = states[uid];
      const checked = d.checked ?? prev?.checked ?? false;
      const decision = tasks.get(uid);
      const options = decision?.options ?? [];
      const byName = (label: string): string | null => options.find((o) => o.label === label)?.uid ?? null;
      const choices = d.choices !== undefined ? d.choices.map(byName).filter((x): x is string => x !== null) : d.choice !== undefined ? (d.choice === null ? [] : [byName(d.choice)].filter((x): x is string => x !== null)) : (prev?.choices ?? (prev?.choice ? [byName(prev.choice)].filter((x): x is string => x !== null) : []));
      const discarded = d.discarded !== undefined ? d.discarded.map(byName).filter((x): x is string => x !== null) : (prev?.discarded ?? []);
      const validChoiceUids = new Set(options.map((o) => o.uid));
      const selected = [...new Set(choices)].filter((x) => validChoiceUids.has(x));
      const ignored = [...new Set(discarded)].filter((x) => validChoiceUids.has(x) && !selected.includes(x));
      // The single cardinality cannot silently truncate a multiple selection.
      if (decision?.selection === 'single' && selected.length > 1) throw unprocessable('plan-invalid', 'Resolve multiple selections before changing this decision to single-choice');
      const choice = options.find((o) => o.uid === selected[0])?.label ?? null;
      const done = checked || selected.length > 0;
      // A step declared done has its whole checklist done (APP_CHECKLIST: never done with items pending)
      const items = tasks.get(uid)?.checklist ?? null;
      const leaves = items ? checklistLeaves(items) : [];
      const list = d.checklist ?? (checked && d.checked && items ? leaves : prev?.checklist);
      const rec: NodeRecord = {
        checked,
        ...decision,
        choices: selected,
        discarded: ignored,
        value: d.value !== undefined ? d.value : (prev?.value ?? null),
        iteration: prev?.iteration ?? 0,
        ...(d.metrics !== undefined ? { metrics: d.metrics } : prev?.metrics ? { metrics: prev.metrics } : {}),
        phase: done ? null : d.phase !== undefined ? d.phase : prev?.phase ?? null,
        doneAt: done ? (d.doneAt ?? prev?.doneAt ?? now) : null,
        failedAck: prev?.failedAck ?? null,
        updatedAt: now,
        ...(list?.length ? { checklist: list.filter((x) => leaves.includes(x)) } : {}),
      };
      const sameList = JSON.stringify(prev?.checklist ?? []) === JSON.stringify(rec.checklist ?? []);
      if (prev && prev.checked === rec.checked && prev.choice === rec.choice && JSON.stringify(prev.choices ?? []) === JSON.stringify(rec.choices ?? []) && JSON.stringify(prev.discarded ?? []) === JSON.stringify(rec.discarded ?? []) && prev.value === rec.value && JSON.stringify(prev.metrics ?? null) === JSON.stringify(rec.metrics ?? null) && prev.doneAt === rec.doneAt && (prev.phase ?? null) === (rec.phase ?? null) && sameList) continue;
      await this.upsertState(trx, userId, uid, rec, (prev?.version ?? 0) + 1, false);
    }
  }

  /** Keeps the current plan (with its progress and tabs) as the account's backup */
  private async backup(trx: Transaction<Database>, userId: number, reason: 'upload' | 'restore'): Promise<void> {
    const row = await this.planRow(trx, userId);
    const states = await this.states(trx, userId);
    const tabs = await this.fileTabs(trx, userId);
    const values = { user_id: userId, reason, title: row.title, document: row.document, states: JSON.stringify(states), tabs: JSON.stringify(tabs), created_at: nowIso() };
    await trx.deleteFrom('plan_backups').where('user_id', '=', userId).execute();
    await trx.insertInto('plan_backups').values(values).execute();
  }

  async restore(user: Actor & { id: number }, deadline: Deadline, ip: string): Promise<PlanChangeResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const b = await trx.selectFrom('plan_backups').selectAll().where('user_id', '=', user.id).executeTakeFirst();
      if (!b) throw notFound('no-backup', 'There is no previous plan to restore');
      const doc = parseJson<PlanDocument | null>(b.document, null);
      if (!doc) throw notFound('no-backup', 'There is no previous plan to restore');
      const load = loadPlanDocument(doc, { now: new Date(), maxSteps: Number.POSITIVE_INFINITY });
      if (!load.document || !load.definition) throw unprocessable('plan-invalid', 'The previous plan cannot be read');
      const savedStates = parseJson<Record<string, Record2>>(b.states, {});
      if (load.plan) { this.assertXorCapacity(load.plan, savedStates); this.assertMoneyCapacity(load.plan, savedStates); }
      const savedTabs = parseJson<{ tabs: TabDoc[]; lineTabs: Record<string, string[]> }>(b.tabs, { tabs: [], lineTabs: {} });
      // The plan being replaced becomes the backup (restoring twice goes back)
      await this.backup(trx, user.id, 'restore');
      const row = await this.planRow(trx, user.id);
      const newRev = row.rev + 1;
      await this.saveDocument(trx, user.id, load.document, newRev, row.epoch + 1);
      const keyToUid = new Map(savedTabs.tabs.map((t) => [t.id, t.uid]));
      const lineTabs: Record<string, string[]> = {};
      for (const [line, keys] of Object.entries(savedTabs.lineTabs)) lineTabs[line] = keys.map((k) => keyToUid.get(k)).filter((u): u is string => !!u);
      await this.replaceTabs(trx, user.id, savedTabs.tabs, lineTabs, null);
      await trx.deleteFrom('node_state').where('user_id', '=', user.id).execute();
      for (const [uid, rec] of Object.entries(savedStates)) await this.upsertState(trx, user.id, uid, rec, (rec.version ?? 0) + 1, false);
      const gone = await this.cascade(trx, user.id, stepUidsOf(load.definition), new Set(load.document.lines.map((l) => l.uid)));
      let head = await appendChange(trx, user.id, { kind: 'plan', rev: newRev, ops: null, reason: 'restore' }, []);
      if (gone.files.uids.length) head = await this.appendFiles(trx, user.id, gone.files.uids);
      head = await this.appendTabs(trx, user.id);
      deadline.check();
      return { head, rev: newRev, objects: gone.files.objects };
    });
    this.cache.delete(user.id);
    await this.attachments.deleteObjects(out.objects);
    this.backups.schedule(user.id);
    await this.audit.log(user, 'plan-restore', '', ip);
    return { ...out.head, rev: out.rev };
  }

  /* ───────── accounts ───────── */

  /** Everything an account owns (inside the transaction that deletes it) */
  /** Returns the uid of the account: its files are deleted from the storage after the transaction */
  async deleteUserData(trx: Transaction<Database>, userId: number): Promise<string> {
    const userUid = await this.attachments.deleteUser(trx, userId);
    for (const t of ['api_tokens', 'password_resets', 'plan_backups', 'node_state', 'line_state', 'tab_lines', 'tabs', 'changes', 'push_subscriptions', 'notifications_sent', 'ip_users', 'shares', 'notes', 'assistant_drafts', 'operations', 'offline_devices', 'upload_preview_pages', 'assistant_drafts'] as const)
      await trx.deleteFrom(t).where('user_id', '=', userId).execute();
    await trx.deleteFrom('plans').where('user_id', '=', userId).execute();
    this.cache.delete(userId);
    return userUid;
  }

  forget(userId: number): void {
    this.cache.delete(userId);
  }
}

/** Uids an edit refers to (to merge it with edits made elsewhere when they do not meet) */
export function touchedBy(ops: readonly EditOp[]): Set<string> {
  const out = new Set<string>();
  for (const op of ops) {
    switch (op.op) {
      case 'plan.update':
      case 'timeline.replace':
        out.add('plan');
        break;
      case 'line.reorder':
        out.add('order');
        break;
      case 'line.create':
        if (op.uid) out.add(op.uid);
        out.add('order');
        break;
      case 'line.update':
        out.add(op.uid);
        break;
      case 'line.delete':
        out.add(op.uid);
        if (op.target) out.add(op.target);
        out.add('order');
        break;
      case 'group.create':
        if (op.uid) out.add(op.uid);
        out.add(op.line);
        if (op.group.parent) out.add(op.group.parent);
        break;
      case 'group.update':
      case 'group.delete':
        out.add(op.uid);
        out.add('plan');
        break;
      case 'group.move':
        out.add(op.uid);
        out.add(op.line);
        if (op.parent) out.add(op.parent);
        out.add('plan');
        break;
      case 'group.reorder':
        out.add(op.line);
        if (op.parent) out.add(op.parent);
        for (const uid of op.order) out.add(uid);
        break;
      case 'step.create':
        if (op.uid) out.add(op.uid);
        out.add(op.line);
        if (op.step.group?.parent) out.add(op.step.group.parent);
        break;
      case 'step.update':
        if (op.set.group?.parent) out.add(op.set.group.parent);
        out.add(op.uid);
        break;
      case 'step.delete':
        out.add(op.uid);
        break;
      case 'step.move':
        out.add(op.uid);
        out.add(op.line);
        if (op.group) out.add(op.group);
        break;
    }
  }
  // Steps refer to each other by key: any structural change of keys counts as touching the plan
  if (ops.some((o) => o.op === 'step.delete' || o.op === 'line.delete' || ((o.op === 'step.update' || o.op === 'line.update') && 'id' in o.set))) out.add('plan');
  return out;
}

/** Compact text of the problems of a file, to paste into an assistant */
export function llmText(issues: readonly Issue[], files: readonly string[] = []): string {
  const lines = issues
    .filter((i) => i.severity === 'error' || i.severity === 'fatal')
    .slice(0, PLAN_LIMITS.opsPerRequest)
    .map((i) => `- ${i.file ? `${i.file}, ` : ''}${i.line ? `line ${i.line}: ` : ''}${i.code} ${JSON.stringify(i.params)}`);
  const what = files.length > 1 ? `The plan in ${files.length} files (${files.join(', ')}) was rejected` : `${files[0] ? `«${files[0]}»` : 'The YAML file'} was rejected`;
  return `${what}. Fix these problems and return every file of the plan, complete (keys and fixed values in English, exactly as specified):\n${lines.join('\n')}`;
}

export type { AppError };
