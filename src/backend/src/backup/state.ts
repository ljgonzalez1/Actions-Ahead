import type { BackupFailureInfo, BackupIncident, BackupMode, BackupTask, BackupTaskKind, BackupTaskProgress, BackupTaskStatus } from '@plan/core';
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { parseJson } from '../db/util.ts';
import type { FailureInfo } from './failure.ts';
import type { Q } from './tables.ts';

/**
 * The state machine of the backup in the main database (AP2_BACKUP_TOGGLE): one row «main» with the
 * mode (disabled · rebuilding · available), the generation of the verified copy, the worker's lease
 * and a mirror of the checkpoint for the panel; the admin tasks (enable, restore) and the
 * incidents of the copy. The API replicas write requests here and the worker carries them out, so
 * every replica and the worker see the same state.
 */

export const STATE_ID = 'main';
const ACTIVE: readonly BackupTaskStatus[] = ['pending', 'running'];

export interface StateRow {
  mode: BackupMode;
  generation: number;
  verifiedAt: string | null;
  lastAppliedSeq: number;
  lastAppliedAt: string | null;
  lastBatchRows: number;
  prunedUpto: number;
  retryRequestedAt: string | null;
  workerId: string | null;
  leaseUntil: string | null;
  heartbeatAt: string | null;
}

const MODES: readonly BackupMode[] = ['disabled', 'rebuilding', 'available'];
const modeOf = (v: string): BackupMode => MODES.find((m) => m === v) ?? 'disabled';

export const newId = (): string => randomBytes(12).toString('hex');

export async function ensureState(q: Q, at: string): Promise<void> {
  await q
    .insertInto('backup_state')
    .values({ id: STATE_ID, mode: 'disabled', updated_at: at })
    .onConflict((oc) => oc.column('id').doNothing())
    .execute();
}

export async function readState(q: Q, lock = false): Promise<StateRow> {
  let query = q.selectFrom('backup_state').selectAll().where('id', '=', STATE_ID);
  if (lock) query = query.forUpdate();
  const r = await query.executeTakeFirst();
  if (!r) return { mode: 'disabled', generation: 0, verifiedAt: null, lastAppliedSeq: 0, lastAppliedAt: null, lastBatchRows: 0, prunedUpto: 0, retryRequestedAt: null, workerId: null, leaseUntil: null, heartbeatAt: null };
  return {
    mode: modeOf(r.mode),
    generation: Number(r.generation),
    verifiedAt: r.verified_at,
    lastAppliedSeq: Number(r.last_applied_seq),
    lastAppliedAt: r.last_applied_at,
    lastBatchRows: Number(r.last_batch_rows),
    prunedUpto: Number(r.pruned_upto),
    retryRequestedAt: r.retry_requested_at,
    workerId: r.worker_id,
    leaseUntil: r.lease_until,
    heartbeatAt: r.heartbeat_at,
  };
}

/** The state row, locked for the rest of the transaction (state changes are serialized with it) */
export async function lockState(q: Q, at: string): Promise<StateRow> {
  await ensureState(q, at);
  return readState(q, true);
}

export async function setMode(q: Q, mode: BackupMode, at: string): Promise<void> {
  await q.updateTable('backup_state').set({ mode, updated_at: at }).where('id', '=', STATE_ID).execute();
}

/** The lease of the worker: taken when free or expired, renewed by its holder (false: another worker holds it) */
export async function takeLease(q: Q, workerId: string, at: string, until: string): Promise<boolean> {
  const r = await q
    .updateTable('backup_state')
    .set({ worker_id: workerId, lease_until: until, heartbeat_at: at })
    .where('id', '=', STATE_ID)
    .where((eb) => eb.or([eb('worker_id', 'is', null), eb('worker_id', '=', workerId), eb('lease_until', 'is', null), eb('lease_until', '<', at)]))
    .executeTakeFirst();
  return Number(r.numUpdatedRows ?? 0n) > 0;
}

export async function releaseLease(q: Q, workerId: string): Promise<void> {
  await q.updateTable('backup_state').set({ worker_id: null, lease_until: null }).where('id', '=', STATE_ID).where('worker_id', '=', workerId).execute();
}

/** Mirror of the checkpoint after a batch (the panel reads it; the backup database has the real one) */
export async function mirrorCheckpoint(q: Q, seq: number, at: string | null, rows: number): Promise<void> {
  await q.updateTable('backup_state').set({ last_applied_seq: seq, last_applied_at: at, last_batch_rows: rows }).where('id', '=', STATE_ID).execute();
}

