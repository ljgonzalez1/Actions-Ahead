import { PLAN_LIMITS, REPLACE_CONFIRMATIONS, TAB_ICONS, TAB_LIMITS, UID_PATTERN } from '@plan/config';
import type {
  BackupInfo,
  EditResponse,
  Head,
  IntentRequest,
  IntentResponse,
  PlanChangeResponse,
  PlanResponse,
  TabInfo,
  TabsResponse,
  UploadIntent,
  UploadPreviewResponse,
} from '@plan/core';
import { applyDeclaredState, applyOps, blockingIssues, checklistLeaves, evaluatePlan, newUid, planIntent, summarizeChanges, type CompiledPlan, type DeclaredState, type Issue, type LineState, type NodeRecord, type Op, type PlanDefinition } from '@plan/core';
import { checkEditOps, planEdit, type EditOp } from '@plan/core/edit';
import { PLATFORM } from '@plan/config';
import { loadPlanDocument, loadPlanParts, mergePrivateSections, renderYaml, renderYamlChunks, sanitizeId, splitDocument, stepUidsOf, type DeletionReport, type LoadResult, type PartFile, type PlanDocument, type PrivateMergeReport, type TabDoc } from '@plan/core/file';
import type { Transaction } from 'kysely';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { keepOpResult } from '../db/opScope.ts';
import { nowIso, parseJson, sha256, toBool, withAccount, type Q } from '../db/util.ts';
import type { UploadFiles } from '../http/input.ts';
import type { Deadline } from './ack.ts';
import type { Actor, Audit } from './audit.ts';
import type { Attachments, Owner, OwnerLookup } from './attachments/service.ts';
import type { StorageCatalog } from './storage/catalog.ts';
import { appendChange, headOf, touchedSince } from './changes.ts';
import { ensurePlanElements, putTabElement, removeDependents, removeElements, syncPlanElements } from './elements.ts';
import { AppError, badRequest, conflict, notFound, unprocessable } from './errors.ts';
import { checkMoneyReservations, rebuildXorOccupancy, updateXorOccupancy, type RecordChange } from './occupancy.ts';
import { readStates, sameProgress, writeState, type StoredRecord } from './progress.ts';
import { importAccountPrivate, readAccountPrivate } from './privateData.ts';
import { buildManifest, deliveryDigestOf, manifestDigestOf, proposalChanged, uploadToken, type ManifestItem, type Proposals } from './proposals.ts';

/** What an apply carries: the token of the preview and the explicit confirmations (files only from older clients) */
export interface UploadApplyInput {
  token: unknown;
  confirmations: readonly string[];
  /** Uids of the elements whose deletion the person confirmed (AP2_ACTUALIZAR_SIN_BORRAR) */
  deletions?: readonly string[];
  /** Digest of the manifest the person approved (required for an assistant's proposal) */
  approve?: string;
  /** The same files again (v7 clients): they must be byte for byte the previewed ones */
  upload?: UploadFiles;
  intent?: UploadIntent | null;
}

/**
 * The plan of every account and everything around it: progress, view state of the lines, tabs,
 * edits, uploads (preview and apply), the backup of the replaced plan and the YAML download.
 *
 * Every change runs inside the account's lock (withAccount), checks the acknowledgement deadline
 * before committing, and appends its change to the account's log for the other devices.
 */

type Record2 = StoredRecord;

/**
 * What a write of the plan hands the other parts of the server (search documents, timer jobs, XOR
 * occupancy…) inside its transaction, after the document and the progress were written. A hook that
 * throws rolls the whole write back.
 */
export interface PlanWriteContext {
  trx: Transaction<Database>;
  userId: number;
  rev: number;
  /** Why: a change of the document (edit, upload, restore), of the progress (state) or of the tabs */
  reason: 'edit' | 'upload' | 'restore' | 'state' | 'tabs' | 'timer';
  /** The plan after the write (null when it has problems) */
  plan: CompiledPlan | null;
  def: PlanDefinition | null;
  /** Uids of steps whose progress changed (state writes) */
  touched: readonly string[];
}

export type PlanWriteHook = (ctx: PlanWriteContext) => Promise<void>;

interface Compiled {
  rev: number;
  doc: PlanDocument;
  load: LoadResult;
  plan: CompiledPlan | null;
  def: PlanDefinition | null;
  steps: Set<string>;
}

/** Compiled plans kept in memory per instance (by account and revision) */
const CACHE_MAX = 50;

const conflictError = (rev: number, base?: number) => conflict('plan-conflict', 'The plan changed on another device: reload it', { params: { rev, ...(base !== undefined ? { base } : {}) } });

/** The strong ETag of a revision of the plan (AP2_API_CONTRATO): «"<rev>-<hash>"» */
export const planEtag = (rev: number, hash: string): string => `"${rev}-${hash}"`;
const preconditionFailed = (rev: number, base: string) => new AppError(412, 'precondition-failed', 'The plan is not at the revision of If-Match: reload it', { params: { rev, base: base.slice(0, 80) } });

export class Plans implements OwnerLookup {
  private cache = new Map<number, Compiled>();
  attachments!: Attachments;
  /** Staged deliveries between preview and apply (set at start-up, wiring.ts) */
  proposals!: Proposals;
  /** The catalog of stored objects (private re-imports reference objects only through it) */
  catalog!: StorageCatalog;
  /** Run inside every write, in the order they were added (wiring.ts) */
  private readonly hooks: PlanWriteHook[] = [];

