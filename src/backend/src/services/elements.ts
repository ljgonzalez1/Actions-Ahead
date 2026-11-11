import type { PlanDefinition } from '@plan/core';
import type { Transaction } from 'kysely';
import type { Database } from '../db/schema.ts';
import { AppError } from './errors.ts';

/**
 * The identity projection of a plan (AP2_UID_DB, AP2_INSTANCIA_NUEVA): one row per element (plan,
 * tab, line, group, step — repeat instances included) keyed by (account, uid), with a unique (account,
 * kind, key). It is rewritten inside the same transaction as every write of the plan, so progress,
 * history, attachments, tab links and search documents can point at it with foreign keys by uid
 * (deferred: checked at commit). A rename or a move keeps the uid, so everything that points at the
 * element stays attached to it. A duplicate uid or key that slipped past the validation of the core is
 * refused by the database (409 «uid-duplicate») and nothing is written.
 *
 * `plans.elements_rev` says which revision the rows describe: a write that finds another value rebuilds
 * them from the document (a fresh account, an imported database, a restore).
 */

export type ElementKind = 'plan' | 'tab' | 'line' | 'group' | 'step';

export interface ElementRow {
  uid: string;
  kind: ElementKind;
  key: string;
  parent: string | null;
}

/** Rows written per statement (PostgreSQL accepts 65 535 parameters; 5 per row) */
const CHUNK = 2000;
const PLAN_KEY = 'plan';
const UNIQUE_VIOLATION = '23505';

export const uidDuplicate = (detail: string) => new AppError(409, 'uid-duplicate', 'Two elements of the plan have the same identity: the change was not saved', { params: { detail: detail.slice(0, 120) } });

/** The elements a definition has (tabs live in their own table and are added by the caller) */
export function listDefinitionElements(def: PlanDefinition): ElementRow[] {
  const out: ElementRow[] = [{ uid: def.uid, kind: 'plan', key: PLAN_KEY, parent: null }];
  const laneUid = new Map(def.lanes.map((l) => [l.id, l.uid]));
  const groupUid = new Map((def.groups ?? []).map((g) => [g.id, g.uid]));
  for (const l of def.lanes) out.push({ uid: l.uid, kind: 'line', key: l.id, parent: def.uid });
  for (const g of def.groups ?? []) out.push({ uid: g.uid, kind: 'group', key: g.id, parent: (g.parent ? groupUid.get(g.parent) : undefined) ?? def.uid });
  for (const t of def.tasks) out.push({ uid: t.uid, kind: 'step', key: t.id, parent: laneUid.get(t.lane) ?? def.uid });
  return out;
}

const same = (a: ElementRow, b: ElementRow): boolean => a.kind === b.kind && a.key === b.key && a.parent === b.parent;

export interface ElementDiff {
  added: ElementRow[];
  removed: ElementRow[];
  changed: ElementRow[];
}

/** What changes between two sets of elements (by uid) */
export function diffElements(before: readonly ElementRow[], after: readonly ElementRow[]): ElementDiff {
  const prev = new Map(before.map((e) => [e.uid, e]));
  const next = new Map(after.map((e) => [e.uid, e]));
  const out: ElementDiff = { added: [], removed: [], changed: [] };
  for (const e of after) {
    const p = prev.get(e.uid);
    if (!p) out.added.push(e);
    else if (!same(p, e)) out.changed.push(e);
  }
  for (const e of before) if (!next.has(e.uid)) out.removed.push(e);
  return out;
}

function isUniqueViolation(e: unknown): e is { code: string; detail?: string; message?: string } {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === UNIQUE_VIOLATION;
}

async function readRows(trx: Transaction<Database>, userId: number): Promise<ElementRow[]> {
  const rows = await trx.selectFrom('plan_elements').select(['uid', 'kind', 'element_key', 'parent_uid']).where('user_id', '=', userId).execute();
  return rows.map((r) => ({ uid: r.uid, kind: r.kind as ElementKind, key: r.element_key, parent: r.parent_uid }));
}

async function readTabs(trx: Transaction<Database>, userId: number, planUid: string): Promise<ElementRow[]> {
  const rows = await trx.selectFrom('tabs').select(['uid', 'tab_key']).where('user_id', '=', userId).execute();
  return rows.map((t) => ({ uid: t.uid, kind: 'tab', key: t.tab_key, parent: planUid }));
}

async function applyDiff(trx: Transaction<Database>, userId: number, d: ElementDiff): Promise<void> {
  const gone = [...d.removed, ...d.changed].map((e) => e.uid);
  for (let i = 0; i < gone.length; i += CHUNK) await trx.deleteFrom('plan_elements').where('user_id', '=', userId).where('uid', 'in', gone.slice(i, i + CHUNK)).execute();
  const put = [...d.changed, ...d.added];
  try {
    for (let i = 0; i < put.length; i += CHUNK)
      await trx
        .insertInto('plan_elements')
        .values(put.slice(i, i + CHUNK).map((e) => ({ user_id: userId, uid: e.uid, kind: e.kind, element_key: e.key, parent_uid: e.parent })))
        .execute();
  } catch (e) {
    if (isUniqueViolation(e)) throw uidDuplicate(e.detail ?? e.message ?? '');
    throw e;
  }
}

