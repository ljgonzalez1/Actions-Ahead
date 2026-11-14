import { PLATFORM } from '@plan/config';
import type { UploadManifestItem } from '@plan/core';
import type { Issue } from '@plan/core';
import type { DeletionReport, PartFile, PlanDocument, PrivateSections } from '@plan/core/file';
import { createHmac, randomBytes } from 'node:crypto';
import type { Db } from '../db/connection.ts';
import { nowIso, parseJson, sameSecret, sha256, type Q } from '../db/util.ts';
import { AppError, badRequest } from './errors.ts';

/**
 * Staged deliveries between their preview and their confirmation (AP2_DOCX_VALIDAR_CAMBIOS,
 * AP2_YAML_PARTES_IMPORTAR, AP2_IMPORTACION_QA). A preview stores the validated result of the delivery
 * (the document with every uid it assigned) and the canonical manifest of what it changes (by uid,
 * operation and field) in PostgreSQL, so any replica can apply it; the token the client gets back is
 * bound to the account, the target plan, the base revision, the digest of the bytes and the digest of
 * the manifest (HMAC with the session secret). Applying it re-computes the manifest against the plan as
 * it is then and refuses anything that moved: another revision (the plan changed), another byte (files
 * sent again), another plan, a manifest the person did not see.
 */

export type ManifestKind = UploadManifestItem['kind'];
export type ManifestOp = UploadManifestItem['op'];
export type ManifestItem = UploadManifestItem;

const KIND_ORDER: Record<ManifestKind, number> = { plan: 0, tab: 1, group: 2, line: 3, step: 4 };
const OP_ORDER: Record<ManifestOp, number> = { create: 0, update: 1, move: 2, delete: 3 };

type Obj = Record<string, unknown>;
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));

function changedFields(a: Obj, b: Obj, skip: ReadonlySet<string>): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => !skip.has(k) && canonical(a[k]) !== canonical(b[k])).sort();
}

const SKIP_LINE = new Set(['uid', 'steps']);
const SKIP_STEP = new Set(['uid']);
const SKIP_ELEMENT = new Set(['uid']);
const SKIP_PLAN = new Set(['uid']);

/**
 * The canonical manifest of a delivery against the current plan: every element by uid with its
 * operation and the fields that change. A step that changes line is a «move» (with its other fields).
 */
export function buildManifest(before: PlanDocument | null, after: PlanDocument): ManifestItem[] {
  const out: ManifestItem[] = [];
  const push = (kind: ManifestKind, uid: string, id: string, title: string, op: ManifestOp, fields: string[]) => out.push({ uid, kind, id, title: title.slice(0, 300), op, fields });
  const nameOf = (x: unknown): string => {
    const o = x as Obj;
    return typeof o['title'] === 'string' ? o['title'] : typeof o['name'] === 'string' ? o['name'] : '';
  };
  const diffList = <T extends { uid: string; id: string }>(kind: ManifestKind, prev: readonly T[], next: readonly T[], skip: ReadonlySet<string>) => {
    const old = new Map(prev.map((x) => [x.uid, x]));
    const now = new Map(next.map((x) => [x.uid, x]));
    for (const x of next) {
      const p = old.get(x.uid);
      if (!p) push(kind, x.uid, x.id, nameOf(x), 'create', changedFields({}, x as unknown as Obj, skip));
      else {
        const f = changedFields(p as unknown as Obj, x as unknown as Obj, skip);
        if (f.length) push(kind, x.uid, x.id, nameOf(x), 'update', f);
      }
    }
    for (const x of prev) if (!now.has(x.uid)) push(kind, x.uid, x.id, nameOf(x), 'delete', []);
  };
  const plan = changedFields((before?.plan ?? {}) as unknown as Obj, after.plan as unknown as Obj, SKIP_PLAN);
  if (!before || before.plan.uid !== after.plan.uid) push('plan', after.plan.uid, 'plan', after.plan.title, 'create', plan);
  else if (plan.length) push('plan', after.plan.uid, 'plan', after.plan.title, 'update', plan);
  diffList('tab', before?.tabs ?? [], after.tabs ?? [], SKIP_ELEMENT);
  diffList('group', before?.groups ?? [], after.groups ?? [], SKIP_ELEMENT);
  diffList('line', before?.lines ?? [], after.lines, SKIP_LINE);
  const stepsOf = (d: PlanDocument | null) => (d?.lines ?? []).flatMap((l) => l.steps.map((s) => ({ s, line: l.uid })));
  const oldSteps = new Map(stepsOf(before).map((x) => [x.s.uid, x]));
  const newSteps = stepsOf(after);
  const seen = new Set<string>();
  for (const { s, line } of newSteps) {
    seen.add(s.uid);
    const p = oldSteps.get(s.uid);
    if (!p) push('step', s.uid, s.id, s.title, 'create', changedFields({}, s as unknown as Obj, SKIP_STEP));
    else {
      const f = changedFields(p.s as unknown as Obj, s as unknown as Obj, SKIP_STEP);
      if (p.line !== line) push('step', s.uid, s.id, s.title, 'move', ['line', ...f].sort());
      else if (f.length) push('step', s.uid, s.id, s.title, 'update', f);
    }
  }
  for (const [uid, { s }] of oldSteps) if (!seen.has(uid)) push('step', uid, s.id, s.title, 'delete', []);
  return out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || OP_ORDER[a.op] - OP_ORDER[b.op] || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
}

