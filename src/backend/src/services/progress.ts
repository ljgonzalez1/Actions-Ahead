import type { NodeRecord } from '@plan/core';
import { OCCURRENCE_KEY_PATTERN, OCCURRENCE_STATUSES, type OccurrenceResult, type OccurrenceStatus } from '@plan/core';
import type { Transaction } from 'kysely';
import type { Database } from '../db/schema.ts';
import { nowIso, parseJson, toBool, type Q } from '../db/util.ts';

/**
 * Persistence of the progress of every step (AP2_HACIENDO_MODELO, AP2_CANCELAR_NODO, AP2_FORZAR_ESTADO,
 * AP2_DEC_*, AP2_PARCIAL_MODELO, AP2_DINERO_MODELO, AP2_BUCLE_SALIDA, AP2_REC_CUMPLIMIENTO): the basic
 * columns of `node_state`, the other fields of `NodeRecord` in one JSON column (`progress_json`) and the
 * result of every occurrence of a series in its own row of `occurrence_results` (one row per account +
 * step uid + occurrence key: recording the same result again never makes a second one).
 */

export type StoredRecord = NodeRecord & { version: number };

/** The progress fields kept in `progress_json` (occurrences have their own table) */
const PROGRESS_FIELDS = ['phase', 'startedAt', 'phaseAt', 'chosen', 'discarded', 'closed', 'contributions', 'money', 'attempts', 'exception'] as const;
type ProgressField = (typeof PROGRESS_FIELDS)[number];
type ProgressPart = Pick<NodeRecord, ProgressField>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const PHASES = new Set(['doing', 'cancelled', 'failed']);