export interface SyncResult {
  /** Uids that stopped existing (their dependent rows must go in the same transaction) */
  removed: ElementRow[];
  full: boolean;
}

/**
 * Brings the projection to the revision `rev` of the plan. With the elements of the previous revision
 * (`previous`, from the compiled plan the write started from) and a projection that describes it, only
 * the differences are written; otherwise the stored rows are read and compared (tabs included).
 */
export async function syncPlanElements(trx: Transaction<Database>, userId: number, def: PlanDefinition, rev: number, previous: { def: PlanDefinition | null; rev: number } | null): Promise<SyncResult> {
  const row = await trx.selectFrom('plans').select(['elements_rev']).where('user_id', '=', userId).executeTakeFirst();
  const storedRev = Number(row?.elements_rev ?? -1);
  const next = listDefinitionElements(def);
  let diff: ElementDiff;
  let full = false;
  if (previous?.def && storedRev === previous.rev) {
    diff = diffElements(listDefinitionElements(previous.def), next);
  } else {
    full = true;
    const tabs = await readTabs(trx, userId, def.uid);
    diff = diffElements(await readRows(trx, userId), [...next, ...tabs]);
  }
  // The plan element of a replaced plan (another uid): its tabs move under the new one
  if (diff.removed.some((e) => e.kind === 'plan') && !full) {
    const tabs = await readTabs(trx, userId, def.uid);
    const before = await readRows(trx, userId);
    diff = diffElements(before, [...next, ...tabs]);
    full = true;
  }
  await applyDiff(trx, userId, diff);
  await trx.updateTable('plans').set({ elements_rev: rev }).where('user_id', '=', userId).execute();
  return { removed: diff.removed, full };
}

/** The projection describes the stored revision (a write that adds children of elements needs it) */
export async function ensurePlanElements(trx: Transaction<Database>, userId: number, def: PlanDefinition | null, rev: number): Promise<void> {
  if (!def) return;
  const row = await trx.selectFrom('plans').select(['elements_rev']).where('user_id', '=', userId).executeTakeFirst();
  if (Number(row?.elements_rev ?? -1) === rev) return;
  await syncPlanElements(trx, userId, def, rev, null);
}

/** A tab was created or renamed (its key) */
export async function putTabElement(trx: Transaction<Database>, userId: number, planUid: string, uid: string, key: string): Promise<void> {
  try {
    await trx.deleteFrom('plan_elements').where('user_id', '=', userId).where('uid', '=', uid).execute();
    await trx.insertInto('plan_elements').values({ user_id: userId, uid, kind: 'tab', element_key: key, parent_uid: planUid }).execute();
  } catch (e) {
    if (isUniqueViolation(e)) throw uidDuplicate(e.detail ?? e.message ?? '');
    throw e;
  }
}

export async function removeElements(trx: Transaction<Database>, userId: number, uids: readonly string[]): Promise<void> {
  for (let i = 0; i < uids.length; i += CHUNK) await trx.deleteFrom('plan_elements').where('user_id', '=', userId).where('uid', 'in', uids.slice(i, i + CHUNK)).execute();
}

/**
 * Rows of the server area that belong to elements that stopped existing (same transaction as the
 * write: the deferred foreign keys check it at commit).
 */
export async function removeDependents(trx: Transaction<Database>, userId: number, uids: readonly string[]): Promise<void> {
  if (!uids.length) return;
  for (let i = 0; i < uids.length; i += CHUNK) {
    const part = uids.slice(i, i + CHUNK);
    await trx.deleteFrom('occurrence_results').where('user_id', '=', userId).where('node_uid', 'in', part).execute();
    await trx.deleteFrom('goal_periods').where('user_id', '=', userId).where('node_uid', 'in', part).execute();
    await trx.deleteFrom('state_audit').where('user_id', '=', userId).where('node_uid', 'in', part).execute();
    await trx.deleteFrom('xor_occupancy').where('user_id', '=', userId).where('occupant_uid', 'in', part).execute();
    await trx.deleteFrom('timer_jobs').where('user_id', '=', userId).where('node_uid', 'in', part).execute();
    await trx.deleteFrom('reminder_jobs').where('user_id', '=', userId).where('node_uid', 'in', part).execute();
    await trx.deleteFrom('search_docs').where('user_id', '=', userId).where((eb) => eb.or([eb('node_uid', 'in', part), eb('line_uid', 'in', part)])).execute();
  }
}
