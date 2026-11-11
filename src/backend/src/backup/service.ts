import { BACKUP, HOUR_MS } from '@plan/config';
import type { BackupHealth, BackupRestorePreview, BackupStatus, BackupTask, BackupTaskResponse } from '@plan/core';
import { sql } from 'kysely';
import type { Log } from '../bootstrap.ts';
import type { ServerConfig } from '../config/env.ts';
import { connect, type Db } from '../db/connection.ts';
import { cleanLine } from '../http/input.ts';
import type { Actor, Audit } from '../services/audit.ts';
import { AppError, invalidBody } from '../services/errors.ts';
import { BARRIER_ID } from '../services/maintenance.ts';
import { pendingSummary } from './capture.ts';
import { describeTarget } from './config.ts';
import { BackupRetention } from './retention.ts';
import { activeTask, cancelActiveTasks, cancelPendingAlerts, createTask, ensureState, lastResolvedIncident, lastTask, lockState, openIncident, readState, resolveIncidents, setMode, STATE_ID, type StateRow, type TaskRecord } from './state.ts';
import { schemaExists } from './tables.ts';

/**
 * What the API replicas do for the backup panel (/api/admin/backup/*, admin only). They never copy
 * anything themselves: they read the state the worker keeps in the main database and write the
 * administrator's requests there (in transactions that lock the state row, so two replicas or two
 * clicks cannot start two tasks). The worker carries the requests out. The only use of the backup
 * database here is the retention list of the S3 purge.
 */

export const backupUnavailable = (reason: string): AppError => new AppError(409, 'backup-unavailable', `The backup is not available (${reason})`, { params: { reason } });
export const backupConflict = (reason: string): AppError => new AppError(409, 'backup-conflict', `The backup cannot do that now (${reason})`, { params: { reason } });
export const backupConfirm = (field: string): AppError => new AppError(400, 'backup-confirm', `The confirmation does not match (${field})`, { params: { field } });

const ZERO_PENDING = { transactions: 0, rows: 0, oldestAt: null, newestAt: null };

function publicTask(t: TaskRecord | null): BackupTask | null {
  if (!t) return null;
  const { params: _params, ...rest } = t;
  return rest;
}

export class BackupService {
  readonly retention: BackupRetention;
  private backupDb: Db | null = null;

  constructor(
    private readonly cfg: ServerConfig,
    private readonly db: Db,
    private readonly log: Log,
    private readonly audit: Audit,
    private readonly opts: { backupDb?: Db; clock?: () => number } = {},
  ) {
    this.backupDb = opts.backupDb ?? null;
    this.retention = new BackupRetention(db, () => this.backupConnection());
  }

  get configured(): boolean {
    return this.cfg.backup !== null;
  }

  private now(): number {
    return (this.opts.clock ?? Date.now)();
  }

  private at(): string {
    return new Date(this.now()).toISOString();
  }

  /** The backup database, connected on first use (only the retention list needs it) */
  private backupConnection(): Db | null {
    if (this.backupDb) return this.backupDb;
    if (!this.cfg.backup) return null;
    this.backupDb = connect(this.cfg.backup.db);
    return this.backupDb;
  }

  async close(): Promise<void> {
    if (this.backupDb && !this.opts.backupDb) await this.backupDb.close().catch(() => undefined);
    this.backupDb = null;
  }

  private requireConfigured(): NonNullable<ServerConfig['backup']> {
    if (!this.cfg.backup) throw backupUnavailable('not-configured');
    return this.cfg.backup;
  }

  private restoreBlock(st: StateRow, active: TaskRecord | null): string | null {
    if (!this.configured) return 'unavailable';
    if (st.mode === 'disabled') return 'disabled';
    if (st.mode === 'rebuilding') return 'rebuilding';
    if (!st.verifiedAt) return 'unverified';
    if (active) return 'busy';
    return null;
  }

