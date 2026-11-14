import { ECDH, randomUUID } from 'node:crypto';
import { DAY_MS, FALLBACK_LOCALE, LOCALES, NOTIFICATIONS, NOTIFY_TITLE_MAX, SECOND_MS, type LocaleCode } from '@plan/config';
import { DEVICE_ID, dueNotifications, evaluatePlan, type DueNotification, type LineState, type NodeRecord, type PushDeviceStatus, type PushKeyResponse, type UserPrefs } from '@plan/core';
import { formatReminderWhen } from '@plan/i18n';
import { localeSync } from '@plan/i18n/all';
import type { Selectable } from 'kysely';
import webpush from 'web-push';
import type { Log } from '../bootstrap.ts';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { getSetting, parseJson, sha256, withAccount } from '../db/util.ts';
import { backupMaintenance } from './backup/references.ts';
import { badRequest, conflict } from './errors.ts';
import { registerOfflineDevice } from './offline.ts';
import type { Plans } from './plans.ts';

export const SETTING_VAPID_PUBLIC = 'vapid_public';
export const SETTING_VAPID_PRIVATE = 'vapid_private';
const SENT_KEEP_DAYS = 90;
const ENDPOINT_MAX = 2048;
const PUSH_TIMEOUT_MS = 13 * SECOND_MS;
const LEASE_MS = 2 * NOTIFICATIONS.tickMs;
const MAX_JOBS_PER_TICK = 100;
const INSERT_BATCH = 200;
const ENCODED_KEY = /^[A-Za-z0-9_\-+/]+={0,2}$/;
const HASH = /^[a-f0-9]{64}$/;

const badSubscription = () => badRequest('push-endpoint', 'Invalid push subscription or device');
const usedEndpoint = () => conflict('push-endpoint', 'The endpoint is already registered on another device');
const localeOf = (value: string | null): LocaleCode => LOCALES.find(({ code }) => code === value)?.code ?? FALLBACK_LOCALE;

function parseDevice(device: unknown): string {
  if (typeof device !== 'string' || !DEVICE_ID.test(device)) throw badSubscription();
  return device;
}

function endpointUrl(endpoint: unknown): string {
  if (typeof endpoint !== 'string' || endpoint.length > ENDPOINT_MAX) throw badSubscription();
  let url: URL;
  try { url = new URL(endpoint); } catch { throw badSubscription(); }
  const extra = (process.env['PUSH_ALLOWED_HOSTS'] ?? '').split(',').map((host) => host.trim().toLowerCase());
  const trusted = NOTIFICATIONS.pushHosts.some((pattern) => pattern.test(url.hostname)) || extra.includes(url.hostname);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || !trusted) throw badSubscription();
  return url.href;
}

function decodeKey(input: unknown, size: number): Buffer {
  if (typeof input !== 'string' || input.length > 100 || !ENCODED_KEY.test(input)) throw badSubscription();
  const decoded = Buffer.from(input, 'base64url');
  if (decoded.length !== size) throw badSubscription();
  return decoded;
}

function parseSubscription(input: unknown, now: number) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badSubscription();
  const { device, endpoint, keys, expirationTime } = input as Record<string, unknown>;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw badSubscription();
  const { p256dh, auth } = keys as Record<string, unknown>;
  const key = decodeKey(p256dh, 65);
  if (key[0] !== 4) throw badSubscription();
  try { ECDH.convertKey(key, 'prime256v1'); } catch { throw badSubscription(); }
  let expiresAt: string | null = null;
  if (expirationTime !== undefined && expirationTime !== null) {
    if (typeof expirationTime !== 'number' || !Number.isSafeInteger(expirationTime) || expirationTime <= now || expirationTime > Date.UTC(9999, 11, 31)) throw badSubscription();
    expiresAt = new Date(expirationTime).toISOString();
  }
  return { device: parseDevice(device), endpoint: endpointUrl(endpoint), p256dh: key.toString('base64url'), auth: decodeKey(auth, 16).toString('base64url'), expiresAt };
}

type Subscription = Selectable<Database['push_subscriptions']>;
type Job = Selectable<Database['push_jobs']>;
type Outcome = NonNullable<Job['outcome']>;
type Payload = { title: string; body: string; tag: string; url: string; accountUid: string; deviceId: string; lang: string };
type PushTransport = (...args: Parameters<typeof webpush.sendNotification>) => Promise<unknown>;

