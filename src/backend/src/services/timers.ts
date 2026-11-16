import { PLATFORM } from '@plan/config';
import { closeGoalPeriod, computeTimerDue, evaluatePlan, listDueTimers, listGoalPeriods, planTimerCompletion, type CompiledPlan, type LineState, type NodeRecord } from '@plan/core';
import { sql, type Transaction } from 'kysely';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { withAccount } from '../db/util.ts';
import { appendChange } from './changes.ts';
import type { PlanWriteContext, Plans } from './plans.ts';
import { readStates } from './progress.ts';
import { writeStateAudit } from './transitions.ts';

/**
 * Timers completed by the server (REQ_TIMERS_AUTO, REQ_TIMERS_FORCE, REQ_MATH_EXPIRY), with the
 * app closed and across replicas and restarts.
 *
 *  · Scheduling: every write of an account (a hook of Plans, inside its transaction) evaluates the plan
 *    and keeps ONE durable job per timer cycle in `timer_jobs` (key `<uid>:<iteration>` from the core:
 *    `listDueTimers`). A timer that stops being due (cancelled, done by hand, its requirements undone,
 *    deleted) has its pending job cancelled in the same commit. The end of the current period of every
 *    n-of-m goal is a job too (`goal:<uid>:<period>`), so its result is stored once when it closes.
 *  · Processing: every replica sweeps the due jobs; each one is applied under the account's lock and its
 *    own row lock (FOR UPDATE SKIP LOCKED), re-evaluating the plan at that moment: `planTimerCompletion`
 *    returns the completion only when the timer is still due and not recorded (requirements met, not
 *    cancelled, not done), so a manual action that won the race keeps its result and two replicas can
 *    never complete it twice. The completion, the audit row, the job's new state and the change for the
 *    other devices are one commit; a crash before it leaves the job pending for the next sweep.
 *  · Effective instant: the due one of the core (its time, or the moment its requirements were met when
 *    that is later), even when the job runs late (the server was down): never earlier than its requirements.
 *  · Held timers (REQ_BLOCKING_EVAL): while an active blocking event or XOR occupant holds a timer back,
 *    its job stays pending, due at the known release (or checked again every `heldRetryMs` when the
 *    release depends on an event that is in progress); it completes once the block is released.
 */

const GOAL_PREFIX = 'goal:';
const SYSTEM_ACTOR = 'system';

type JobStatus = 'pending' | 'done' | 'cancelled' | 'skipped';
/** What a run did with a job: its final state, or `postponed` (held back by a block, still pending) */
type JobOutcome = Exclude<JobStatus, 'pending'> | 'postponed';

/** Plans with something the job can complete (a wait, an automatic completion or a goal) */
const timedPlans = new WeakMap<CompiledPlan, boolean>();
function hasTimedNodes(plan: CompiledPlan): boolean {
  let v = timedPlans.get(plan);
  if (v === undefined) {
    v = Object.values(plan.nodes).some((n) => n.kind === 'wait' || !!n.timing.auto || (!!n.recurrence && !!n.goal));
    timedPlans.set(plan, v);
  }
  return v;
}

export interface DueJob {
  key: string;
  nodeUid: string;
  dueAt: string;
  source: string;
}