  async status(): Promise<BackupStatus> {
    const q = this.db.kysely;
    const now = this.now();
    await ensureState(q, this.at());
    const st = await readState(q);
    const [incident, last, active, latest, lastRestore] = await Promise.all([openIncident(q), lastResolvedIncident(q), activeTask(q), lastTask(q), lastTask(q, 'restore')]);
    const pending = st.mode === 'disabled' ? ZERO_PENDING : await pendingSummary(q, st.lastAppliedSeq);
    const barrier = await q.selectFrom('maintenance_barrier').selectAll().where('id', '=', BARRIER_ID).executeTakeFirst();
    const maintenanceActive = !!barrier && (barrier.active === true || barrier.active === 1) && barrier.expires_at > new Date(now).toISOString();
    const alive = st.heartbeatAt !== null && now - Date.parse(st.heartbeatAt) < BACKUP.workerStaleMs;
    let health: BackupHealth;
    if (!this.configured) health = 'unavailable';
    else if (st.mode === 'disabled') health = 'disabled';
    else if (st.mode === 'rebuilding') health = 'rebuilding';
    else if (incident?.confirmed) health = 'blocked';
    else if (pending.transactions > 0) health = 'pending';
    else if (last?.resolution === 'recovered' && last.resolvedAt && now - Date.parse(last.resolvedAt) < BACKUP.recoveredShowMs) health = 'recovered';
    else health = 'up-to-date';
    const block = this.restoreBlock(st, active);
    const target = this.cfg.backup?.target ?? null;
    return {
      configured: this.configured,
      target: target ? describeTarget(target) : null,
      targetName: target?.database ?? null,
      mode: st.mode,
      health,
      generation: st.generation,
      verifiedAt: st.verifiedAt,
      worker: { alive, heartbeatAt: st.heartbeatAt },
      lastCopy: { generation: st.generation, seq: st.lastAppliedSeq, at: st.lastAppliedAt, rows: st.lastBatchRows },
      pending,
      incident,
      lastIncident: last,
      task: publicTask(active ?? latest),
      lastRestore: publicTask(lastRestore),
      restore: { allowed: block === null, reason: block },
      returnPoint: { exists: await schemaExists(q, BACKUP.schemas.returnPoint), createdAt: lastRestore?.status === 'done' ? lastRestore.finishedAt : null },
      maintenance: { active: maintenanceActive, until: maintenanceActive ? (barrier?.expires_at ?? null) : null },
      settings: {
        debounceMs: this.cfg.backup?.debounceMs ?? BACKUP.debounceMsDefault,
        maxWaitMs: this.cfg.backup?.maxWaitMs ?? null,
        alertIntervalH: Math.round((this.cfg.backup?.alertIntervalMs ?? BACKUP.alertIntervalHDefault * HOUR_MS) / HOUR_MS),
      },
    };
  }

  private checkTarget(body: Record<string, unknown>): void {
    const cfg = this.requireConfigured();
    const typed = cleanLine(body['confirmTarget'], 128);
    if (!typed || typed !== cfg.target.database) throw backupConfirm('confirmTarget');
  }

  private async answer(task: TaskRecord | null): Promise<BackupTaskResponse> {
    return { task: publicTask(task), status: await this.status() };
  }

  /** Turn on (AP2_BACKUP_TOGGLE): a full clone first. Pressing it again while it clones (or when on) changes nothing */
  async enable(actor: Actor, body: Record<string, unknown>, ip: string | null): Promise<BackupTaskResponse> {
    this.checkTarget(body);
    const at = this.at();
    const { task, created } = await this.db.kysely.transaction().execute(async (trx) => {
      const st = await lockState(trx, at);
      if (st.mode === 'available') return { task: null, created: false };
      const active = await activeTask(trx);
      if (active && active.kind !== 'restore') return { task: active, created: false };
      if (active) throw backupConflict('busy');
      await setMode(trx, 'rebuilding', at);
      return { task: await createTask(trx, 'enable', actor.username, {}, at), created: true };
    });
    if (created) await this.audit.log(actor, 'backup-enable', 'Backup turned on: full clone requested', ip);
    return this.answer(task);
  }

  /** Turn off: copy, alerts and restore stop at a consistent point (the worker rolls back a batch in progress) */
  async disable(actor: Actor, ip: string | null): Promise<BackupTaskResponse> {
    this.requireConfigured();
    const at = this.at();
    const changed = await this.db.kysely.transaction().execute(async (trx) => {
      const st = await lockState(trx, at);
      if (st.mode === 'disabled') return false;
      await setMode(trx, 'disabled', at);
      await trx.updateTable('backup_state').set({ retry_requested_at: null, verified_at: null }).where('id', '=', STATE_ID).execute();
      await cancelActiveTasks(trx, at);
      await resolveIncidents(trx, 'disabled', at);
      await cancelPendingAlerts(trx, at);
      return true;
    });
    if (changed) await this.audit.log(actor, 'backup-disable', 'Backup turned off', ip);
    return this.answer(null);
  }

