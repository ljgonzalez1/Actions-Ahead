import { BACKUP } from '@plan/config';
import type { BackupIncident } from '@plan/core';
import { writeFileSync } from 'node:fs';
import { sql } from 'kysely';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import { lowerBarrier } from '../services/maintenance.ts';
import type { ObjectStore } from '../services/storage/objectStore.ts';
import { processAlerts, type AdminAlertSender, type AlertOutcome } from './alerts.ts';
import { applyBatch, planBatch, type ApplyHooks } from './apply.ts';
import { captureInstalled, installCapture, pendingSummary, pruneJournal, readHead, removeCapture } from './capture.ts';
import { readCheckpoint, setFingerprint, type Checkpoint } from './checkpoint.ts';
import { cloneMainToBackup, type CloneHooks } from './clone.ts';
import type { BackupConfig } from './config.ts';
import { describeFailure, failure, type FailureInfo } from './failure.ts';
import { IdleWindow } from './idle.ts';
import { composeStallMail } from './mail.ts';
import { restoreFromBackup, type RestoreHooks } from './restore.ts';
import {
  activeTask,
  cancelPendingAlerts,
  confirmIncident,
  ensureState,
  finishTask,
  lockState,
  mirrorCheckpoint,
  newId,
  openIncident,
  readState,
  recordFailure,
  releaseLease,
  resolveIncidents,
  setTaskProgress,
  startTask,
  takeLease,
  taskCancelled,
  type StateRow,
  type TaskRecord,
} from './state.ts';
import { REPLICATED_TABLES, repairTablesIn, schemaFingerprint } from './tables.ts';

/**
 * The backup worker (REQ_BACKUP_SYNC and the rest of REQ_BACKUP_*): «node server.mjs backup», one
 * container with the API image. A loop every BACKUP.pollMs:
 *  · holds a lease in the main database (only one worker copies; a second one waits as a standby);
 *  · follows the state the administrator sets: disabled (removes the capture, cancels alerts),
 *    rebuilding / tasks (the clone of turning it on, a restore), available (copies only the
 *    committed transactions: the copy is rebuilt only when the backup is turned off and on again);
 *  · copies: reads the head of the journal, waits for the idle interval (each new commit restarts
 *    it), applies batches in commit order, each one with its checkpoint in one backup transaction,
 *    then mirrors the checkpoint and prunes the journal in the main database;
 *  · keeps incidents (a stall keeps the checkpoint; retries resume from it) and the e-mail queue.
 * Everything it needs to resume lives in the two databases, so a restart (or another worker taking
 * the lease) goes on without losing or repeating anything.
 *
 * The lease and the heartbeat are renewed all along a pass, not only between passes: a clone, a
 * restore or a long catch-up keeps its lease for as long as it runs (a standby never takes over a
 * task that is alive). When a renewal finds the lease taken (or cannot be made before it expires),
 * the work in progress stops at its next check without finishing anything: the end of a clone and
 * the switch of a restore are fenced against the holder of the lease.
 */

export interface WorkerHooks {
  apply?: ApplyHooks;
  clone?: CloneHooks;
  restore?: RestoreHooks;
}

export interface WorkerOptions {
  main: Db;
  backup: Db;
  cfg: Pick<BackupConfig, 'debounceMs' | 'maxWaitMs' | 'alertIntervalMs'>;
  log: Log;
  sender: AdminAlertSender | null;
  /** The object store, to check the files a restore references (null: not checked) */
  store: ObjectStore | null;
  clock?: () => number;
  workerId?: string;
  /** Touched on every heartbeat for the container's health check (null: none) */
  heartbeatFile?: string | null;
  hooks?: WorkerHooks;
  /** How often the lease and the heartbeat are renewed while a pass runs (BACKUP.heartbeatMs) */
  renewEveryMs?: number;
}