export const manifestDigestOf = (items: readonly ManifestItem[]): string => sha256(canonical(items));

/** The digest of a delivery: what it does and the exact names and bytes of every file */
export const deliveryDigestOf = (files: readonly PartFile[], intent: string): string => sha256(`${intent}\u0000${files.map((f) => `${f.name}\n${f.text}`).join('\u0000')}`);

/**
 * The validated result of a preview: what an apply writes, exactly (a reload of the files would draw new
 * uids for the elements written without one, and the manifest the person approved would not hold).
 */
export interface ProposalPayload {
  document: PlanDocument;
  mode: 'full' | 'update';
  privateSections: PrivateSections | null;
  deletions: DeletionReport[];
  /** Names of the files, in the order of their parts */
  files: string[];
  /** Warnings of the preview (shown again with the result) */
  issues: Issue[];
}

export interface ProposalRecord {
  id: string;
  userId: number;
  planUid: string;
  baseRev: number;
  digest: string;
  manifestDigest: string;
  intent: 'replace' | 'modify';
  source: 'upload' | 'assistant';
  bytes: number;
  payload: ProposalPayload;
  manifest: ManifestItem[];
  createdAt: string;
  expiresAt: string;
}

const ID_BYTES = 18;
export const uploadToken = () => badRequest('upload-token', 'The preview expired or the plan changed: preview the file again');
export const proposalChanged = (what: string) => new AppError(409, 'proposal-changed', 'The approved proposal changed: preview it again', { params: { what } });

export class Proposals {
  constructor(
    private readonly db: Db,
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {}

  private sign(p: Pick<ProposalRecord, 'id' | 'userId' | 'planUid' | 'baseRev' | 'digest' | 'manifestDigest'>): string {
    return createHmac('sha256', `${this.secret}|proposal`).update(`${p.id}|${p.userId}|${p.planUid}|${p.baseRev}|${p.digest}|${p.manifestDigest}`).digest('base64url');
  }

  /** Stores a previewed delivery and returns its token */
  async create(q: Q, p: Omit<ProposalRecord, 'id' | 'createdAt' | 'expiresAt'>): Promise<{ token: string; record: ProposalRecord }> {
    const id = randomBytes(ID_BYTES).toString('base64url');
    const createdAt = new Date(this.now()).toISOString();
    const expiresAt = new Date(this.now() + PLATFORM.proposals.ttlMs).toISOString();
    const record: ProposalRecord = { ...p, id, createdAt, expiresAt };
    await q
      .insertInto('plan_proposals')
      .values({
        id,
        user_id: p.userId,
        plan_uid: p.planUid,
        base_rev: p.baseRev,
        digest: p.digest,
        manifest_digest: p.manifestDigest,
        intent: p.intent,
        source: p.source,
        bytes: p.bytes,
        payload: JSON.stringify(p.payload),
        manifest: JSON.stringify(p.manifest),
        created_at: createdAt,
        expires_at: expiresAt,
        used_at: null,
      })
      .execute();
    return { token: `${id}.${this.sign(record)}`, record };
  }

  /** The proposal of a token of this account (expired, used, altered or foreign: 400 upload-token) */
  async open(q: Q, userId: number, token: unknown): Promise<ProposalRecord> {
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]{16,64}$/.test(parts[0] ?? '')) throw uploadToken();
    const row = await q.selectFrom('plan_proposals').selectAll().where('id', '=', parts[0] as string).where('user_id', '=', userId).executeTakeFirst();
    if (!row || row.used_at || Date.parse(row.expires_at) <= this.now()) throw uploadToken();
    const record: ProposalRecord = {
      id: row.id,
      userId: Number(row.user_id),
      planUid: row.plan_uid,
      baseRev: Number(row.base_rev),
      digest: row.digest,
      manifestDigest: row.manifest_digest,
      intent: row.intent === 'replace' ? 'replace' : 'modify',
      source: row.source === 'assistant' ? 'assistant' : 'upload',
      bytes: Number(row.bytes),
      payload: parseJson<ProposalPayload>(row.payload, { document: { format: '', plan: { uid: '', title: '' }, lines: [] } as unknown as PlanDocument, mode: 'full', privateSections: null, deletions: [], files: [], issues: [] }),
      manifest: parseJson<ManifestItem[]>(row.manifest, []),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
    if (!sameSecret(this.sign(record), parts[1] ?? '')) throw uploadToken();
    return record;
  }

  /** The manifest of a staged preview of this account, paged (a list of any size can be gone through) */
  async changes(q: Q, userId: number, token: unknown, offset: number, limit: number): Promise<{ total: number; offset: number; items: ManifestItem[] }> {
    const p = await this.open(q, userId, token);
    return { total: p.manifest.length, offset, items: p.manifest.slice(offset, offset + limit) };
  }

  /** Used once: its payload is dropped in the same transaction as the write that applied it */
  async markUsed(q: Q, id: string): Promise<void> {
    await q.updateTable('plan_proposals').set({ used_at: nowIso(), payload: '{}' }).where('id', '=', id).execute();
  }

  async prune(): Promise<number> {
    const cutoff = new Date(this.now() - PLATFORM.proposals.ttlMs).toISOString();
    const r = await this.db.kysely.deleteFrom('plan_proposals').where('expires_at', '<', cutoff).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0n);
  }
}