  /** Wipe and clone again (AP2_BACKUP_RECLONAR): restore stays blocked until the new copy is verified */
  async reclone(actor: Actor, body: Record<string, unknown>, ip: string | null): Promise<BackupTaskResponse> {
    this.checkTarget(body);
    const at = this.at();
    const { task, created } = await this.db.kysely.transaction().execute(async (trx) => {
      const st = await lockState(trx, at);
      if (st.mode === 'disabled') throw backupConflict('disabled');
      const active = await activeTask(trx);
      if (active && active.kind !== 'restore') return { task: active, created: false };
      if (active) throw backupConflict('busy');
      await setMode(trx, 'rebuilding', at);
      return { task: await createTask(trx, 'reclone', actor.username, {}, at), created: true };
    });
    if (created) await this.audit.log(actor, 'backup-reclone', 'Backup clone requested', ip);
    return this.answer(task);
  }

  /** Retry a stalled batch now (it resumes from the same checkpoint) */
  async retry(actor: Actor, ip: string | null): Promise<BackupTaskResponse> {
    this.requireConfigured();
    const at = this.at();
    await this.db.kysely.transaction().execute(async (trx) => {
      const st = await lockState(trx, at);
      if (st.mode !== 'available') throw backupConflict(st.mode);
      await trx.updateTable('backup_state').set({ retry_requested_at: at }).where('id', '=', STATE_ID).execute();
    });
    await this.audit.log(actor, 'backup-retry', 'Retry of the backup copy requested', ip);
    return this.answer(null);
  }

  async restorePreview(): Promise<BackupRestorePreview> {
    this.requireConfigured();
    const q = this.db.kysely;
    const st = await readState(q);
    const lost = st.mode === 'available' ? await pendingSummary(q, st.lastAppliedSeq) : ZERO_PENDING;
    const block = this.restoreBlock(st, await activeTask(q));
    return { point: { generation: st.generation, seq: st.lastAppliedSeq, at: st.lastAppliedAt }, lost: { transactions: lost.transactions, rows: lost.rows, since: lost.oldestAt, newestAt: lost.newestAt }, allowed: block === null, reason: block };
  }

  /** Restore the main database from the backup (AP2_BACKUP_RESTAURAR): the confirmed point and the acknowledged loss */
  async restore(actor: Actor, body: Record<string, unknown>, ip: string | null): Promise<BackupTaskResponse> {
    this.requireConfigured();
    const point = body['point'];
    if (typeof point !== 'object' || point === null || Array.isArray(point)) throw invalidBody('point');
    const generation = (point as Record<string, unknown>)['generation'];
    const seq = (point as Record<string, unknown>)['seq'];
    if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) throw invalidBody('point.generation');
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) throw invalidBody('point.seq');
    if (body['acknowledgeLoss'] !== true) throw backupConfirm('acknowledgeLoss');
    const allowMissingObjects = body['allowMissingObjects'] === true;
    const at = this.at();
    const task = await this.db.kysely.transaction().execute(async (trx) => {
      const st = await lockState(trx, at);
      const block = this.restoreBlock(st, await activeTask(trx));
      if (block) throw backupConflict(block);
      if (st.generation !== generation || st.lastAppliedSeq !== seq) throw backupConflict('point-changed');
      return createTask(trx, 'restore', actor.username, { point: { generation, seq }, allowMissingObjects }, at);
    });
    await this.audit.log(actor, 'backup-restore', `Restore requested to generation ${generation}, sequence ${seq}`, ip);
    this.log.info(`Restore of the main database requested by «${actor.username}» (generation ${generation}, sequence ${seq})`);
    return this.answer(task);
  }

  /** Deletes the return point of the last restore (it takes the size of the database) */
  async discardReturnPoint(actor: Actor, ip: string | null): Promise<BackupTaskResponse> {
    const active = await activeTask(this.db.kysely);
    if (active?.kind === 'restore') throw backupConflict('busy');
    await sql`drop schema if exists ${sql.id(BACKUP.schemas.returnPoint)} cascade`.execute(this.db.kysely);
    await this.audit.log(actor, 'backup-return-point', 'Return point of the last restore discarded', ip);
    return this.answer(null);
  }
}
