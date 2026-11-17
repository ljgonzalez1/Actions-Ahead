import { FALLBACK_LOCALE, LOCALES, PLATFORM, type LocaleCode } from '@plan/config';
import { buildOccurrenceKey, evaluatePlan, expandOccurrences, type CompiledPlan, type NodeRecord } from '@plan/core';
import { localeSync } from '@plan/i18n/all';
import { sql, type Transaction } from 'kysely';
import { createHash } from 'node:crypto';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import type { Notifications } from './notifications.ts';
import type { PlanWriteContext, Plans } from './plans.ts';
import { readStates } from './progress.ts';

/**
 * Reminders of the occurrences of recurring steps (REQ_RECURRENCE_NOTIFY, REQ_PUSH_SEND), sent by the
 * server with the app closed.
 *
 *  · One durable job per occurrence + rule + channel: key `<series uid>@<occurrence>:<rule>:<channel>`
 *    (unique per account), its due instant derived from the occurrence's effective start in the series
 *    zone. Every write of the plan or of the progress recomputes the jobs of the next days in its
 *    transaction: a moved occurrence or a changed series/zone updates the due instant of its pending job;
 *    a cancelled occurrence, one already done/failed/cancelled, or a deleted series withdraws it.
 *    Sent reminders stay as history.
 *  · Delivery: every replica sweeps; a job is claimed with FOR UPDATE SKIP LOCKED (status «sending»
 *    with a lease), checked again just before sending (still pending in the current plan, not stale),
 *    and sent by Web Push (VAPID) to the account's devices with a stable topic. 404/410 retire the
 *    subscription; a transient failure goes back to pending with an exponential, jittered wait and the
 *    same key (one logical delivery); after maxAttempts it is «failed». A lease that ran out (a replica
 *    died while sending) is claimed again.
 *  · The notification opens `/?step=<uid>&occurrence=<key>` (the service worker's notificationclick
 *    navigates to `data.url`; the app checks the permission of the plan when it opens it).
 */

const RULE = 'start';
const CHANNEL = 'push';
type Status = 'pending' | 'sending' | 'sent' | 'cancelled' | 'failed' | 'skipped';
const FINAL_RESULTS = new Set(['done', 'failed', 'cancelled']);

const localeOf = (v: string | null): LocaleCode => (LOCALES.some((l) => l.code === v) ? (v as LocaleCode) : FALLBACK_LOCALE);
export const reminderKeyOf = (uid: string, occurrence: string): string => `${buildOccurrenceKey(uid, occurrence)}:${RULE}:${CHANNEL}`;
const topicOf = (key: string): string => createHash('sha256').update(key).digest('base64url').slice(0, 32);

export interface ReminderJob {
  key: string;
  nodeUid: string;
  occKey: string;
  dueAt: string;
}

/**
 * The reminders a plan should have in [from, to): one per pending occurrence of every series that is
 * still on its way. A series cancelled (by itself or with its line, REQ_CANCEL_NODE), marked as
 * failed, left off the route by a decision, or in an archived line reminds of nothing: its pending
 * reminders are withdrawn by the next write, and one already claimed is dropped just before sending.
 */
export function listReminders(plan: CompiledPlan, states: Readonly<Record<string, NodeRecord | undefined>>, from: Date, to: Date, leadMinutes: number = PLATFORM.reminders.defaultLeadMinutes, now: Date = from): ReminderJob[] {
  const out: ReminderJob[] = [];
  const leadMs = leadMinutes * 60_000;
  const series = Object.values(plan.nodes).filter((n) => !!n.recurrence);
  if (!series.length) return out;
  const archived = new Set(plan.lanes.filter((l) => l.archived || l.cancelled).map((l) => l.id));
  const byKey: Record<string, NodeRecord | undefined> = {};
  for (const n of Object.values(plan.nodes)) byKey[n.id] = states[n.uid];
  const ev = evaluatePlan(plan, byKey, now);
  for (const n of series) {
    if (!n.recurrence) continue;
    const st = ev.nodes[n.id]?.status;
    if (archived.has(n.lane) || st === 'cancelled' || st === 'failed' || st === 'excluded' || states[n.uid]?.phase === 'cancelled' || states[n.uid]?.phase === 'failed') continue;
    const results = states[n.uid]?.occurrences ?? {};
    for (const o of expandOccurrences(n.recurrence, new Date(from.getTime() + leadMs), new Date(to.getTime() + leadMs)).occurrences) {
      if (o.cancelled) continue;
      const r = Object.hasOwn(results, o.key) ? results[o.key] : undefined;
      if (r && FINAL_RESULTS.has(r.status)) continue;
      out.push({ key: reminderKeyOf(n.uid, o.key), nodeUid: n.uid, occKey: o.key, dueAt: new Date(o.start.getTime() - leadMs).toISOString() });
    }
  }
  return out;
}