  addWriteHook(hook: PlanWriteHook): void {
    this.hooks.push(hook);
  }

  /** Runs the hooks of a write (inside its transaction) */
  async runWriteHooks(ctx: PlanWriteContext): Promise<void> {
    for (const h of this.hooks) await h(ctx);
  }

  constructor(
    private readonly cfg: ServerConfig,
    private readonly db: Db,
    private readonly audit: Audit,
  ) {}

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
    if (hit && hit.rev === row.rev) return hit;
    // A stored plan is always read (even if PLAN_STEPS_MAX was lowered later): only new changes are limited
    const load = loadPlanDocument(row.doc ?? {}, { now: new Date(), maxSteps: Number.POSITIVE_INFINITY });
    const doc = (load.document ?? row.doc) as PlanDocument;
    const c: Compiled = { rev: row.rev, doc, load, plan: load.plan, def: load.definition, steps: load.definition ? stepUidsOf(load.definition) : new Set() };
    this.cache.set(userId, c);
    if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value as number);
    return c;
  }

  /** Compiled plan of an account (outside any transaction) */
  current(userId: number): Promise<Compiled> {
    return this.compiled(this.db.kysely, userId);
  }

  async hasOwner(q: Q, userId: number, owner: Owner): Promise<boolean> {
    const c = await this.compiled(q, userId);
    // Inside a write (an attachment): its owner must be in the identity projection (AP2_UID_DB)
    if (q.isTransaction) await ensurePlanElements(q as Transaction<Database>, userId, c.def, c.rev);
    return owner.kind === 'line' ? c.doc.lines.some((l) => l.uid === owner.uid) : c.steps.has(owner.uid);
  }

  /** The identity projection describes the stored revision (writes that add rows pointing at elements) */
  async ensureElements(trx: Transaction<Database>, userId: number): Promise<Compiled> {
    const c = await this.compiled(trx, userId);
    await ensurePlanElements(trx, userId, c.def, c.rev);
    return c;
  }

  states(q: Q, userId: number): Promise<Record<string, Record2>> {
    return readStates(q, userId);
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

  async snapshot(userId: number): Promise<PlanResponse> {
    const q = this.db.kysely;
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
    };
  }

  /* ───────── writing helpers ───────── */

  private async saveDocument(trx: Transaction<Database>, userId: number, doc: PlanDocument, rev: number): Promise<void> {
    const text = JSON.stringify(doc);
    await trx
      .updateTable('plans')
      .set({ document: text, hash: sha256(text).slice(0, 32), rev, uid: doc.plan.uid, title: doc.plan.title.slice(0, 255), updated_at: nowIso() })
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

  async edit(user: Actor & { id: number }, body: Record<string, unknown>, deadline: Deadline, ip: string, ifMatch: string | null = null): Promise<EditResponse> {
    const rev = body['rev'];
    if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0) throw badRequest('invalid-body', 'Invalid request (rev)', { params: { field: 'rev' } });
    const check = checkEditOps(body['ops']);
    if (!check.ok) throw badRequest('invalid-body', 'Invalid operations', { params: check.params });
    const ops = check.ops;
    const lineTabsIn = this.readLineTabs(body['lineTabs']);
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const row = await this.planRow(trx, user.id);
      if (!row.doc) throw conflictError(row.rev, rev);
      // If-Match (strong ETag): the strict form of the same precondition, never merged
      if (ifMatch !== null && ifMatch !== planEtag(row.rev, row.hash)) throw preconditionFailed(row.rev, ifMatch);
      let merged = false;
      if (rev !== row.rev) {
        // Edits made on another device in between: accepted when they touched other things
        const touched = await touchedSince(trx, user.id, rev);
        const mine = touchedBy(ops);
        if (!touched || [...mine].some((u) => touched.has(u))) throw conflictError(row.rev, rev);
        merged = true;
      }
      const before = await this.compiled(trx, user.id);
      const r = planEdit(row.doc, ops, { now: new Date(), previous: before.def, maxSteps: this.cfg.maxSteps });
      if (!r.ok || !r.load?.document || !r.load.definition) throw unprocessable('plan-invalid', 'The change leaves the plan inconsistent', { issues: blockingIssues(r.issues).length ? r.issues : r.issues });
      const doc = r.load.document;
      const newRev = row.rev + 1;
      await this.saveDocument(trx, user.id, doc, newRev);
      const steps = stepUidsOf(r.load.definition);
      const lines = new Set(doc.lines.map((l) => l.uid));
      const gone = await this.cascade(trx, user.id, steps, lines);
      // AP2_UID_DB: the identity projection follows the document in the same transaction
      const synced = await syncPlanElements(trx, user.id, r.load.definition, newRev, { def: before.def, rev: row.rev });
      await removeDependents(trx, user.id, synced.removed.map((e) => e.uid));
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
      await this.runWriteHooks({ trx, userId: user.id, rev: newRev, reason: 'edit', plan: r.load.plan, def: r.load.definition, touched: [] });
      // Other devices replay the same operations (when the uids were kept); otherwise they reload
      const replay = Object.keys(r.edit.uidMap).length === 0;
      let head = await appendChange(trx, user.id, { kind: 'plan', rev: newRev, ops: replay ? ops : null, reason: 'edit' }, [...touchedBy(ops)]);
      if (gone.files.uids.length) head = await this.appendFiles(trx, user.id, gone.files.uids);
      if (tabsChanged) head = await this.appendTabs(trx, user.id);
      deadline.check();
      const issues = r.issues.filter((i) => i.severity === 'warning');
      // The answer is kept with the change itself (a response lost after the commit is replayed, AP2_DB_ESCRITURAS)
      await keepOpResult(trx, user.id, { ...head, rev: newRev, uidMap: r.edit.uidMap, issues, merged } satisfies EditResponse);
      return { head, rev: newRev, uidMap: r.edit.uidMap, issues, merged, objects: gone.files.objects, title: doc.plan.title };
    });
    this.cache.delete(user.id);
    await this.attachments.deleteObjects(out.objects);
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

  /**
   * Everything a progress write evaluates, read inside its transaction: the compiled plan (with its
   * identity projection up to date), the stored records by uid and by key, the line states by key.
   */
  async progressContext(trx: Transaction<Database>, userId: number): Promise<{ c: Compiled; plan: CompiledPlan; states: Record<string, Record2>; byKey: Record<string, NodeRecord>; linesByKey: Record<string, LineState> }> {
    const c = await this.ensureElements(trx, userId);
    if (!c.plan) throw unprocessable('plan-invalid', 'The plan has problems: fix them first');
    const plan = c.plan;
    const states = await this.states(trx, userId);
    const byKey: Record<string, NodeRecord> = {};
    for (const [uid, rec] of Object.entries(states)) {
      const k = plan.uidToId[uid];
      if (k) byKey[k] = rec;
    }
    const lines = await this.lineStates(trx, userId);
    const linesByKey: Record<string, LineState> = {};
    for (const l of plan.lanes) {
      const st = lines[l.uid];
      if (st) linesByKey[l.id] = st;
    }
    return { c, plan, states, byKey, linesByKey };
  }

  async intent(user: Actor & { id: number }, req: IntentRequest, deadline: Deadline, ip: string): Promise<IntentResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const c = await this.ensureElements(trx, user.id);
      if (!c.plan) throw unprocessable('plan-invalid', 'The plan has problems: fix them first');
      const plan = c.plan;
      const uidToKey = plan.uidToId;
      const key = uidToKey[req.intent.nodeId];
      if (!key) throw notFound('step-not-found', 'The step does not exist (any more)');
      const states = await this.states(trx, user.id);
      const current = states[req.intent.nodeId];
      if ((current?.version ?? 0) !== req.version) throw conflict('state-conflict', 'The step changed on another device: reload it', { params: { version: current?.version ?? 0, base: req.version } });
      const byKey: Record<string, NodeRecord> = {};
      for (const [uid, rec] of Object.entries(states)) {
        const k = uidToKey[uid];
        if (k) byKey[k] = rec;
      }
      const lines = await this.lineStates(trx, user.id);
      const linesByKey: Record<string, LineState> = {};
      for (const l of plan.lanes) {
        const st = lines[l.uid];
        if (st) linesByKey[l.id] = st;
      }
      const now = new Date();
      const ev = evaluatePlan(plan, byKey, now, linesByKey);
      const intent = { ...req.intent, nodeId: key } as typeof req.intent;
      const result = planIntent(plan, ev, intent);
      const head0 = await headOf(trx, user.id);
      if (result.rejected || !result.ops.length)
        return { head: head0, records: {}, result, late: false };
      const late = result.msg.code === 'done-late';
      const records = await this.writeRecords(trx, user.id, plan, states, byKey, result.ops, now, late ? key : null);
      await this.runWriteHooks({ trx, userId: user.id, rev: c.rev, reason: 'state', plan, def: c.def, touched: Object.keys(records) });
      const head = await appendChange(trx, user.id, { kind: 'state', records }, Object.keys(records));
      deadline.check();
      await keepOpResult(trx, user.id, intentAnswer(head, records, result));
      return { head, records, result, late };
    });
    if (!out.result.rejected && out.result.ops.length) {
      // Ticking the items of a checklist is not worth an entry of the log each
      if (out.result.msg.code !== 'checklist-saved') await this.audit.log(user, out.late ? 'step-done-late' : `step-${out.result.msg.code}`, String(out.result.msg.params['title'] ?? '').slice(0, 120), ip);
    }
    return intentAnswer(out.head, out.records, out.result);
  }

  /**
   * Applies progress operations (an intent, a forced transition, a timer) inside the account's
   * transaction: the records with their new versions, the XOR groups they enter or leave and the
   * money they reserve, all in the same commit (AP2_BLOQUEO_EVAL, AP2_DINERO_MODELO).
   */
  async writeRecords(
    trx: Transaction<Database>,
    userId: number,
    plan: CompiledPlan,
    states: Record<string, Record2>,
    byKey: Record<string, NodeRecord>,
    ops: readonly Op[],
    now: Date,
    lateKey: string | null,
  ): Promise<Record<string, Record2>> {
    const next = applyOps(byKey, [...ops], now.toISOString());
    const records: Record<string, Record2> = {};
    const changes: RecordChange[] = [];
    for (const op of ops) {
      const node = plan.nodes[op.nodeId];
      const rec = next[op.nodeId];
      if (!node || !rec || records[node.uid]) continue;
      const prev = states[node.uid];
      checkMoneyReservations(prev, rec);
      const version = (prev?.version ?? 0) + 1;
      records[node.uid] = { ...rec, version };
      changes.push({ uid: node.uid, key: op.nodeId, before: prev, after: rec });
      await writeState(trx, userId, node.uid, rec, version, lateKey !== null && op.nodeId === lateKey, prev);
    }
    await updateXorOccupancy(trx, userId, plan, changes, states);
    return records;
  }

  private async upsertState(trx: Transaction<Database>, userId: number, nodeUid: string, rec: NodeRecord, version: number, late: boolean, prev?: NodeRecord): Promise<void> {
    await writeState(trx, userId, nodeUid, rec, version, late, prev);
  }

  async lineState(user: Actor & { id: number }, lineUid: string, collapsed: boolean, deadline: Deadline): Promise<Head> {
    return withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const c = await this.ensureElements(trx, user.id);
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

  /** The tabs of lines changed: the search documents carry them (AP2_BUSCADOR_INDICE) */
  private async runTabHooks(trx: Transaction<Database>, userId: number): Promise<void> {
    const c = await this.compiled(trx, userId);
    await this.runWriteHooks({ trx, userId, rev: c.rev, reason: 'tabs', plan: c.plan, def: c.def, touched: [] });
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
      const c = await this.ensureElements(trx, user.id);
      const uid = newUid();
      await putTabElement(trx, user.id, c.doc.plan.uid, uid, key);
      await trx.insertInto('tabs').values({ user_id: user.id, uid, tab_key: key, name: f.name, icon: f.icon, color: f.color, position: existing.tabs.length, created_at: now, updated_at: now }).execute();
      return this.tabResult(trx, user.id, deadline);
    });
    await this.audit.log(user, 'tab-created', f.name, ip);
    return out;
  }

  async updateTab(user: Actor & { id: number }, uid: string, body: Record<string, unknown>, deadline: Deadline): Promise<TabsResponse> {
    const f = this.tabFields(body);
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const r = await trx.updateTable('tabs').set({ name: f.name, icon: f.icon, color: f.color, updated_at: nowIso() }).where('user_id', '=', user.id).where('uid', '=', uid).executeTakeFirst();
      if (!Number(r.numUpdatedRows ?? 0n)) throw notFound('tab-not-found', 'The tab does not exist');
      await this.runTabHooks(trx, user.id);
      return this.tabResult(trx, user.id, deadline);
    });
    return out;
  }

  async deleteTab(user: Actor & { id: number }, uid: string, deadline: Deadline, ip: string): Promise<TabsResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      await trx.deleteFrom('tab_lines').where('user_id', '=', user.id).where('tab_uid', '=', uid).execute();
      const r = await trx.deleteFrom('tabs').where('user_id', '=', user.id).where('uid', '=', uid).executeTakeFirst();
      if (!Number(r.numDeletedRows ?? 0n)) throw notFound('tab-not-found', 'The tab does not exist');
      await removeElements(trx, user.id, [uid]);
      await this.runTabHooks(trx, user.id);
      return this.tabResult(trx, user.id, deadline);
    });
    await this.audit.log(user, 'tab-deleted', uid.slice(0, 8), ip);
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
      const c = await this.ensureElements(trx, user.id);
      if (!c.doc.lines.some((l) => l.uid === lineUid)) throw notFound();
      const valid = new Set((await this.tabs(trx, user.id)).tabs.map((t) => t.uid));
      await trx.deleteFrom('tab_lines').where('user_id', '=', user.id).where('line_uid', '=', lineUid).execute();
      for (const t of tabUids.filter((u) => valid.has(u))) await trx.insertInto('tab_lines').values({ user_id: user.id, tab_uid: t, line_uid: lineUid }).execute();
      await this.runTabHooks(trx, user.id);
      return this.tabResult(trx, user.id, deadline);
    });
    return out;
  }

  /** The lines of a tab, all at once (the tab's own «add lines» list: archived lines included) */
  async setTabLines(user: Actor & { id: number }, tabUid: string, lineUids: string[], deadline: Deadline): Promise<TabsResponse> {
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      if (!(await this.tabs(trx, user.id)).tabs.some((t) => t.uid === tabUid)) throw notFound('tab-not-found', 'The tab does not exist');
      const c = await this.ensureElements(trx, user.id);
      const lines = new Set(c.doc.lines.map((l) => l.uid));
      await trx.deleteFrom('tab_lines').where('user_id', '=', user.id).where('tab_uid', '=', tabUid).execute();
      for (const l of [...new Set(lineUids)].filter((u) => lines.has(u))) await trx.insertInto('tab_lines').values({ user_id: user.id, tab_uid: tabUid, line_uid: l }).execute();
      await this.runTabHooks(trx, user.id);
      return this.tabResult(trx, user.id, deadline);
    });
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

  /**
   * The plan as ONE format 8 file of any admitted size (owner's request «Descargar un solo YAML
   * completo»): tabs, priorities and every progress field included; never the files themselves. With
   * `privateSections` (the owner's private export) the share history, the notes (active and archived)
   * and the authorised S3 references are added under `private:`.
   */
  async yaml(userId: number, header: string[] = [], opts: { private?: boolean; userUid?: string } = {}): Promise<string> {
    const q = this.db.kysely;
    const c = await this.compiled(q, userId);
    const states = await this.states(q, userId);
    const ft = await this.fileTabs(q, userId);
    const privateSections = opts.private && opts.userUid ? await readAccountPrivate(q, userId, opts.userUid) : undefined;
    return renderYaml(c.doc, { states, tabs: ft.tabs, lineTabs: ft.lineTabs, header, schemaPath: undefined, ...(privateSections ? { privateSections } : {}) });
  }

  /**
   * The same file as yaml(), as chunks rendered one line at a time (the Word for an assistant writes
   * them as it goes: the YAML of a huge plan is never one string), with the revision it was read at.
   */
  async yamlChunks(userId: number): Promise<{ rev: number; planUid: string; chunks: Iterable<string> }> {
    const q = this.db.kysely;
    const c = await this.compiled(q, userId);
    const states = await this.states(q, userId);
    const ft = await this.fileTabs(q, userId);
    return { rev: c.rev, planUid: c.doc.plan.uid, chunks: { [Symbol.iterator]: () => renderYamlChunks(c.doc, { states, tabs: ft.tabs, lineTabs: ft.lineTabs }) } };
  }

  /** Current document with its tabs (what a «mode: update» upload is merged into) */
  private async currentWithTabs(q: Q, userId: number): Promise<PlanDocument> {
    const c = await this.compiled(q, userId);
    const ft = await this.fileTabs(q, userId);
    const doc = structuredClone(c.doc);
    doc.tabs = ft.tabs;
    for (const l of doc.lines) l.tabs = ft.lineTabs[l.uid] ?? [];
    return doc;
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
  private async loadUpload(userId: number, files: readonly PartFile[], asked: UploadIntent | null, q: Q = this.db.kysely) {
    const c = await this.compiled(q, userId);
    const current = await this.currentWithTabs(q, userId);
    // The progress the file declares is checked against the current one (steps it does not mention)
    const states = await this.states(q, userId);
    const now = new Date();
    const limits = { maxSteps: this.cfg.maxSteps, maxBytes: this.cfg.maxUploadBytes };
    // A new plan starts from nothing: no identities nor progress are taken from the one it replaces by key
    const asNew = () => loadPlanParts(files, null, { now, previous: null, states: {}, ...limits });
    const asUpdate = () => loadPlanParts(files, current, { now, previous: c.def, states, ...limits });
    let r = asked === 'replace' ? asNew() : asUpdate();
    const sameOrEmpty = (x: typeof r) => !c.doc.lines?.length || !x.document?.plan?.uid || !c.doc.plan?.uid || x.document.plan.uid === c.doc.plan.uid;
    const intent: UploadIntent = asked ?? (r.declaredMode === 'update' || sameOrEmpty(r) ? 'modify' : 'replace');
    if (!asked && intent === 'replace') r = asNew();
    if (intent === 'replace' && r.declaredMode === 'update')
      throw unprocessable('upload-intent', 'This file only changes some lines: use «Modify the current plan»', { params: { expected: 'modify' } });
    if (intent === 'modify' && r.declaredMode === 'full' && r.ok && !sameOrEmpty(r))
      throw unprocessable('upload-intent', 'This file is another plan: use «Replace the whole plan»', { params: { expected: 'replace' } });
    return { c, r, intent, hash: deliveryDigestOf(files, intent), current };
  }

  /**
   * Limits of a delivery with their own codes (AP2_LIMITE_YAML, AP2_LIMITE_NODOS, AP2_IMPORTACION_QA):
   * the YAML bytes (413 upload-too-large), the nodes of one file (422 plan-limit, scope file, with the
   * file) and of the combined plan (422 plan-limit, scope plan). The issues travel with the error.
   */
  private checkDeliveryLimits(r: { issues: readonly Issue[]; files: readonly string[] }): void {
    const bytes = r.issues.find((i) => i.code === 'yaml-bytes-exceeded');
    if (bytes) throw new AppError(413, 'upload-too-large', 'The YAML is larger than allowed', { params: { max: Number(bytes.params['max'] ?? this.cfg.maxUploadBytes), ...(bytes.params['file'] ? { file: String(bytes.params['file']) } : {}) }, issues: [...r.issues] });
    const file = r.issues.find((i) => i.code === 'file-nodes-exceeded');
    if (file) throw unprocessable('plan-limit', 'A file has more nodes than allowed', { params: { scope: 'file', max: Number(file.params['max'] ?? 0), count: Number(file.params['count'] ?? 0), file: String(file.params['file'] ?? r.files[0] ?? '') }, issues: [...r.issues] });
    const plan = r.issues.find((i) => i.code === 'plan-nodes-exceeded');
    if (plan) throw unprocessable('plan-limit', 'The plan has more nodes than allowed', { params: { scope: 'plan', max: Number(plan.params['max'] ?? 0), count: Number(plan.params['count'] ?? 0) }, issues: [...r.issues] });
  }

  /** Deletions a delivery makes, each with its consequences (explicit `delete:` and elements a whole same-plan file leaves out) */
  private deletionsOf(r: { update: { deleted: DeletionReport[] } | null }, manifest: readonly ManifestItem[], intent: UploadIntent): DeletionReport[] {
    if (intent === 'replace') return [];
    const out = [...(r.update?.deleted ?? [])];
    const known = new Set(out.map((d) => d.uid));
    for (const m of manifest) {
      if (m.op !== 'delete' || m.kind === 'plan' || known.has(m.uid)) continue;
      out.push({ kind: m.kind === 'tab' ? 'tab' : m.kind === 'group' ? 'group' : m.kind === 'line' ? 'line' : 'step', uid: m.uid, id: m.id, name: m.title || m.id, steps: [], moved: [], detached: [] });
    }
    return out;
  }

  /**
   * An assistant's YAML is a proposal (AP2_DOCX_VALIDAR_CAMBIOS): it may only change the plan it was
   * asked about and never the owner's records (share links, notes, stored objects).
   */
  private checkProposalScope(r: { privateSections: unknown; document: PlanDocument | null }, c: Compiled, intent: UploadIntent, files: readonly PartFile[]): void {
    // Any root «private:» key at all, even one whose items would be dropped as invalid
    if (r.privateSections || files.some((f) => /^private\s*:/m.test(f.text))) throw unprocessable('proposal-scope', 'An assistant proposal cannot carry private records', { params: { field: 'private' } });
    if (intent === 'modify' && r.document && c.doc.plan?.uid && r.document.plan.uid !== c.doc.plan.uid) throw unprocessable('proposal-scope', 'The proposal is for another plan', { params: { field: 'plan.uid' } });
  }

  async preview(user: { id: number; uid: string }, up: UploadFiles, asked: UploadIntent | null, source: 'upload' | 'assistant' = 'upload'): Promise<UploadPreviewResponse> {
    const { c, r, intent, hash, current } = await this.loadUpload(user.id, up.files, asked);
    this.checkDeliveryLimits(r);
    if (!r.ok || !r.document || !r.definition) throw unprocessable('plan-invalid', 'The file has problems', { issues: r.issues, llm: llmText(r.issues, r.files) });
    if (source === 'assistant') this.checkProposalScope(r, c, intent, up.files);
    const q = this.db.kysely;
    const states = await this.states(q, user.id);
    const files = await this.attachments.orphansOf(q, user.id, stepUidsOf(r.definition), new Set(r.document.lines.map((l) => l.uid)));
    const summary = summarizeChanges(c.def, r.definition, states, files.perStep);
    const manifest = buildManifest(c.doc.lines?.length || intent === 'modify' ? current : null, r.document);
    const manifestDigest = manifestDigestOf(manifest);
    const deletions = this.deletionsOf(r, manifest, intent);
    const payload = { document: r.document, mode: r.mode, privateSections: r.privateSections ?? null, deletions, files: r.files, issues: r.issues.filter((i) => i.severity === 'warning') };
    const staged = await this.proposals.create(q, { userId: user.id, planUid: c.doc.plan.uid, baseRev: c.rev, digest: hash, manifestDigest, intent, source, bytes: up.bytes, payload, manifest });
    const privateReport = r.privateSections ? mergePrivateSections(await readAccountPrivate(q, user.id, user.uid), r.privateSections, { now: Date.now(), userUid: user.uid, knownOwnerUids: new Set([...stepUidsOf(r.definition), ...r.document.lines.map((l) => l.uid), r.document.plan.uid]) }).report : null;
    return {
      token: staged.token,
      mode: r.mode,
      intent,
      files: r.files,
      bytes: up.bytes,
      issues: r.issues.filter((i) => i.severity !== 'info' || i.code === 'format-english'),
      summary,
      // Steps as written in the file (a repeated step counts once, as in the administration)
      stats: { lines: r.document.lines.length, steps: r.document.lines.reduce((n, l) => n + l.steps.length, 0), tabs: r.definition.tabs.length },
      filesLost: files.uids.length,
      replace: intent === 'replace' ? await this.contentOf(q, user.id, c) : null,
      deletions,
      manifest: { digest: manifestDigest, total: manifest.length, items: manifest.slice(0, PLATFORM.proposals.manifestPreviewMax), source },
      private: privateReport,
      rev: c.rev,
      expiresAt: staged.record.expiresAt,
    };
  }

  /**
   * Applies a previewed delivery (AP2_YAML_PARTES_IMPORTAR, AP2_ACTUALIZAR_SIN_BORRAR,
   * AP2_DOCX_VALIDAR_CAMBIOS): the files are the ones stored with the preview (a client that sends
   * them again must send the same bytes), the plan must still be at the previewed revision, every
   * deletion must be confirmed by uid, and the whole set is written in one transaction.
   */
  async apply(user: Actor & { id: number; uid: string }, body: UploadApplyInput, deadline: Deadline, ip: string): Promise<PlanChangeResponse & { private?: PrivateMergeReport | null }> {
    const prop = await this.proposals.open(this.db.kysely, user.id, body.token);
    if (body.upload) {
      const again = deliveryDigestOf(body.upload.files, body.intent ?? prop.intent);
      if (again !== prop.digest || (body.intent && body.intent !== prop.intent)) throw uploadToken();
    }
    if (body.approve !== undefined && body.approve !== prop.manifestDigest) throw proposalChanged('approval');
    if (prop.source === 'assistant' && body.approve === undefined) throw proposalChanged('approval');
    const intent = prop.intent;
    const pay = prop.payload;
    // The document the preview validated, with the uids it assigned (never a reload with new ones)
    const r = loadPlanDocument(pay.document, { now: new Date(), maxSteps: this.cfg.maxSteps });
    if (!r.ok || !r.document || !r.definition) throw unprocessable('plan-invalid', 'The file has problems', { issues: r.issues, llm: llmText(r.issues, pay.files) });
    const split = splitDocument(r.document, r.definition);
    const def = r.definition;
    const document = pay.document;
    const out = await withAccount(this.db, user.id, deadline.remaining(), async (trx) => {
      const row = await this.planRow(trx, user.id);
      // The plan changed after the preview (another device, another tab): preview again
      if (row.rev !== prop.baseRev) throw uploadToken();
      if (row.doc?.plan?.uid !== prop.planUid) throw proposalChanged('plan');
      const c = await this.compiled(trx, user.id);
      const manifest = buildManifest(c.doc.lines?.length || intent === 'modify' ? await this.currentWithTabs(trx, user.id) : null, document);
      if (manifestDigestOf(manifest) !== prop.manifestDigest) throw proposalChanged('manifest');
      // Replacing a plan with content: both confirmations, checked here, against the plan as it is now
      if (intent === 'replace') {
        const content = await this.contentOf(trx, user.id, c);
        if (content.confirm && !REPLACE_CONFIRMATIONS.every((x) => body.confirmations.includes(x)))
          throw badRequest('replace-unconfirmed', 'Replacing the whole plan needs both confirmations', { params: { needed: REPLACE_CONFIRMATIONS.join(',') } });
      }
      // AP2_ACTUALIZAR_SIN_BORRAR: every deletion confirmed by its uid, never by the absence of an element
      const deletions = pay.deletions;
      const confirmed = new Set(body.deletions ?? []);
      const missing = deletions.filter((d) => !confirmed.has(d.uid));
      if (missing.length) throw badRequest('delete-unconfirmed', 'The deletions of this upload were not confirmed', { params: { count: deletions.length, missing: missing.length } });
      await this.backup(trx, user.id, 'upload');
      const newRev = row.rev + 1;
      await this.saveDocument(trx, user.id, split.document, newRev);
      await this.replaceTabs(trx, user.id, split.tabs, split.lineTabs, pay.mode === 'update' ? new Set(split.document.lines.map((l) => l.uid)) : null);
      const steps = stepUidsOf(def);
      const gone = await this.cascade(trx, user.id, steps, new Set(split.document.lines.map((l) => l.uid)));
      const synced = await syncPlanElements(trx, user.id, def, newRev, null);
      await removeDependents(trx, user.id, synced.removed.map((e) => e.uid));
      await this.applyDeclared(trx, user.id, split.states, def);
      await rebuildXorOccupancy(trx, user.id, r.plan, await this.states(trx, user.id));
      // The owner's private sections of a full export (share history, notes, references): merged, never duplicated
      const privateReport = pay.privateSections ? await importAccountPrivate(trx, this.catalog, user.id, user.uid, pay.privateSections, new Set([...steps, ...split.document.lines.map((l) => l.uid), split.document.plan.uid])) : null;
      await this.runWriteHooks({ trx, userId: user.id, rev: newRev, reason: 'upload', plan: r.plan, def, touched: [] });
      await this.proposals.markUsed(trx, prop.id);
      let head = await appendChange(trx, user.id, { kind: 'plan', rev: newRev, ops: null, reason: 'upload' }, []);
      if (gone.files.uids.length) head = await this.appendFiles(trx, user.id, gone.files.uids);
      head = await this.appendTabs(trx, user.id);
      deadline.check();
      await keepOpResult(trx, user.id, { ...head, rev: newRev, ...(privateReport ? { private: privateReport } : {}) });
      return { head, rev: newRev, objects: gone.files.objects, privateReport };
    });
    this.cache.delete(user.id);
    await this.attachments.deleteObjects(out.objects);
    await this.audit.log(user, intent === 'replace' ? 'plan-replace' : 'plan-upload', `${pay.mode}${pay.files.length > 1 ? ` (${pay.files.length} files)` : ''}: ${def.lanes.length} lines, ${def.tasks.length} steps${prop.source === 'assistant' ? ' (assistant)' : ''}`, ip);
    return { ...out.head, rev: out.rev, ...(out.privateReport ? { private: out.privateReport } : {}) };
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

  /**
   * Progress declared in a file («state»): applied to those steps with the same merge as the core
   * (applyDeclaredState: v7 fields and every v8 field — phase, decisions, contributions, money,
   * occurrences, attempts); the steps the file does not declare keep theirs.
   */
  private async applyDeclared(trx: Transaction<Database>, userId: number, declared: Record<string, DeclaredState>, def: PlanDefinition): Promise<void> {
    if (!Object.keys(declared).length) return;
    const states = await this.states(trx, userId);
    const tasks = new Map(def.tasks.map((t) => [t.uid, t]));
    const now = nowIso();
    for (const [uid, d] of Object.entries(declared)) {
      const prev = states[uid];
      const rec = applyDeclaredState(prev, d, now);
      // A step declared done has its whole checklist done (APP_CHECKLIST: never done with items pending)
      const items = tasks.get(uid)?.checklist ?? null;
      const leaves = items ? checklistLeaves(items) : [];
      const list = d.checklist ?? (rec.checked && d.checked && items ? leaves : prev?.checklist);
      if (list?.length) {
        const kept = list.filter((x) => leaves.includes(x));
        if (kept.length) rec.checklist = kept;
        else delete rec.checklist;
      } else delete rec.checklist;
      if (sameProgress(prev, rec)) continue;
      await this.upsertState(trx, userId, uid, rec, (prev?.version ?? 0) + 1, false, prev);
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
      const savedTabs = parseJson<{ tabs: TabDoc[]; lineTabs: Record<string, string[]> }>(b.tabs, { tabs: [], lineTabs: {} });
      // The plan being replaced becomes the backup (restoring twice goes back)
      await this.backup(trx, user.id, 'restore');
      const row = await this.planRow(trx, user.id);
      const newRev = row.rev + 1;
      await this.saveDocument(trx, user.id, load.document, newRev);
      const keyToUid = new Map(savedTabs.tabs.map((t) => [t.id, t.uid]));
      const lineTabs: Record<string, string[]> = {};
      for (const [line, keys] of Object.entries(savedTabs.lineTabs)) lineTabs[line] = keys.map((k) => keyToUid.get(k)).filter((u): u is string => !!u);
      await this.replaceTabs(trx, user.id, savedTabs.tabs, lineTabs, null);
      await trx.deleteFrom('node_state').where('user_id', '=', user.id).execute();
      await trx.deleteFrom('occurrence_results').where('user_id', '=', user.id).execute();
      const keep = stepUidsOf(load.definition);
      for (const [uid, rec] of Object.entries(savedStates)) if (keep.has(uid)) await this.upsertState(trx, user.id, uid, rec, (rec.version ?? 0) + 1, false, {} as NodeRecord);
      const gone = await this.cascade(trx, user.id, keep, new Set(load.document.lines.map((l) => l.uid)));
      const synced = await syncPlanElements(trx, user.id, load.definition, newRev, null);
      await removeDependents(trx, user.id, synced.removed.map((e) => e.uid));
      await rebuildXorOccupancy(trx, user.id, load.plan, await this.states(trx, user.id));
      await this.runWriteHooks({ trx, userId: user.id, rev: newRev, reason: 'restore', plan: load.plan, def: load.definition, touched: [] });
      let head = await appendChange(trx, user.id, { kind: 'plan', rev: newRev, ops: null, reason: 'restore' }, []);
      if (gone.files.uids.length) head = await this.appendFiles(trx, user.id, gone.files.uids);
      head = await this.appendTabs(trx, user.id);
      deadline.check();
      return { head, rev: newRev, objects: gone.files.objects };
    });
    this.cache.delete(user.id);
    await this.attachments.deleteObjects(out.objects);
    await this.audit.log(user, 'plan-restore', '', ip);
    return { ...out.head, rev: out.rev };
  }

  /* ───────── accounts ───────── */

  /** Everything an account owns (inside the transaction that deletes it) */
  /** Returns the uid of the account: its files are deleted from the storage after the transaction */
  async deleteUserData(trx: Transaction<Database>, userId: number): Promise<string> {
    const userUid = await this.attachments.deleteUser(trx, userId);
    for (const t of [
      'api_tokens',
      'password_resets',
      'plan_backups',
      'node_state',
      'line_state',
      'tab_lines',
      'tabs',
      'changes',
      'push_subscriptions',
      'notifications_sent',
      'ip_users',
      'shares',
      'notes',
      'operations',
      'devices',
      'device_prefs',
      'sync_anchors',
      // v8 · server area
      'occurrence_results',
      'goal_periods',
      'state_audit',
      'xor_occupancy',
      'timer_jobs',
      'reminder_jobs',
      'plan_proposals',
      'search_docs',
      'assistant_drafts',
      'plan_elements',
    ] as const)
      await trx.deleteFrom(t).where('user_id', '=', userId).execute();
    await trx.deleteFrom('plans').where('user_id', '=', userId).execute();
    this.cache.delete(userId);
    return userUid;
  }

  forget(userId: number): void {
    this.cache.delete(userId);
  }
}

/** The answer of a progress intent */
function intentAnswer(head: Head, records: Record<string, Record2>, r: ReturnType<typeof planIntent>): IntentResponse {
  return {
    ...head,
    records,
    msg: r.msg,
    ...(r.needsInput ? { needsInput: true } : {}),
    ...(r.needsLateConfirm ? { needsLateConfirm: true } : {}),
    ...(r.loopRestarted ? { loopRestarted: r.loopRestarted } : {}),
  };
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
      case 'step.create':
        if (op.uid) out.add(op.uid);
        out.add(op.line);
        break;
      case 'step.update':
      case 'step.delete':
        out.add(op.uid);
        break;
      case 'step.move':
        out.add(op.uid);
        out.add(op.line);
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