interface ReminderState {
  stamp: string;
  at: number;
  accountUid: string;
  planUid: string;
  locale: ReturnType<typeof localeSync>;
  due: Map<string, DueNotification>;
}

/** Schedules the same logical reminder for each registered device, across API replicas. */
export class Notifications {
  private keys: { publicKey: string; privateKey: string } | null = null;
  private subject = 'mailto:admin@example.com';
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private lastPrune = 0;

  constructor(
    private readonly db: Db,
    private readonly cfg: ServerConfig,
    private readonly plans: Plans,
    private readonly log: Log,
    private readonly transport: PushTransport = webpush.sendNotification,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async start(): Promise<void> {
    let { publicKey, privateKey } = this.cfg.vapid;
    if (!publicKey || !privateKey) {
      publicKey = await getSetting(this.db.kysely, SETTING_VAPID_PUBLIC);
      privateKey = await getSetting(this.db.kysely, SETTING_VAPID_PRIVATE);
    }
    if (!publicKey || !privateKey) {
      this.log.warn('Push notifications are off: no VAPID keys (run «migrate»)');
      return;
    }
    this.keys = { publicKey, privateKey };
    this.subject = this.cfg.vapid.subject ?? (this.cfg.publicUrl?.startsWith('https://') ? this.cfg.publicUrl : this.subject);
    this.stopped = false;
    this.timer ??= setInterval(() => void this.runDue(), NOTIFICATIONS.tickMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  publicKey(): PushKeyResponse | null {
    return this.keys ? { publicKey: this.keys.publicKey } : null;
  }

  async subscribe(userId: number, input: unknown): Promise<void> {
    const sub = parseSubscription(input);
    const now = nowIso();
    const row = { user_id: userId, endpoint_hash: sha256(sub.endpoint), endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, failures: 0, created_at: now, updated_at: now };
    const set = { user_id: userId, p256dh: row.p256dh, auth: row.auth, failures: 0, updated_at: now };
    const ins = this.db.kysely.insertInto('push_subscriptions').values(row);
    await ins.onConflict((oc) => oc.column('endpoint_hash').doUpdateSet(set)).execute();
  }

  async unsubscribe(userId: number, endpoint: unknown): Promise<void> {
    if (typeof endpoint !== 'string' || endpoint.length > ENDPOINT_MAX) throw badRequest('push-endpoint', 'Invalid subscription');
    await this.db.kysely.deleteFrom('push_subscriptions').where('user_id', '=', userId).where('endpoint_hash', '=', sha256(endpoint)).execute();
  }

  private async list(userId?: number): Promise<PushRow[]> {
    let q = this.db.kysely.selectFrom('push_subscriptions').selectAll();
    if (userId !== undefined) q = q.where('user_id', '=', userId);
    return (await q.execute()).map((s) => ({ id: Number(s.id), userId: Number(s.user_id), endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth, failures: Number(s.failures) }));
  }

  async test(userId: number, locale: string | null): Promise<number> {
    const { m } = localeSync(localeOf(locale));
    let sent = 0;
    for (const s of await this.list(userId)) if (await this.send(s, { title: m.notify.test, body: m.notify.testBody, tag: 'test', url: '/' })) sent++;
    return sent;
  }

  private async send(s: PushRow, payload: { title: string; body: string; tag: string; url: string }): Promise<boolean> {
    if (!this.keys) return false;
    try {
      await withAccount(this.db, userId, null, async (trx) => {
        await registerOfflineDevice(trx, userId, sub.device);
        const existing = await trx.selectFrom('push_subscriptions').select(['id', 'user_id', 'device_id']).where('endpoint_hash', '=', hash).forUpdate().executeTakeFirst();
        if (existing && (existing.user_id !== userId || (existing.device_id !== null && existing.device_id !== sub.device))) throw usedEndpoint();
        if (existing?.device_id === null) await trx.deleteFrom('push_subscriptions').where('id', '=', existing.id).execute();
        const data = { endpoint_hash: hash, endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, expires_at: sub.expiresAt, failures: 0, updated_at: updatedAt };
        await trx.insertInto('push_subscriptions').values({ ...data, user_id: userId, device_id: sub.device, created_at: updatedAt })
          .onConflict((oc) => oc.columns(['user_id', 'device_id']).doUpdateSet(data)).execute();
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw usedEndpoint();
      throw error;
    }
  }

  async unsubscribe(userId: number, input: unknown, legacyHash?: unknown): Promise<void> {
    const device = parseDevice(input);
    await withAccount(this.db, userId, null, async (trx) => {
      await trx.deleteFrom('push_subscriptions').where('user_id', '=', userId).where('device_id', '=', device).execute();
      if (typeof legacyHash === 'string' && HASH.test(legacyHash)) {
        await trx.deleteFrom('push_subscriptions').where('user_id', '=', userId).where('device_id', 'is', null).where('endpoint_hash', '=', legacyHash).execute();
      }
    });
  }

  private subscription(userId: number, device: string, at: Date): Promise<Subscription | undefined> {
    return this.db.kysely.selectFrom('push_subscriptions').selectAll().where('user_id', '=', userId).where('device_id', '=', device)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', at.toISOString())])).executeTakeFirst();
  }

  async status(userId: number, input: unknown, legacyHash: unknown): Promise<PushDeviceStatus> {
    const device = parseDevice(input);
    const current = await this.db.kysely.selectFrom('push_subscriptions').select(['endpoint_hash', 'expires_at'])
      .where('user_id', '=', userId).where('device_id', '=', device).executeTakeFirst();
    if (current) return {
      endpointHash: current.endpoint_hash,
      ...(current.expires_at && current.expires_at <= this.clock().toISOString() ? { needsRenewal: true } : {}),
    };
    if (typeof legacyHash === 'string' && HASH.test(legacyHash)) {
      const legacy = await this.db.kysely.selectFrom('push_subscriptions').select('endpoint_hash').where('user_id', '=', userId)
        .where('device_id', 'is', null).where('endpoint_hash', '=', legacyHash).executeTakeFirst();
      if (legacy) return { endpointHash: legacy.endpoint_hash, needsBinding: true };
    }
    return { endpointHash: null };
  }

  async test(userId: number, accountUid: string, locale: string | null, input: unknown): Promise<number> {
    const deviceId = parseDevice(input);
    const sub = await this.subscription(userId, deviceId, this.clock());
    if (!sub || !this.keys) return 0;
    const { m, fmt } = localeSync(localeOf(locale));
    const tag = randomUUID().replace(/-/g, '');
    const status = await this.send(sub, { title: m.notify.test, body: m.notify.testBody, tag, url: '/', accountUid, deviceId, lang: fmt.tag }, NOTIFICATIONS.ttlSeconds);
    await this.recordSubscriptionResult(sub, status);
    return status === 201 ? 1 : 0;
  }

  private async send(sub: Subscription, payload: Payload, ttl: number): Promise<number> {
    if (!this.keys) return 503;
    try {
      // Revalidate endpoints from persisted state before contacting a provider.
      endpointUrl(sub.endpoint);
    } catch { return 410; }
    try {
      await this.transport({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
        vapidDetails: { subject: this.subject, ...this.keys },
        TTL: ttl,
        topic: payload.tag.slice(0, 32),
        urgency: 'normal',
        timeout: PUSH_TIMEOUT_MS,
        ...(process.env['HTTPS_PROXY'] ? { proxy: process.env['HTTPS_PROXY'] } : {}),
      });
      return 201;
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error ? Number(error.statusCode) : 0;
      this.log.warn(`Push delivery failed (${status || 'network'})`);
      return status;
    }
  }

  private async recordSubscriptionResult(sub: Subscription, status: number): Promise<void> {
    const db = this.db.kysely;
    const current = { id: sub.id, endpoint: sub.endpoint_hash, updated: sub.updated_at };
    if (status === 404 || status === 410) {
      await db.updateTable('push_subscriptions').set({ expires_at: this.clock().toISOString() })
        .where('id', '=', current.id).where('endpoint_hash', '=', current.endpoint).where('updated_at', '=', current.updated).execute();
    } else if (status === 201 || (status >= 400 && status < 500 && status !== 408 && status !== 429)) {
      await db.updateTable('push_subscriptions').set((eb) => ({ failures: status === 201 ? 0 : eb('failures', '+', 1) }))
        .where('id', '=', current.id).where('endpoint_hash', '=', current.endpoint).where('updated_at', '=', current.updated).execute();
    }
  }

  private async reminders(userId: number, to: Date, previous?: ReminderState): Promise<ReminderState | null> {
    return this.db.kysely.transaction().setIsolationLevel('repeatable read').execute(async (trx) => {
      const user = await trx.selectFrom('users').innerJoin('plans', 'plans.user_id', 'users.id')
        .select(['users.uid', 'users.locale', 'users.prefs', 'plans.epoch', 'plans.seq', 'plans.seq_hash'])
        .where('users.id', '=', userId).where('users.status', '=', 'active').where('users.role', '=', 'user').executeTakeFirst();
      if (!user) return null;
      const stamp = JSON.stringify([user.uid, user.epoch, user.seq, user.seq_hash, user.locale, user.prefs]);
      if (previous?.stamp === stamp && to.getTime() - previous.at < NOTIFICATIONS.tickMs) return previous;
      const { plan } = await this.plans.compiled(trx, userId);
      if (!plan) return null;
      const states = await this.plans.states(trx, userId);
      const lineRows = await this.plans.lineStates(trx, userId);
      const byKey: Record<string, NodeRecord> = {};
      for (const [uid, record] of Object.entries(states)) {
        const key = plan.uidToId[uid];
        if (key) byKey[key] = record;
      }
      const lines: Record<string, LineState> = {};
      for (const line of plan.lanes) {
        const state = lineRows[line.uid];
        if (state) lines[line.id] = state;
      }
      const evaluation = evaluatePlan(plan, byKey, to, lines);
      const from = new Date(to.getTime() - NOTIFICATIONS.staleMs);
      const due = new Map(dueNotifications(plan, evaluation, from, to).map((reminder) => [sha256(`${plan.uid}|${user.epoch}|${reminder.key}`), reminder]));
      const hourCycle = parseJson<UserPrefs>(user.prefs, {}).hourCycle;
      const locale = localeSync(localeOf(user.locale), hourCycle === 'h12' || hourCycle === 'h23' ? hourCycle : null);
      return { stamp, at: to.getTime(), accountUid: user.uid, planUid: plan.uid, locale, due };
    });
  }

  private async enqueue(userId: number, devices: readonly string[], state: ReminderState, now: Date): Promise<void> {
    if (!state.due.size) return;
    const oldReceipts = await this.db.kysely.selectFrom('notifications_sent').select('nkey').where('user_id', '=', userId)
      .where('sent_at', '>', new Date(now.getTime() - NOTIFICATIONS.staleMs).toISOString()).execute();
    const legacy = new Set(oldReceipts.map(({ nkey }) => nkey));
    const rows = [...state.due.entries()].flatMap(([nkey, reminder]) => {
      if (legacy.has(sha256(`${state.planUid}|${reminder.key}`))) return [];
      const scheduledAt = reminder.at.toISOString();
      return devices.map((device) => ({ user_id: userId, device_id: device, nkey, scheduled_at: scheduledAt, next_at: scheduledAt }));
    });
    for (let offset = 0; offset < rows.length; offset += INSERT_BATCH) {
      await this.db.kysely.insertInto('push_jobs').values(rows.slice(offset, offset + INSERT_BATCH)).onConflict((oc) => oc.doNothing()).execute();
    }
  }

  private async claim(now: Date): Promise<Job | undefined> {
    const at = now.toISOString();
    const cutoff = new Date(now.getTime() - NOTIFICATIONS.staleMs).toISOString();
    return this.db.kysely.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('push_jobs').selectAll().where('finished_at', 'is', null)
        .where('next_at', '<=', at).where('scheduled_at', '>', cutoff)
        .where((eb) => eb.or([eb('lease_until', 'is', null), eb('lease_until', '<=', at)]))
        .orderBy('next_at').orderBy('user_id').orderBy('device_id').orderBy('nkey').limit(1).forUpdate().skipLocked().executeTakeFirst();
      if (!row) return undefined;
      const job = { ...row, lease_id: randomUUID(), lease_until: new Date(now.getTime() + LEASE_MS).toISOString(), attempts: row.attempts + 1 };
      await trx.updateTable('push_jobs').set({ lease_id: job.lease_id, lease_until: job.lease_until, attempts: job.attempts })
        .where('user_id', '=', row.user_id).where('device_id', '=', row.device_id).where('nkey', '=', row.nkey).execute();
      return job;
    });
  }

  private async finish(job: Job, now: Date, outcome: Outcome | null, nextAt?: string): Promise<void> {
    await this.db.kysely.updateTable('push_jobs').set({
      lease_id: null, lease_until: null, finished_at: outcome ? now.toISOString() : null, outcome,
      ...(nextAt ? { next_at: nextAt } : {}),
    }).where('user_id', '=', job.user_id).where('device_id', '=', job.device_id).where('nkey', '=', job.nkey)
      .where('lease_id', '=', job.lease_id).execute();
  }

  private async deliver(job: Job, known: Map<number, ReminderState>): Promise<void> {
    const now = this.clock();
    if (job.attempts > NOTIFICATIONS.maxFailures) return this.finish(job, now, 'failed');
    const state = await this.reminders(job.user_id, now, known.get(job.user_id));
    if (state) known.set(job.user_id, state);
    const reminder = state?.due.get(job.nkey);
    if (!state || !reminder) return this.finish(job, now, 'cancelled');
    const sub = await this.subscription(job.user_id, job.device_id, this.clock());
    if (!sub) return this.finish(job, now, 'cancelled');
    if (await backupMaintenance(this.db.kysely)) return;
    const sendAt = this.clock().getTime();
    const expires = reminder.at.getTime() + NOTIFICATIONS.staleMs;
    if (sendAt >= expires || Date.parse(job.lease_until ?? '') <= sendAt + PUSH_TIMEOUT_MS) return this.finish(job, this.clock(), sendAt >= expires ? 'cancelled' : null);
    const { m, fmt } = state.locale;
    const lead = m.notify.lead({ offsetH: reminder.offsetH, dateOnly: reminder.dateOnly });
    const when = formatReminderWhen(fmt, reminder);
    const status = await this.send(sub, {
      title: m.notify.title({ lead, step: reminder.step.slice(0, NOTIFY_TITLE_MAX) }),
      body: m.notify.body({ field: m.notify.field[reminder.field], when, line: reminder.line }),
      tag: job.nkey,
      url: `/?step=${reminder.nodeUid}&plan=${state.planUid}&account=${state.accountUid}`,
      accountUid: state.accountUid,
      deviceId: job.device_id,
      lang: fmt.tag,
    }, Math.min(NOTIFICATIONS.ttlSeconds, Math.ceil((expires - sendAt) / SECOND_MS)));
    const finished = this.clock();
    const retryAt = finished.getTime() + NOTIFICATIONS.tickMs * 2 ** (job.attempts - 1);
    const retryable = status === 0 || status === 408 || status === 429 || status >= 500;
    if (retryable && job.attempts < NOTIFICATIONS.maxFailures && retryAt < expires) await this.finish(job, finished, null, new Date(retryAt).toISOString());
    else await this.finish(job, finished, status === 201 ? 'sent' : status === 404 || status === 410 ? 'cancelled' : 'failed');
    await this.recordSubscriptionResult(sub, status);
  }

  runDue(): Promise<void> {
    if (!this.keys || this.stopped) return Promise.resolve();
    return this.running ??= this.flush().catch(() => this.log.warn('Notification check failed')).finally(() => { this.running = null; });
  }

  private async flush(): Promise<void> {
    if (await backupMaintenance(this.db.kysely)) return;
    const now = this.clock();
    const devices = new Map<number, string[]>();
    const rows = await this.db.kysely.selectFrom('push_subscriptions').select(['user_id', 'device_id']).where('device_id', 'is not', null)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', now.toISOString())])).execute();
    for (const row of rows) {
      if (!row.device_id) continue;
      const list = devices.get(row.user_id);
      if (list) list.push(row.device_id);
      else devices.set(row.user_id, [row.device_id]);
    }
    const known = new Map<number, ReminderState>();
    for (const [userId, list] of devices) {
      if (this.stopped) return;
      try {
        const state = await this.reminders(userId, now);
        if (!state) continue;
        known.set(userId, state);
        await this.enqueue(userId, list, state, now);
      } catch { this.log.warn('Could not schedule notifications for an account'); }
    }
    for (let count = 0; count < MAX_JOBS_PER_TICK && !this.stopped; count++) {
      const job = await this.claim(this.clock());
      if (!job) break;
      await this.deliver(job, known);
    }
    if (now.getTime() - this.lastPrune < DAY_MS) return;
    const cutoff = new Date(now.getTime() - SENT_KEEP_DAYS * DAY_MS).toISOString();
    await this.db.kysely.deleteFrom('notifications_sent').where('sent_at', '<', cutoff).execute();
    await this.db.kysely.deleteFrom('push_jobs').where('scheduled_at', '<', cutoff).execute();
    await this.db.kysely.deleteFrom('push_subscriptions').where('expires_at', '<', cutoff).execute();
    this.lastPrune = now.getTime();
  }
}