export class Reminders {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly plans: Plans,
    private readonly push: Notifications,
    private readonly log: Log,
    private readonly now: () => number = Date.now,
  ) {}

  /** Write hook: the reminder jobs of the next days follow the plan and its progress (same transaction) */
  readonly hook = async (ctx: PlanWriteContext): Promise<void> => {
    const { trx, userId, plan } = ctx;
    const hasSeries = !!plan && Object.values(plan.nodes).some((n) => !!n.recurrence);
    const existing = await trx.selectFrom('reminder_jobs').select(['reminder_key', 'due_at', 'status']).where('user_id', '=', userId).where('status', 'in', ['pending', 'sending']).execute();
    if (!plan || !hasSeries) {
      if (existing.length) await this.cancel(trx, userId, existing.map((e) => e.reminder_key), 'not-due');
      return;
    }
    const states = await readStates(trx, userId);
    const now = new Date(this.now());
    const jobs = listReminders(plan, states, now, new Date(now.getTime() + PLATFORM.reminders.horizonMs));
    await this.save(trx, userId, jobs, existing);
  };

  private async save(trx: Transaction<Database>, userId: number, jobs: readonly ReminderJob[], existing: ReadonlyArray<{ reminder_key: string; due_at: string; status: string }>): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    const open = new Map(existing.map((e) => [e.reminder_key, e]));
    // Withdrawn earlier and due again (a series or an occurrence cancelled and then brought back):
    // the same reminder is scheduled again (one sent, or dropped as stale, stays as it is)
    const listed = jobs.filter((j) => !open.has(j.key)).map((j) => j.key);
    const withdrawn = new Set<string>();
    for (let i = 0; i < listed.length; i += 1000) {
      const rows = await trx.selectFrom('reminder_jobs').select('reminder_key').where('user_id', '=', userId).where('status', '=', 'cancelled').where('last_error', 'in', ['withdrawn', 'not-due']).where('reminder_key', 'in', listed.slice(i, i + 1000)).execute();
      for (const r of rows) withdrawn.add(r.reminder_key);
    }
    for (const j of jobs) {
      const e = open.get(j.key);
      if (e && e.due_at === j.dueAt) continue;
      if (e) {
        // Moved (an exception, the series, the zone): the pending reminder follows its occurrence
        await trx.updateTable('reminder_jobs').set({ due_at: j.dueAt, next_attempt_at: j.dueAt, status: 'pending', lease_until: null, updated_at: nowIso }).where('user_id', '=', userId).where('reminder_key', '=', j.key).where('status', 'in', ['pending', 'sending']).execute();
        continue;
      }
      if (withdrawn.has(j.key)) {
        await trx.updateTable('reminder_jobs').set({ due_at: j.dueAt, next_attempt_at: j.dueAt, status: 'pending', attempts: 0, last_error: null, lease_until: null, updated_at: nowIso }).where('user_id', '=', userId).where('reminder_key', '=', j.key).where('status', '=', 'cancelled').execute();
        continue;
      }
      await trx
        .insertInto('reminder_jobs')
        .values({ user_id: userId, reminder_key: j.key, node_uid: j.nodeUid, occ_key: j.occKey, rule: RULE, channel: CHANNEL, due_at: j.dueAt, status: 'pending', attempts: 0, next_attempt_at: j.dueAt, lease_until: null, last_error: null, sent_at: null, created_at: nowIso, updated_at: nowIso })
        .onConflict((oc) => oc.columns(['user_id', 'reminder_key']).doNothing())
        .execute();
    }
    const keep = new Set(jobs.map((j) => j.key));
    const gone = existing.filter((e) => !keep.has(e.reminder_key) && Date.parse(e.due_at) > this.now()).map((e) => e.reminder_key);
    if (gone.length) await this.cancel(trx, userId, gone, 'withdrawn');
  }

  private async cancel(trx: Transaction<Database>, userId: number, keys: readonly string[], why: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (let i = 0; i < keys.length; i += 1000)
      await trx.updateTable('reminder_jobs').set({ status: 'cancelled', last_error: why, updated_at: nowIso }).where('user_id', '=', userId).where('reminder_key', 'in', keys.slice(i, i + 1000)).where('status', 'in', ['pending', 'sending']).execute();
  }

  /** Claims due reminders of every account (FOR UPDATE SKIP LOCKED + a lease) */
  private async claim(limit: number): Promise<Array<{ user_id: number; reminder_key: string; node_uid: string; occ_key: string; due_at: string; attempts: number }>> {
    const nowIso = new Date(this.now()).toISOString();
    const lease = new Date(this.now() + PLATFORM.reminders.leaseMs).toISOString();
    const r = await sql<{ user_id: number; reminder_key: string; node_uid: string; occ_key: string; due_at: string; attempts: number }>`
      update reminder_jobs set status = 'sending', lease_until = ${lease}, attempts = attempts + 1, updated_at = ${nowIso}
      where (user_id, reminder_key) in (
        select user_id, reminder_key from reminder_jobs
        where ((status = 'pending' and next_attempt_at <= ${nowIso}) or (status = 'sending' and lease_until < ${nowIso}))
        order by next_attempt_at limit ${limit} for update skip locked)
      returning user_id, reminder_key, node_uid, occ_key, due_at, attempts`.execute(this.db.kysely);
    return r.rows.map((x) => ({ ...x, user_id: Number(x.user_id), attempts: Number(x.attempts) }));
  }

  private async finish(userId: number, key: string, status: Status, error: string | null, nextAttemptAt: string | null = null): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    await this.db.kysely
      .updateTable('reminder_jobs')
      .set({ status, last_error: error, lease_until: null, updated_at: nowIso, ...(status === 'sent' ? { sent_at: nowIso } : {}), ...(nextAttemptAt ? { next_attempt_at: nextAttemptAt } : {}) })
      .where('user_id', '=', userId)
      .where('reminder_key', '=', key)
      .where('status', '=', 'sending')
      .execute();
  }

  /** Is the occurrence still a pending one of the current plan? (checked just before sending) */
  private async stillDue(userId: number, nodeUid: string, occKey: string): Promise<{ title: string; start: Date } | null> {
    const c = await this.plans.current(userId);
    const key = c.plan?.uidToId[nodeUid];
    const n = key ? c.plan?.nodes[key] : undefined;
    if (!n?.recurrence) return null;
    const states = await readStates(this.db.kysely, userId);
    const now = new Date(this.now());
    // The whole plan (a cancelled line or a decision may have taken the series off its way)
    const occ = listReminders(c.plan as CompiledPlan, states, new Date(now.getTime() - PLATFORM.reminders.staleMs - PLATFORM.reminders.horizonMs), new Date(now.getTime() + PLATFORM.reminders.horizonMs), PLATFORM.reminders.defaultLeadMinutes, now).find((j) => j.nodeUid === nodeUid && j.occKey === occKey);
    if (!occ) return null;
    return { title: n.title, start: new Date(Date.parse(occ.dueAt) + PLATFORM.reminders.defaultLeadMinutes * 60_000) };
  }

  /** Sends the due reminders (every replica may run it: the claims make it safe) */
  async runDue(limit: number = PLATFORM.reminders.batch): Promise<{ sent: number; retried: number; dropped: number }> {
    const out = { sent: 0, retried: 0, dropped: 0 };
    for (const j of await this.claim(limit)) {
      try {
        if (this.now() - Date.parse(j.due_at) > PLATFORM.reminders.staleMs) {
          await this.finish(j.user_id, j.reminder_key, 'cancelled', 'stale');
          out.dropped++;
          continue;
        }
        const due = await this.stillDue(j.user_id, j.node_uid, j.occ_key);
        if (!due) {
          await this.finish(j.user_id, j.reminder_key, 'cancelled', 'withdrawn');
          out.dropped++;
          continue;
        }
        const user = await this.db.kysely.selectFrom('users').select(['locale', 'status']).where('id', '=', j.user_id).executeTakeFirst();
        if (!user || user.status !== 'active') {
          await this.finish(j.user_id, j.reminder_key, 'cancelled', 'account');
          out.dropped++;
          continue;
        }
        const { m } = localeSync(localeOf(user.locale));
        const payload = { title: m.areas.server.push.reminderTitle({ title: due.title.slice(0, 120) }), body: m.areas.server.push.reminderAt({ date: due.start.toISOString() }), tag: j.reminder_key, url: `/?step=${j.node_uid}&occurrence=${encodeURIComponent(j.occ_key)}` };
        const r = await this.push.deliver(j.user_id, payload, topicOf(j.reminder_key));
        if (r.delivered > 0 || (r.devices > 0 && r.transient === 0)) {
          await this.finish(j.user_id, j.reminder_key, r.delivered > 0 ? 'sent' : 'skipped', r.delivered > 0 ? null : 'no-device');
          if (r.delivered > 0) out.sent++;
          else out.dropped++;
        } else if (r.devices === 0) {
          await this.finish(j.user_id, j.reminder_key, 'skipped', 'no-device');
          out.dropped++;
        } else if (j.attempts >= PLATFORM.reminders.maxAttempts) {
          await this.finish(j.user_id, j.reminder_key, 'failed', 'transient');
          out.dropped++;
        } else {
          // Transient: the same logical reminder later (exponential wait with jitter)
          const wait = Math.min(PLATFORM.reminders.retryMaxMs, PLATFORM.reminders.retryMinMs * 2 ** (j.attempts - 1));
          await this.finish(j.user_id, j.reminder_key, 'pending', 'transient', new Date(this.now() + wait / 2 + Math.random() * (wait / 2)).toISOString());
          out.retried++;
        }
      } catch (e) {
        this.log.warn(`Reminder ${j.reminder_key.slice(0, 80)} not sent: ${e instanceof Error ? e.message : String(e)}`);
        await this.finish(j.user_id, j.reminder_key, 'pending', 'error', new Date(this.now() + PLATFORM.reminders.retryMinMs).toISOString()).catch(() => undefined);
      }
    }
    return out;
  }

  start(): () => void {
    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        await this.runDue();
      } catch (e) {
        this.log.warn(`Reminder sweep failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        this.running = false;
      }
    };
    this.timer = setInterval(() => void tick(), PLATFORM.reminders.sweepMs);
    this.timer.unref();
    return () => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
    };
  }
}