/** The v0.8.1 fields of a record as stored (null when it has none) */
export function packProgress(rec: NodeRecord): string | null {
  const out: Record<string, unknown> = {};
  for (const k of PROGRESS_FIELDS) {
    const v = rec[k];
    if (v === undefined || v === null || (Array.isArray(v) && !v.length) || v === false) continue;
    out[k] = v;
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

/** The v0.8.1 fields read back (only well-typed values: a broken column never breaks the plan) */
export function unpackProgress(text: string | null | undefined): Partial<ProgressPart> {
  const raw = parseJson<unknown>(text, null);
  if (!isObject(raw)) return {};
  const out: Partial<ProgressPart> = {};
  if (typeof raw['phase'] === 'string' && PHASES.has(raw['phase'])) out.phase = raw['phase'] as NonNullable<NodeRecord['phase']>;
  if (typeof raw['startedAt'] === 'string') out.startedAt = raw['startedAt'];
  if (typeof raw['phaseAt'] === 'string') out.phaseAt = raw['phaseAt'];
  for (const k of ['chosen', 'discarded'] as const) {
    const v = raw[k];
    if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
  }
  if (raw['closed'] === true) out.closed = true;
  if (Array.isArray(raw['contributions'])) out.contributions = raw['contributions'].filter(isObject) as unknown as NodeRecord['contributions'];
  if (Array.isArray(raw['money'])) out.money = raw['money'].filter(isObject) as unknown as NodeRecord['money'];
  if (Array.isArray(raw['attempts'])) out.attempts = raw['attempts'].filter(isObject) as unknown as NodeRecord['attempts'];
  if (isObject(raw['exception']) && Array.isArray(raw['exception']['rules'])) out.exception = raw['exception'] as unknown as NodeRecord['exception'];
  return out;
}

const isStatus = (v: string): v is OccurrenceStatus => (OCCURRENCE_STATUSES as readonly string[]).includes(v);

/** Every stored record of an account, by step uid (basic columns + progress fields + occurrence results) */
export async function readStates(q: Q, userId: number): Promise<Record<string, StoredRecord>> {
  const [rows, occ] = await Promise.all([
    q.selectFrom('node_state').selectAll().where('user_id', '=', userId).execute(),
    q.selectFrom('occurrence_results').select(['node_uid', 'occ_key', 'status', 'at', 'updated_at']).where('user_id', '=', userId).execute(),
  ]);
  const byNode = new Map<string, Record<string, OccurrenceResult>>();
  for (const o of occ) {
    if (!isStatus(o.status)) continue;
    let m = byNode.get(o.node_uid);
    if (!m) byNode.set(o.node_uid, (m = {}));
    m[o.occ_key] = { status: o.status, at: o.at, updatedAt: o.updated_at };
  }
  const out: Record<string, StoredRecord> = {};
  for (const r of rows) {
    const rec: StoredRecord = {
      checked: toBool(r.checked),
      choice: r.choice,
      value: r.value,
      iteration: r.iteration,
      doneAt: r.done_at,
      failedAck: r.failed_ack,
      updatedAt: r.updated_at,
      version: Number(r.version ?? 1),
      ...(r.checklist ? { checklist: parseJson<string[]>(r.checklist, []).filter((x) => typeof x === 'string') } : {}),
      ...unpackProgress(r.progress_json),
    };
    const o = byNode.get(r.node_uid);
    if (o) rec.occurrences = o;
    out[r.node_uid] = rec;
  }
  return out;
}

/**
 * Writes the record of one step (inside the account's transaction). `prev` is what was stored: only
 * the occurrence results that changed are written.
 */
export async function writeState(trx: Transaction<Database>, userId: number, nodeUid: string, rec: NodeRecord, version: number, late: boolean, prev?: NodeRecord): Promise<void> {
  const row = {
    user_id: userId,
    node_uid: nodeUid,
    checked: rec.checked,
    choice: rec.choice,
    value: rec.value,
    iteration: rec.iteration,
    done_at: rec.doneAt,
    failed_ack: rec.failedAck,
    late,
    version,
    updated_at: rec.updatedAt ?? nowIso(),
    checklist: rec.checklist?.length ? JSON.stringify(rec.checklist) : null,
    progress_json: packProgress(rec),
  };
  const { user_id: _u, node_uid: _n, ...set } = row;
  void _u;
  void _n;
  await trx
    .insertInto('node_state')
    .values(row)
    .onConflict((oc) => oc.columns(['user_id', 'node_uid']).doUpdateSet(set))
    .execute();
  await writeOccurrences(trx, userId, nodeUid, rec.occurrences ?? {}, prev?.occurrences ?? null);
}

/** One row per occurrence key: upserted when it changed, removed when the record no longer has it */
async function writeOccurrences(trx: Transaction<Database>, userId: number, nodeUid: string, next: Readonly<Record<string, OccurrenceResult>>, prev: Readonly<Record<string, OccurrenceResult>> | null): Promise<void> {
  const before = prev ?? (await readOccurrences(trx, userId, nodeUid));
  const now = nowIso();
  for (const [key, r] of Object.entries(next)) {
    if (!OCCURRENCE_KEY_PATTERN.test(key) || !isStatus(r.status)) continue;
    const old = Object.hasOwn(before, key) ? before[key] : undefined;
    if (old && old.status === r.status && (old.at ?? null) === (r.at ?? null)) continue;
    const values = { user_id: userId, node_uid: nodeUid, occ_key: key, status: r.status, at: r.at ?? null, updated_at: r.updatedAt ?? now };
    await trx
      .insertInto('occurrence_results')
      .values(values)
      .onConflict((oc) => oc.columns(['user_id', 'node_uid', 'occ_key']).doUpdateSet({ status: values.status, at: values.at, updated_at: values.updated_at }))
      .execute();
  }
  const gone = Object.keys(before).filter((k) => !Object.hasOwn(next, k));
  if (gone.length) await trx.deleteFrom('occurrence_results').where('user_id', '=', userId).where('node_uid', '=', nodeUid).where('occ_key', 'in', gone).execute();
}

async function readOccurrences(trx: Transaction<Database>, userId: number, nodeUid: string): Promise<Record<string, OccurrenceResult>> {
  const rows = await trx.selectFrom('occurrence_results').select(['occ_key', 'status', 'at']).where('user_id', '=', userId).where('node_uid', '=', nodeUid).execute();
  const out: Record<string, OccurrenceResult> = {};
  for (const r of rows) if (isStatus(r.status)) out[r.occ_key] = { status: r.status, at: r.at };
  return out;
}

/** Records equal in everything a person can see (a declared state that changes nothing is not written again) */
export function sameProgress(a: NodeRecord | undefined, b: NodeRecord): boolean {
  if (!a) return false;
  const strip = (r: NodeRecord) => ({ ...r, updatedAt: null, version: undefined, occurrences: Object.fromEntries(Object.entries(r.occurrences ?? {}).map(([k, v]) => [k, { status: v.status, at: v.at ?? null }])) });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}