export class TimerJobs {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly plans: Plans,
    private readonly log: Log,
    private readonly now: () => number = Date.now,
  ) {}

  /** The jobs an evaluated plan should have now: due timers and the next closing of each goal */
  listJobs(plan: CompiledPlan, byKey: Record<string, NodeRecord>, lines: Record<string, LineState>, closed: ReadonlySet<string>): DueJob[] {
    const now = new Date(this.now());
    const ev = evaluatePlan(plan, byKey, now, lines);
    const heldUntil = new Date(now.getTime() + PLATFORM.timers.heldRetryMs);
    const out: DueJob[] = listDueTimers(plan, ev, new Date(0), new Date(now.getTime() + PLATFORM.timers.horizonMs)).map((t) => ({ key: t.jobKey, nodeUid: t.uid, dueAt: (t.dueAt ?? heldUntil).toISOString(), source: t.source ?? 'wait-time' }));
    for (const n of Object.values(plan.nodes)) {
      if (!n.recurrence || !n.goal) continue;
      const periods = listGoalPeriods(n.recurrence, n.goal, new Date(now.getTime() - PLATFORM.timers.goalLookbackMs), new Date(now.getTime() + 1));
      for (const p of periods) {
        const key = `${GOAL_PREFIX}${n.uid}:${p.key}`;
        if (!closed.has(`${n.uid}:${p.key}`)) out.push({ key, nodeUid: n.uid, dueAt: p.end.toISOString(), source: 'goal-period' });
      }
    }
    return out;
  }

  /** Write hook: the jobs of the account follow the plan and its progress (same transaction) */
  readonly hook = async (ctx: PlanWriteContext): Promise<void> => {
    const { trx, userId, plan } = ctx;
    if (!plan || !hasTimedNodes(plan)) {
      await this.cancelPending(trx, userId, null);
      return;
    }
    const states = await readStates(trx, userId);
    const byKey: Record<string, NodeRecord> = {};
    for (const [uid, rec] of Object.entries(states)) {
      const k = plan.uidToId[uid];
      if (k) byKey[k] = rec;
    }
    const lineRows = await trx.selectFrom('line_state').select(['line_uid', 'collapsed', 'updated_at']).where('user_id', '=', userId).execute();
    const lines: Record<string, LineState> = {};
    for (const l of plan.lanes) {
      const r = lineRows.find((x) => x.line_uid === l.uid);
      if (r) lines[l.id] = { collapsed: !!r.collapsed, updatedAt: r.updated_at };
    }
    const closed = new Set((await trx.selectFrom('goal_periods').select(['node_uid', 'period_key']).where('user_id', '=', userId).execute()).map((r) => `${r.node_uid}:${r.period_key}`));
    const jobs = this.listJobs(plan, byKey, lines, closed);
    await this.saveJobs(trx, userId, jobs);
  };

  private async saveJobs(trx: Transaction<Database>, userId: number, jobs: readonly DueJob[]): Promise<void> {
    const now = new Date(this.now()).toISOString();
    const rows = await trx.selectFrom('timer_jobs').select(['job_key', 'due_at', 'node_uid', 'status']).where('user_id', '=', userId).execute();
    const known = new Map(rows.map((r) => [r.job_key, r]));
    for (const j of jobs) {
      const k = known.get(j.key);
      // An unchanged pending job is not rewritten
      if (k && k.status === 'pending' && k.due_at === j.dueAt && k.node_uid === j.nodeUid) continue;
      if (k) {
        // Due again: uncancelled, requirements met again, or its completion undone by the person (a
        // listed timer is never recorded as done, so a «done» job here was undone): pending, ready since now
        const readySince = k.status === 'pending' ? undefined : now;
        await trx
          .updateTable('timer_jobs')
          .set({ due_at: j.dueAt, node_uid: j.nodeUid, source: j.source, status: 'pending', result: null, updated_at: now, ...(readySince ? { created_at: readySince, done_at: null, attempts: 0 } : {}) })
          .where('user_id', '=', userId)
          .where('job_key', '=', j.key)
          .execute();
        continue;
      }
      await trx
        .insertInto('timer_jobs')
        .values({ user_id: userId, job_key: j.key, node_uid: j.nodeUid, due_at: j.dueAt, source: j.source, status: 'pending', attempts: 0, result: null, created_at: now, updated_at: now, done_at: null })
        .onConflict((oc) => oc.columns(['user_id', 'job_key']).doNothing())
        .execute();
    }
    await this.cancelPending(trx, userId, new Set(jobs.map((j) => j.key)), rows.filter((r) => r.status === 'pending').map((r) => r.job_key));
  }

  /** Pending jobs that are not due any more are cancelled (kept as history) */
  private async cancelPending(trx: Transaction<Database>, userId: number, keep: ReadonlySet<string> | null, pendingKeys?: readonly string[]): Promise<void> {
    const pending = pendingKeys ?? (await trx.selectFrom('timer_jobs').select('job_key').where('user_id', '=', userId).where('status', '=', 'pending').execute()).map((p) => p.job_key);
    const gone = pending.filter((k) => !keep?.has(k));
    if (!gone.length) return;
    const now = new Date(this.now()).toISOString();
    for (let i = 0; i < gone.length; i += 1000)
      await trx.updateTable('timer_jobs').set({ status: 'cancelled', result: 'not-due', updated_at: now }).where('user_id', '=', userId).where('status', '=', 'pending').where('job_key', 'in', gone.slice(i, i + 1000)).execute();
  }

  /** Due jobs of every account (oldest first); each one is claimed and applied in its own transaction */
  async runDue(limit: number = PLATFORM.timers.batch): Promise<{ done: number; skipped: number; postponed: number; failed: number }> {
    const out = { done: 0, skipped: 0, postponed: 0, failed: 0 };
    const nowIso = new Date(this.now()).toISOString();
    const due = await this.db.kysely.selectFrom('timer_jobs').select(['user_id', 'job_key']).where('status', '=', 'pending').where('due_at', '<=', nowIso).orderBy('due_at').limit(limit).execute();
    for (const j of due) {
      try {
        const r = await this.runJob(Number(j.user_id), j.job_key);
        if (r === 'done') out.done++;
        else if (r === 'postponed') out.postponed++;
        else if (r) out.skipped++;
      } catch (e) {
        out.failed++;
        this.log.warn(`Timer job ${j.job_key.slice(0, 80)} of account #${j.user_id} failed: ${e instanceof Error ? e.message : String(e)}`);
        await this.db.kysely
          .updateTable('timer_jobs')
          .set((eb) => ({ attempts: eb('attempts', '+', 1), updated_at: new Date(this.now()).toISOString() }))
          .where('user_id', '=', Number(j.user_id))
          .where('job_key', '=', j.job_key)
          .execute()
          .catch(() => undefined);
      }
    }
    return out;
  }

  /** One job under the account's lock and its row lock: null when another replica has it or it already ended */
  async runJob(userId: number, jobKey: string): Promise<JobOutcome | null> {
    return withAccount(this.db, userId, null, async (trx) => {
      const job = await trx.selectFrom('timer_jobs').selectAll().where('user_id', '=', userId).where('job_key', '=', jobKey).where('status', '=', 'pending').forUpdate().skipLocked().executeTakeFirst();
      if (!job) return null;
      const nowMs = this.now();
      if (Date.parse(job.due_at) > nowMs) return null;
      const finish = async (status: Exclude<JobStatus, 'pending'>, result: string) => {
        const at = new Date(this.now()).toISOString();
        await trx.updateTable('timer_jobs').set({ status, result, updated_at: at, done_at: at, attempts: Number(job.attempts) + 1 }).where('user_id', '=', userId).where('job_key', '=', jobKey).execute();
        return status;
      };
      // Held back by an active block: still pending, due again at the release (REQ_BLOCKING_EVAL)
      const postpone = async (until: Date): Promise<JobOutcome> => {
        await trx.updateTable('timer_jobs').set({ due_at: until.toISOString(), result: 'held', updated_at: new Date(this.now()).toISOString() }).where('user_id', '=', userId).where('job_key', '=', jobKey).execute();
        return 'postponed';
      };
      const c = await this.plans.ensureElements(trx, userId);
      if (!c.plan) return finish('skipped', 'plan-invalid');
      const ctx = await this.plans.progressContext(trx, userId);
      const plan = ctx.plan;
      const key = plan.uidToId[job.node_uid];
      if (!key) return finish('skipped', 'gone');
      if (job.job_key.startsWith(GOAL_PREFIX)) return finish(await this.closeGoal(trx, userId, plan, key, ctx.byKey, job.job_key.slice(GOAL_PREFIX.length + job.node_uid.length + 1)), 'goal');
      const now = new Date(nowMs);
      const ev = evaluatePlan(plan, ctx.byKey, now, ctx.linesByKey);
      const op = planTimerCompletion(plan, ev, key);
      if (!op) {
        const due = computeTimerDue(plan, ev, key);
        if (due.held) return postpone(due.dueAt ?? new Date(nowMs + PLATFORM.timers.heldRetryMs));
        // Cancelled, done by hand, requirements undone: the timer keeps the result it has
        return finish('skipped', 'not-due');
      }
      // The completion instant is the due one (the core's: its time, or when its requirements were met if later)
      const effective = String(op.patch.doneAt ?? job.due_at);
      const records = await this.plans.writeRecords(trx, userId, plan, ctx.states, ctx.byKey, [op], now, null);
      await writeStateAudit(trx, { userId, nodeUid: job.node_uid, kind: 'timer', actor: SYSTEM_ACTOR, from: 'pending', to: 'done', rules: [], reason: job.source, effectiveAt: effective, rev: c.rev });
      await this.plans.runWriteHooks({ trx, userId, rev: c.rev, reason: 'timer', plan, def: c.def, touched: Object.keys(records) });
      await appendChange(trx, userId, { kind: 'state', records }, Object.keys(records));
      return finish('done', 'completed');
    });
  }

  /** Stores the result of a goal period that ended (one row per period: a second run changes nothing) */
  private async closeGoal(trx: Transaction<Database>, userId: number, plan: CompiledPlan, key: string, byKey: Record<string, NodeRecord>, periodKey: string): Promise<Exclude<JobStatus, 'pending'>> {
    const n = plan.nodes[key];
    if (!n?.recurrence || !n.goal) return 'skipped';
    const now = new Date(this.now());
    const period = listGoalPeriods(n.recurrence, n.goal, new Date(now.getTime() - PLATFORM.timers.goalLookbackMs), now).find((p) => p.key === periodKey);
    if (!period) return 'skipped';
    const result = closeGoalPeriod(n.recurrence, n.goal, byKey[key]?.occurrences ?? {}, period, now);
    if (!result) return 'skipped';
    await trx
      .insertInto('goal_periods')
      .values({ user_id: userId, node_uid: n.uid, period_key: result.periodKey, status: result.status, successes: result.successes, opportunities: result.opportunities, closed_at: result.closedAt, created_at: now.toISOString() })
      .onConflict((oc) => oc.columns(['user_id', 'node_uid', 'period_key']).doNothing())
      .execute();
    return 'done';
  }

  /** Recomputes the jobs of every account (start-up: plans written before the job existed, or after a restore) */
  async rescanAll(): Promise<number> {
    const users = await this.db.kysely.selectFrom('plans').select('user_id').execute();
    let n = 0;
    for (const u of users) {
      const userId = Number(u.user_id);
      try {
        await withAccount(this.db, userId, null, async (trx) => {
          const c = await this.plans.ensureElements(trx, userId);
          await this.hook({ trx, userId, rev: c.rev, reason: 'timer', plan: c.plan, def: c.def, touched: [] });
        });
        n++;
      } catch (e) {
        this.log.warn(`Timers of account #${userId} not scheduled: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return n;
  }

  /** Every replica sweeps (the claims make it safe); the first sweep also rescans every account */
  start(): () => void {
    let first = true;
    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        if (first) {
          first = false;
          await this.rescanAll();
        }
        await this.runDue();
      } catch (e) {
        this.log.warn(`Timer sweep failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        this.running = false;
      }
    };
    this.timer = setInterval(() => void tick(), PLATFORM.timers.sweepMs);
    this.timer.unref();
    void tick();
    return () => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
    };
  }

  /** Jobs kept as history are pruned after a while */
  async prune(): Promise<number> {
    const cutoff = new Date(this.now() - PLATFORM.timers.keepMs).toISOString();
    const r = await sql`delete from timer_jobs where status <> 'pending' and updated_at < ${cutoff}`.execute(this.db.kysely);
    return Number(r.numAffectedRows ?? 0n);
  }
}