export type TickReport =
  | { action: 'not-leader' }
  | { action: 'disabled' }
  | { action: 'idle' }
  | { action: 'caught-up' }
  | { action: 'waiting'; remainingMs: number | null }
  | { action: 'applied'; batches: number; rows: number; seq: number }
  | { action: 'aborted' }
  | { action: 'failed'; failure: FailureInfo }
  /** skipped: this worker lost its lease meanwhile; the task is left to the worker that holds it */
  | { action: 'task'; kind: TaskRecord['kind']; status: 'done' | 'failed' | 'cancelled' | 'skipped' };

const iso = (ms: number): string => new Date(ms).toISOString();

export class BackupWorker {
  readonly id: string;
  private readonly clock: () => number;
  private readonly window: IdleWindow;
  private readonly hooks: WorkerHooks;
  private checkpoint: Checkpoint | null = null;
  private captureReady = false;
  private schemaChecked = false;
  private disabledApplied = false;
  private leaseHeld = false;
  private lastLeaseAt = -Infinity;
  private nextRetryAt = 0;
  private transientDelayMs: number = BACKUP.retryTransientMinMs;
  private lastRetryRequest: string | null = null;
  private lastAlertAt = -Infinity;
  private mirrorPending: { seq: number; at: string | null; rows: number } | null = null;
  private runningTaskId: string | null = null;
  /** The lease was found taken (or expired) while a pass ran: what runs stops without finishing */
  private leaseLost = false;
  private keeper: ReturnType<typeof setInterval> | null = null;
  private renewing: Promise<void> | null = null;
  private stopping = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;

  constructor(private readonly opts: WorkerOptions) {
    this.id = opts.workerId ?? newId();
    this.clock = opts.clock ?? Date.now;
    this.window = new IdleWindow(opts.cfg.debounceMs, opts.cfg.maxWaitMs);
    this.hooks = opts.hooks ?? {};
  }

  private get main(): Db {
    return this.opts.main;
  }

  private get backup(): Db {
    return this.opts.backup;
  }

  /** Starts the loop (the command «backup») */
  start(): void {
    if (this.loop) return;
    this.stopping = false;
    this.loop = this.run();
  }

  /** Stops at a consistent point: a batch in progress is rolled back (its checkpoint stays) */
  async stop(): Promise<void> {
    this.stopping = true;
    this.wake?.();
    await this.loop;
    this.loop = null;
    if (this.leaseHeld) await releaseLease(this.main.kysely, this.id).catch(() => undefined);
    this.leaseHeld = false;
  }