/* ───────── Tasks ───────── */

interface TaskRow {
  id: string;
  seq?: number;
  kind: string;
  status: string;
  requested_by: string;
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  params: string | null;
  progress: string | null;
  result: string | null;
  error: string | null;
}

const KINDS: readonly BackupTaskKind[] = ['enable', 'restore'];
const STATUSES: readonly BackupTaskStatus[] = ['pending', 'running', 'done', 'failed', 'cancelled'];

export function toTask(r: TaskRow): BackupTask {
  return {
    id: r.id,
    kind: KINDS.find((k) => k === r.kind) ?? 'enable',
    status: STATUSES.find((s) => s === r.status) ?? 'failed',
    requestedBy: r.requested_by,
    requestedAt: r.requested_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    progress: parseJson<BackupTaskProgress | null>(r.progress, null),
    result: parseJson<Record<string, unknown> | null>(r.result, null),
    error: parseJson<BackupFailureInfo | null>(r.error, null),
  };
}

export interface TaskRecord extends BackupTask {
  params: Record<string, unknown>;
}

const toRecord = (r: TaskRow): TaskRecord => ({ ...toTask(r), params: parseJson<Record<string, unknown>>(r.params, {}) });

export async function activeTask(q: Q): Promise<TaskRecord | null> {
  const r = await q
    .selectFrom('backup_tasks')
    .selectAll()
    .where('status', 'in', [...ACTIVE])
    .orderBy('seq')
    .limit(1)
    .executeTakeFirst();
  return r ? toRecord(r) : null;
}

export async function readTask(q: Q, id: string): Promise<TaskRecord | null> {
  const r = await q.selectFrom('backup_tasks').selectAll().where('id', '=', id).executeTakeFirst();
  return r ? toRecord(r) : null;
}

export async function lastTask(q: Q, kind?: BackupTaskKind): Promise<TaskRecord | null> {
  let query = q.selectFrom('backup_tasks').selectAll().orderBy('seq', 'desc').limit(1);
  if (kind) query = query.where('kind', '=', kind);
  const r = await query.executeTakeFirst();
  return r ? toRecord(r) : null;
}

export async function createTask(q: Q, kind: BackupTaskKind, by: string, params: Record<string, unknown>, at: string): Promise<TaskRecord> {
  const id = newId();
  await q
    .insertInto('backup_tasks')
    .values({ id, kind, status: 'pending', requested_by: by.slice(0, 255), requested_at: at, params: JSON.stringify(params) })
    .execute();
  const t = await readTask(q, id);
  if (!t) throw new Error('The backup task was not saved');
  return t;
}

export async function startTask(q: Q, id: string, at: string): Promise<void> {
  await q
    .updateTable('backup_tasks')
    .set({ status: 'running', started_at: at })
    .where('id', '=', id)
    .where('status', 'in', [...ACTIVE])
    .execute();
}

export async function setTaskProgress(q: Q, id: string, progress: BackupTaskProgress): Promise<void> {
  await q
    .updateTable('backup_tasks')
    .set({ progress: JSON.stringify(progress) })
    .where('id', '=', id)
    .execute();
}

/** Ends a task (only while it is still active: a cancelled task stays cancelled) */
export async function finishTask(q: Q, id: string, status: 'done' | 'failed', at: string, out: { result?: Record<string, unknown>; error?: FailureInfo }): Promise<boolean> {
  const r = await q
    .updateTable('backup_tasks')
    .set({ status, finished_at: at, result: out.result ? JSON.stringify(out.result) : null, error: out.error ? JSON.stringify(out.error) : null })
    .where('id', '=', id)
    .where('status', 'in', [...ACTIVE])
    .executeTakeFirst();
  return Number(r.numUpdatedRows ?? 0n) > 0;
}

export async function cancelActiveTasks(q: Q, at: string): Promise<number> {
  const r = await q
    .updateTable('backup_tasks')
    .set({ status: 'cancelled', finished_at: at })
    .where('status', 'in', [...ACTIVE])
    .executeTakeFirst();
  return Number(r.numUpdatedRows ?? 0n);
}

export async function taskCancelled(q: Q, id: string): Promise<boolean> {
  const r = await q.selectFrom('backup_tasks').select('status').where('id', '=', id).executeTakeFirst();
  return !r || r.status === 'cancelled';
}

/* ───────── Incidents ───────── */

type IncidentRow = {
  id: string;
  kind: string;
  code: string;
  sqlstate: string | null;
  started_at: string;
  last_attempt_at: string;
  attempts: number;
  checkpoint_seq: number;
  failed_seq: number | null;
  table_name: string | null;
  record: string | null;
  operation: string | null;
  column_name: string | null;
  constraint_name: string | null;
  last_success_at: string | null;
  diagnostic_id: string;
  confirmed: boolean | number;
  resolved_at: string | null;
  resolution: string | null;
};

const RESOLUTIONS = ['recovered', 'disabled', 'recloned', 'restored'] as const;

export function toIncident(r: IncidentRow): BackupIncident {
  return {
    id: r.id,
    kind: r.kind === 'incompatible' || r.kind === 'unreachable' ? r.kind : 'failed',
    code: r.code,
    sqlstate: r.sqlstate,
    startedAt: r.started_at,
    lastAttemptAt: r.last_attempt_at,
    attempts: Number(r.attempts),
    checkpointSeq: Number(r.checkpoint_seq),
    failedSeq: r.failed_seq === null ? null : Number(r.failed_seq),
    table: r.table_name,
    record: r.record,
    operation: r.operation,
    column: r.column_name,
    constraint: r.constraint_name,
    lastSuccessAt: r.last_success_at,
    diagnosticId: r.diagnostic_id,
    confirmed: r.confirmed === true || r.confirmed === 1,
    resolvedAt: r.resolved_at,
    resolution: RESOLUTIONS.find((x) => x === r.resolution) ?? null,
  };
}

export async function openIncident(q: Q): Promise<BackupIncident | null> {
  const r = await q.selectFrom('backup_incidents').selectAll().where('resolved_at', 'is', null).orderBy('started_at', 'desc').limit(1).executeTakeFirst();
  return r ? toIncident(r) : null;
}

export async function lastResolvedIncident(q: Q): Promise<BackupIncident | null> {
  const r = await q.selectFrom('backup_incidents').selectAll().where('resolved_at', 'is not', null).orderBy('resolved_at', 'desc').limit(1).executeTakeFirst();
  return r ? toIncident(r) : null;
}

/**
 * A batch failed: the open incident (the stall that is going on) is updated, or one is opened. The
 * start of the stall never moves while it lasts (the 6-hour intervals of the e-mails count from it).
 */
export async function recordFailure(q: Q, f: FailureInfo, ctx: { at: string; checkpointSeq: number; lastSuccessAt: string | null; confirmed: boolean }): Promise<BackupIncident> {
  const open = await openIncident(q);
  const fields = {
    kind: f.kind,
    code: f.code,
    sqlstate: f.sqlstate,
    last_attempt_at: ctx.at,
    checkpoint_seq: ctx.checkpointSeq,
    failed_seq: f.failedSeq,
    table_name: f.table,
    record: f.record,
    operation: f.operation,
    column_name: f.column,
    constraint_name: f.constraint,
    diagnostic_id: f.diagnosticId,
  };
  if (open) {
    await q
      .updateTable('backup_incidents')
      .set({ ...fields, attempts: sql<number>`attempts + 1`, confirmed: open.confirmed || ctx.confirmed })
      .where('id', '=', open.id)
      .execute();
    const r = await q.selectFrom('backup_incidents').selectAll().where('id', '=', open.id).executeTakeFirstOrThrow();
    return toIncident(r);
  }
  const id = newId();
  await q
    .insertInto('backup_incidents')
    .values({ id, ...fields, started_at: ctx.at, attempts: 1, last_success_at: ctx.lastSuccessAt, confirmed: ctx.confirmed })
    .execute();
  return toIncident(await q.selectFrom('backup_incidents').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
}

export async function confirmIncident(q: Q, id: string): Promise<void> {
  await q.updateTable('backup_incidents').set({ confirmed: true }).where('id', '=', id).execute();
}

/** The stall ended (the copy went on, the backup was disabled, cloned again on turning it on, or restored) */
export async function resolveIncidents(q: Q, resolution: (typeof RESOLUTIONS)[number], at: string): Promise<number> {
  const r = await q.updateTable('backup_incidents').set({ resolved_at: at, resolution }).where('resolved_at', 'is', null).executeTakeFirst();
  return Number(r.numUpdatedRows ?? 0n);
}

/** Pending e-mails of a stall that ended are never sent */
export async function cancelPendingAlerts(q: Q, at: string): Promise<void> {
  await q.updateTable('backup_alerts').set({ status: 'cancelled', updated_at: at }).where('status', 'in', ['pending', 'failed']).execute();
}