  private async run(): Promise<void> {
    while (!this.stopping) {
      try {
        await this.tick();
      } catch (e) {
        const f = describeFailure(e);
        this.opts.log.warn(`Backup worker: ${f.code}${f.sqlstate ? ` (${f.sqlstate})` : ''}, diagnostic ${f.diagnosticId}`);
      }
      if (this.stopping) break;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, BACKUP.pollMs);
        this.wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
      this.wake = null;
    }
  }

  /** One pass of the loop (the tests call it with a fake clock); the lease is renewed while it runs */
  async tick(): Promise<TickReport> {
    const now = this.clock();
    if (!(await this.holdLease(now))) return { action: 'not-leader' };
    this.startKeeper();
    try {
      return await this.pass(now);
    } finally {
      await this.stopKeeper();
    }
  }

  private async pass(now: number): Promise<TickReport> {
    const state = await readState(this.main.kysely);
    if (state.mode === 'disabled') return this.applyDisabled(now);
    this.disabledApplied = false;
    const task = await activeTask(this.main.kysely);
    if (task) return this.runTask(task, state);
    if (state.mode !== 'available') return { action: 'idle' };
    let report: TickReport;
    try {
      await this.ensureReady(state, now);
      report = await this.copy(state, now);
    } catch (e) {
      report = await this.onFailure(e, state, now);
    }
    await this.alerts(now).catch((e: unknown) => this.opts.log.warn(`Backup alerts: ${describeFailure(e).code}`));
    return report;
  }

  /* ───────── Lease and heartbeat ───────── */

  private async holdLease(now: number): Promise<boolean> {
    if (this.leaseHeld && now - this.lastLeaseAt < BACKUP.heartbeatMs) return true;
    await ensureState(this.main.kysely, iso(now));
    this.leaseHeld = await takeLease(this.main.kysely, this.id, iso(now), iso(now + BACKUP.leaseMs));
    this.lastLeaseAt = now;
    this.touchHeartbeat(now);
    return this.leaseHeld;
  }

  private touchHeartbeat(now: number): void {
    const file = this.opts.heartbeatFile;
    if (file)
      try {
        writeFileSync(file, iso(now));
      } catch {
        /* The health check reports it */
      }
  }

  /** Renews the lease and the heartbeat on time while a pass runs (a clone or a restore can take long) */
  private startKeeper(): void {
    this.leaseLost = false;
    this.keeper = setInterval(() => {
      this.renewing ??= this.renewLease().finally(() => {
        this.renewing = null;
      });
    }, this.opts.renewEveryMs ?? BACKUP.heartbeatMs);
    this.keeper.unref?.();
  }

  private async stopKeeper(): Promise<void> {
    if (this.keeper) clearInterval(this.keeper);
    this.keeper = null;
    await this.renewing;
  }

  private async renewLease(): Promise<void> {
    if (this.leaseLost) return;
    const now = this.clock();
    try {
      if (await takeLease(this.main.kysely, this.id, iso(now), iso(now + BACKUP.leaseMs))) {
        this.lastLeaseAt = now;
        this.touchHeartbeat(now);
      } else this.loseLease('another worker holds it');
    } catch {
      // The main database did not answer: once the lease would have expired, another worker may hold it
      if (now - this.lastLeaseAt >= BACKUP.leaseMs) this.loseLease('it could not be renewed before it expired');
    }
  }

  private loseLease(why: string): void {
    this.leaseLost = true;
    this.leaseHeld = false;
    this.opts.log.warn(`Backup worker ${this.id} lost its lease (${why}): the work in progress stops`);
  }

  /** Fences the end of a task: this worker still holds an unexpired lease (read in the transaction that ends it) */
  private async ownsLease(q: Parameters<typeof readState>[0], at: string): Promise<boolean> {
    if (this.leaseLost) return false;
    const st = await readState(q);
    const mine = st.workerId === this.id && st.leaseUntil !== null && st.leaseUntil > at;
    if (!mine) this.loseLease(st.workerId === this.id ? 'it expired' : 'another worker holds it');
    return mine;
  }

  /* ───────── Disabled ───────── */

  private async applyDisabled(now: number): Promise<TickReport> {
    if (this.disabledApplied) return { action: 'disabled' };
    if (await captureInstalled(this.main.kysely)) await removeCapture(this.main.kysely);
    await cancelPendingAlerts(this.main.kysely, iso(now));
    await resolveIncidents(this.main.kysely, 'disabled', iso(now));
    this.captureReady = false;
    this.checkpoint = null;
    this.schemaChecked = false;
    this.disabledApplied = true;
    this.opts.log.info('Backup disabled: the capture of changes is removed and nothing is copied');
    return { action: 'disabled' };
  }

  /* ───────── Available: copying ───────── */

  private async ensureReady(state: StateRow, now: number): Promise<void> {
    if (!this.captureReady) {
      if (!(await captureInstalled(this.main.kysely))) {
        // Writes made while the capture was missing are not in the journal: the copy cannot be trusted
        await installCapture(this.main.kysely);
        await recordFailure(this.main.kysely, failure('capture-missing', 'incompatible', { detail: 'the capture triggers were missing in the main database' }).info, {
          at: iso(now),
          checkpointSeq: state.lastAppliedSeq,
          lastSuccessAt: state.lastAppliedAt,
          confirmed: true,
        });
        this.opts.log.warn('Backup: the capture of changes was missing and was installed again; turn the backup off and on again to rebuild a complete copy');
      }
      this.captureReady = true;
    }
    if (!this.checkpoint) {
      const cp = await readCheckpoint(this.backup.kysely);
      if (!cp || cp.generation !== state.generation) throw failure('generation-mismatch', 'incompatible', { detail: cp ? `the backup holds generation ${cp.generation}, the state ${state.generation}` : 'the backup has no checkpoint' });
      this.checkpoint = cp;
      // A batch whose answer was lost (or whose bookkeeping failed): the backup has it, the main database hears it now
      if (state.lastAppliedSeq !== cp.commitSeq && !this.mirrorPending) this.mirrorPending = { seq: cp.commitSeq, at: cp.appliedAt, rows: 0 };
    }
    if (!this.schemaChecked) {
      const fp = schemaFingerprint();
      if (this.checkpoint.fingerprint !== fp) {
        // A new version added tables or columns (its migration did the same in the main database)
        const done = await repairTablesIn(this.backup.kysely, BACKUP.schemas.live, REPLICATED_TABLES);
        await setFingerprint(this.backup.kysely, fp);
        this.checkpoint = { ...this.checkpoint, fingerprint: fp };
        if (done.length) this.opts.log.info(`Backup schema completed for this version: ${done.join(', ')}`);
      }
      this.schemaChecked = true;
    }
    if (this.mirrorPending) await this.finishApplied(this.mirrorPending.seq, this.mirrorPending.at, this.mirrorPending.rows);
  }

  private async copy(state: StateRow, now: number): Promise<TickReport> {
    const cp = this.checkpoint;
    if (!cp) return { action: 'idle' };
    const head = await readHead(this.main.kysely);
    this.window.observe(head, cp.commitSeq, now);
    const incident = await openIncident(this.main.kysely);
    const retryAsked = state.retryRequestedAt !== null && state.retryRequestedAt !== this.lastRetryRequest;
    if (head <= cp.commitSeq) {
      if (incident && incident.code !== 'capture-missing') await this.resolve(now);
      return { action: 'caught-up' };
    }
    const stalled = incident !== null && incident.code !== 'capture-missing';
    if (stalled || this.nextRetryAt > 0) {
      if (!retryAsked && now < this.nextRetryAt) return { action: 'waiting', remainingMs: this.nextRetryAt - now };
    } else if (!this.window.due(cp.commitSeq, now)) return { action: 'waiting', remainingMs: this.window.remainingMs(cp.commitSeq, now) };
    if (retryAsked) this.lastRetryRequest = state.retryRequestedAt;
    return this.applyPending(state, head, now);
  }

  private async applyPending(state: StateRow, head: number, now: number): Promise<TickReport> {
    let batches = 0;
    let rows = 0;
    for (;;) {
      const cp = this.checkpoint;
      if (!cp || cp.commitSeq >= head || this.stopping || this.leaseLost) break;
      const plan = await planBatch(this.main.kysely, cp.commitSeq);
      if (!plan) break;
      const at = iso(this.clock());
      const outcome = await applyBatch(this.main, this.backup, BACKUP.schemas.live, { generation: cp.generation, seq: cp.commitSeq }, plan, at, {
        ...this.hooks.apply,
        shouldStop: () => this.stopping || this.leaseLost,
        beforeCommit: async () => !this.leaseLost && (await this.stillCopying(state.generation)) && (this.hooks.apply?.beforeCommit ? await this.hooks.apply.beforeCommit() : true),
      });
      if (outcome.kind === 'aborted') {
        this.checkpoint = null;
        return { action: 'aborted' };
      }
      if (outcome.kind === 'moved') {
        // The backup is already past what this worker expected (a lost answer, another worker): read it again
        const fresh = await readCheckpoint(this.backup.kysely);
        if (!fresh || fresh.generation !== cp.generation) throw failure('generation-mismatch', 'incompatible', { detail: 'the checkpoint of the backup changed generation' });
        this.checkpoint = fresh;
        await this.finishApplied(fresh.commitSeq, fresh.appliedAt, 0);
        continue;
      }
      this.checkpoint = { ...cp, commitSeq: outcome.toSeq, appliedAt: at, batches: cp.batches + 1 };
      batches++;
      rows += outcome.rows;
      await this.finishApplied(outcome.toSeq, at, outcome.rows);
    }
    this.nextRetryAt = 0;
    this.transientDelayMs = BACKUP.retryTransientMinMs;
    const seq = this.checkpoint?.commitSeq ?? 0;
    this.window.applied(seq, now);
    return { action: 'applied', batches, rows, seq };
  }

  /** After a batch: the mirror of the checkpoint, the journal pruned, the stall (if any) resolved */
  private async finishApplied(seq: number, at: string | null, rows: number): Promise<void> {
    try {
      await this.main.kysely.transaction().execute(async (trx) => {
        await mirrorCheckpoint(trx, seq, at, rows);
        await pruneJournal(trx, seq);
        const open = await openIncident(trx);
        if (open && open.code !== 'capture-missing') {
          await resolveIncidents(trx, 'recovered', at ?? iso(this.clock()));
          await cancelPendingAlerts(trx, at ?? iso(this.clock()));
        }
      });
      this.mirrorPending = null;
    } catch (e) {
      // The backup has the batch; the main database will hear about it on the next pass
      this.mirrorPending = { seq, at, rows };
      throw e;
    }
  }

  private async resolve(now: number): Promise<void> {
    await this.main.kysely.transaction().execute(async (trx) => {
      await resolveIncidents(trx, 'recovered', iso(now));
      await cancelPendingAlerts(trx, iso(now));
    });
  }

  /** Right before a batch commits: still enabled, same generation, no task waiting (a restore) */
  private async stillCopying(generation: number): Promise<boolean> {
    const st = await readState(this.main.kysely);
    if (st.mode !== 'available' || st.generation !== generation) return false;
    return (await activeTask(this.main.kysely)) === null;
  }

  private async onFailure(e: unknown, state: StateRow, now: number): Promise<TickReport> {
    const info = describeFailure(e);
    this.checkpoint = null;
    if (info.kind === 'unreachable') {
      this.nextRetryAt = now + this.transientDelayMs;
      this.transientDelayMs = Math.min(BACKUP.retryTransientMaxMs, this.transientDelayMs * 2);
    } else this.nextRetryAt = now + BACKUP.retryIncompatibleMs;
    try {
      const existing = await openIncident(this.main.kysely);
      const confirmed = info.kind !== 'unreachable' || (existing !== null && now - Date.parse(existing.startedAt) >= BACKUP.unreachableGraceMs);
      const inc = await recordFailure(this.main.kysely, info, { at: iso(now), checkpointSeq: state.lastAppliedSeq, lastSuccessAt: state.lastAppliedAt, confirmed });
      if (!inc.confirmed && now - Date.parse(inc.startedAt) >= BACKUP.unreachableGraceMs) await confirmIncident(this.main.kysely, inc.id);
      // A stall the administrator must hear about is looked at by the e-mail queue at once
      this.lastAlertAt = -Infinity;
    } catch {
      /* The main database is not reachable either: the next pass records it */
    }
    this.opts.log.warn(`Backup batch not applied: ${info.code}${info.sqlstate ? ` (${info.sqlstate})` : ''}${info.table ? ` in ${info.table}` : ''}, diagnostic ${info.diagnosticId}`);
    return { action: 'failed', failure: info };
  }

  /* ───────── E-mails ───────── */

  private async alerts(now: number): Promise<AlertOutcome | null> {
    if (now - this.lastAlertAt < BACKUP.alertCheckMs) return null;
    this.lastAlertAt = now;
    const q = this.main.kysely;
    const state = await readState(q);
    const incident = await openIncident(q);
    return processAlerts({
      q,
      sender: this.opts.sender,
      mode: state.mode,
      incident,
      nowMs: now,
      intervalMs: this.opts.cfg.alertIntervalMs,
      compose: (inc: BackupIncident) => this.composeMail(inc, state),
      stillStuck: async (id) => {
        const r = await q.selectFrom('backup_incidents').select('resolved_at').where('id', '=', id).executeTakeFirst();
        return !!r && r.resolved_at === null && (await readState(q)).mode === 'available';
      },
    });
  }

  private async composeMail(incident: BackupIncident, state: StateRow) {
    const admin = await this.main.kysely.selectFrom('users').select('locale').where('role', '=', 'admin').orderBy('id').limit(1).executeTakeFirst();
    const pending = await pendingSummary(this.main.kysely, state.lastAppliedSeq);
    return composeStallMail(incident, { locale: admin?.locale ?? null, pending: pending.transactions, intervalMs: this.opts.cfg.alertIntervalMs });
  }

  /* ───────── Tasks ───────── */

  private async runTask(task: TaskRecord, state: StateRow): Promise<TickReport> {
    const at = () => iso(this.clock());
    if (task.status === 'running' && this.runningTaskId !== task.id) {
      // Left running by a worker that stopped (this one took its lease)
      if (task.kind === 'restore') {
        await lowerBarrier(this.main.kysely).catch(() => undefined);
        await sql`drop schema if exists ${sql.id(BACKUP.schemas.candidate)} cascade`.execute(this.main.kysely).catch(() => undefined);
        await finishTask(this.main.kysely, task.id, 'failed', at(), { error: failure('interrupted', 'failed', { detail: 'the backup worker stopped during the restore; the main database is as it was' }).info });
        return { action: 'task', kind: task.kind, status: 'failed' };
      }
    }
    await startTask(this.main.kysely, task.id, at());
    this.runningTaskId = task.id;
    try {
      if (task.kind === 'restore') await this.runRestore(task, state);
      else await this.runClone(task, state);
      return { action: 'task', kind: task.kind, status: 'done' };
    } catch (e) {
      const info = describeFailure(e);
      // Another worker holds the lease now: the task is its own (nothing is marked here)
      if (this.leaseLost || !(await this.ownsLease(this.main.kysely, at()).catch(() => false))) {
        this.opts.log.warn(`Backup ${task.kind} stopped: this worker lost its lease; the worker that holds it resumes the task`);
        return { action: 'task', kind: task.kind, status: 'skipped' };
      }
      if (info.code === 'cancelled' || (await taskCancelled(this.main.kysely, task.id).catch(() => false))) return { action: 'task', kind: task.kind, status: 'cancelled' };
      await finishTask(this.main.kysely, task.id, 'failed', at(), { error: info }).catch(() => undefined);
      this.opts.log.warn(`Backup ${task.kind} failed: ${info.code}${info.table ? ` (${info.table})` : ''}, diagnostic ${info.diagnosticId}`);
      return { action: 'task', kind: task.kind, status: 'failed' };
    } finally {
      this.runningTaskId = null;
      this.checkpoint = null;
      this.schemaChecked = false;
    }
  }

  private async runClone(task: TaskRecord, state: StateRow): Promise<void> {
    const at = () => iso(this.clock());
    await installCapture(this.main.kysely);
    this.captureReady = true;
    const previous = await readCheckpoint(this.backup.kysely).catch(() => null);
    const generation = Math.max(state.generation, previous?.generation ?? 0) + 1;
    const cloneHooks = this.hooks.clone ?? {};
    // Cancellation (turned off meanwhile) is polled apart: the snapshot never waits for the main database
    let cancelled = false;
    const poll = setInterval(() => {
      void taskCancelled(this.main.kysely, task.id).then(
        (c) => {
          cancelled ||= c;
        },
        () => undefined,
      );
    }, BACKUP.heartbeatMs);
    poll.unref();
    let result;
    try {
      result = await cloneMainToBackup(this.main, this.backup, {
        live: BACKUP.schemas.live,
        staging: BACKUP.schemas.staging,
        generation,
        at,
        hooks: {
          ...cloneHooks,
          cancelRequested: () => this.stopping || this.leaseLost || cancelled || (cloneHooks.cancelRequested?.() ?? false),
          // Also checked right before the swap of the backup schemas: a worker that lost its lease never swaps
          isCancelled: async () => this.stopping || !(await this.ownsLease(this.main.kysely, at())) || (await taskCancelled(this.main.kysely, task.id)) || (cloneHooks.isCancelled ? await cloneHooks.isCancelled() : false),
          onProgress: async (p) => {
            await setTaskProgress(this.main.kysely, task.id, p);
            await cloneHooks.onProgress?.(p);
          },
        },
      });
    } finally {
      clearInterval(poll);
    }
    const done = at();
    await this.main.kysely.transaction().execute(async (trx) => {
      const st = await lockState(trx, done);
      // Fenced: only the holder of the lease finishes the clone (a standby may have restarted it)
      if (!(await this.ownsLease(trx, done))) throw failure('interrupted', 'failed', { detail: 'this worker lost its lease before the clone ended' });
      if (st.mode === 'disabled' || (await taskCancelled(trx, task.id))) return;
      await trx
        .updateTable('backup_state')
        .set({ mode: 'available', generation, verified_at: done, last_applied_seq: result.position, last_applied_at: done, last_batch_rows: 0, retry_requested_at: null, updated_at: done })
        .where('id', '=', 'main')
        .execute();
      await finishTask(trx, task.id, 'done', done, { result: { generation, position: result.position, rows: result.rows, tables: Object.keys(result.tables).length } });
      await resolveIncidents(trx, 'recloned', done);
      await cancelPendingAlerts(trx, done);
      await pruneJournal(trx, result.position);
    });
    this.window.applied(result.position, this.clock());
    this.opts.log.info(`Backup cloned: generation ${generation}, ${result.rows} rows, capture position ${result.position}`);
  }

  private async runRestore(task: TaskRecord, state: StateRow): Promise<void> {
    const at = () => iso(this.clock());
    if (state.mode !== 'available' || !state.verifiedAt) throw failure('restore-invalid', 'failed', { detail: 'the backup is not available and verified' });
    const point = task.params['point'] as { generation?: unknown; seq?: unknown } | undefined;
    const generation = Number(point?.generation);
    const seq = Number(point?.seq);
    if (!Number.isSafeInteger(generation) || !Number.isSafeInteger(seq)) throw failure('restore-invalid', 'failed', { detail: 'the task has no restore point' });
    const store = this.opts.store;
    const restoreHooks = this.hooks.restore ?? {};
    const result = await restoreFromBackup(this.main, this.backup, {
      live: BACKUP.schemas.live,
      candidate: BACKUP.schemas.candidate,
      returnPoint: BACKUP.schemas.returnPoint,
      point: { generation, seq },
      allowMissingObjects: task.params['allowMissingObjects'] === true,
      taskId: task.id,
      at,
      inMs: (ms) => iso(this.clock() + ms),
      storedKeys: store ? async () => new Set((await store.list('')).map((o) => o.key)) : null,
      hooks: {
        ...restoreHooks,
        isCancelled: async () => this.stopping || !(await this.ownsLease(this.main.kysely, at())) || (await taskCancelled(this.main.kysely, task.id)),
        onProgress: async (p) => {
          await setTaskProgress(this.main.kysely, task.id, p);
          await restoreHooks.onProgress?.(p);
        },
      },
      inSwitch: async (trx, out) => {
        const t = at();
        // Fenced: the switch commits only for the holder of the lease (a standby may have taken the task)
        if (!(await this.ownsLease(trx, t))) throw failure('interrupted', 'failed', { detail: 'this worker lost its lease before the switch' });
        if (!(await finishTask(trx, task.id, 'done', t, { result: { ...out } }))) throw failure('cancelled', 'failed', { detail: 'the restore was cancelled before the switch' });
        await resolveIncidents(trx, 'restored', t);
        await cancelPendingAlerts(trx, t);
        await trx
          .insertInto('audit_log')
          .values({ at: t, user_id: null, username: task.requestedBy, action: 'backup-restore', detail: `Restored to generation ${generation}, sequence ${seq}; ${out.discardedTransactions} later change(s) discarded`.slice(0, 300), ip: null })
          .execute();
      },
    });
    this.captureReady = true;
    this.opts.log.info(`Main database restored from the backup (generation ${generation}, sequence ${seq}): ${result.rows} rows, ${result.discardedTransactions} later change(s) discarded, new sync epoch`);
  }
}
