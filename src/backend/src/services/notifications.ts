import { DAY_MS, FALLBACK_LOCALE, LOCALES, NOTIFICATIONS, NOTIFY_TITLE_MAX, type LocaleCode } from '@plan/config';
import { dueNotifications, evaluatePlan, type DueNotification, type LineState, type NodeRecord, type PushKeyResponse, type UserPrefs } from '@plan/core';
import { localeSync } from '@plan/i18n/all';
import webpush from 'web-push';
import type { Log } from '../bootstrap.ts';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import { getSetting, nowIso, parseJson, sha256 } from '../db/util.ts';
import { badRequest } from './errors.ts';
import type { Plans } from './plans.ts';

/**
 * Push notifications (Web Push with VAPID keys) before the important dates of every user's
 * pending steps, worded in each user's language. They work in Chrome, Edge and Firefox (desktop
 * and Android) and on iPhone/iPad with the app on the home screen (iOS 16.4+).
 *
 * Every API instance looks for due reminders; the one that first records a reminder in
 * notifications_sent (a unique key) is the only one that sends it.
 */

export const SETTING_VAPID_PUBLIC = 'vapid_public';
export const SETTING_VAPID_PRIVATE = 'vapid_private';
/** Sent reminders are remembered this long */
const SENT_KEEP_DAYS = 90;
const ENDPOINT_MAX = 2048;
/** AP2_TIMEOUT_AUMENTAR: v7 10 s × 1.3 = 13 s */
const PUSH_TIMEOUT_MS = NOTIFICATIONS.pushTimeoutMs;
const HTTP_GONE = [404, 410];
const KEY_PATTERN = /^[A-Za-z0-9_\-+/=]{8,200}$/;

function parseSubscription(input: unknown): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const bad = () => badRequest('push-endpoint', 'Invalid subscription');
  if (typeof input !== 'object' || input === null) throw bad();
  const o = input as Record<string, unknown>;
  const endpoint = o['endpoint'];
  const keys = o['keys'];
  if (typeof endpoint !== 'string' || endpoint.length > ENDPOINT_MAX) throw bad();
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw bad();
  }
  const extra = (process.env['PUSH_ALLOWED_HOSTS'] ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || !(NOTIFICATIONS.pushHosts.some((re) => re.test(host)) || extra.includes(host))) throw bad();
  if (typeof keys !== 'object' || keys === null) throw bad();
  const k = keys as Record<string, unknown>;
  if (typeof k['p256dh'] !== 'string' || typeof k['auth'] !== 'string' || !KEY_PATTERN.test(k['p256dh']) || !KEY_PATTERN.test(k['auth'])) throw bad();
  return { endpoint, keys: { p256dh: k['p256dh'], auth: k['auth'] } };
}

const localeOf = (v: string | null): LocaleCode => (LOCALES.some((l) => l.code === v) ? (v as LocaleCode) : FALLBACK_LOCALE);

interface PushRow {
  id: number;
  userId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  failures: number;
}

export class Notifications {
  private keys: { publicKey: string; privateKey: string } | null = null;
  private subject = 'mailto:admin@example.com';
  private timer: NodeJS.Timeout | null = null;
  private lastRun = new Date();
  private running = false;
  private lastPrune = 0;

  constructor(
    private readonly db: Db,
    private readonly cfg: ServerConfig,
    private readonly plans: Plans,
    private readonly log: Log,
  ) {}

  /** VAPID keys from .env or from the database (written by «migrate») */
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
    this.lastRun = new Date(Date.now() - NOTIFICATIONS.tickMs);
    this.timer = setInterval(() => void this.tick(), NOTIFICATIONS.tickMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  publicKey(): PushKeyResponse | null {
    return this.keys ? { publicKey: this.keys.publicKey } : null;
  }

  /**
   * AP2_PUSH_SUSCRIPCION: one subscription per account + device, idempotent. The same endpoint again
   * updates its keys; a device that subscribes with a new endpoint (rotated by the browser) replaces its
   * old one. Without a device (older clients) the endpoint alone identifies it.
   */
  async subscribe(userId: number, input: unknown, deviceUuid: string | null = null): Promise<void> {
    const sub = parseSubscription(input);
    const now = nowIso();
    const hash = sha256(sub.endpoint);
    const row = { user_id: userId, endpoint_hash: hash, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, failures: 0, created_at: now, updated_at: now, device_uuid: deviceUuid };
    const set = { user_id: userId, p256dh: row.p256dh, auth: row.auth, failures: 0, updated_at: now, device_uuid: deviceUuid };
    await this.db.kysely.transaction().execute(async (trx) => {
      if (deviceUuid) await trx.deleteFrom('push_subscriptions').where('user_id', '=', userId).where('device_uuid', '=', deviceUuid).where('endpoint_hash', '!=', hash).execute();
      await trx.insertInto('push_subscriptions').values(row).onConflict((oc) => oc.column('endpoint_hash').doUpdateSet(set)).execute();
    });
  }

  /** Subscriptions of the account (the endpoint is never returned: only its device and age) */
  async subscriptions(userId: number): Promise<Array<{ device: string | null; createdAt: string; updatedAt: string }>> {
    const rows = await this.db.kysely.selectFrom('push_subscriptions').select(['device_uuid', 'created_at', 'updated_at']).where('user_id', '=', userId).execute();
    return rows.map((r) => ({ device: r.device_uuid ?? null, createdAt: r.created_at, updatedAt: r.updated_at }));
  }

  /** The VAPID keys without starting the v7 reminder timer (the v8 reminder jobs send through deliver) */
  private async loadKeys(): Promise<boolean> {
    if (this.keys) return true;
    let { publicKey, privateKey } = this.cfg.vapid;
    if (!publicKey || !privateKey) {
      publicKey = await getSetting(this.db.kysely, SETTING_VAPID_PUBLIC);
      privateKey = await getSetting(this.db.kysely, SETTING_VAPID_PRIVATE);
    }
    if (!publicKey || !privateKey) return false;
    this.keys = { publicKey, privateKey };
    this.subject = this.cfg.vapid.subject ?? (this.cfg.publicUrl?.startsWith('https://') ? this.cfg.publicUrl : this.subject);
    return true;
  }

  /** How a message reaches a push service (web-push; tests replace it) */
  transport: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, body: string, opts: Record<string, unknown>) => Promise<unknown> = (sub, body, opts) => webpush.sendNotification(sub, body, opts as webpush.RequestOptions);

  /**
   * AP2_PUSH_ENVIAR: one message to every subscribed device of an account, with a stable topic (a retry
   * replaces an undelivered copy instead of adding one). 404/410 retire the subscription at once.
   */
  async deliver(userId: number, payload: { title: string; body: string; tag: string; url: string }, topic: string): Promise<{ delivered: number; gone: number; transient: number; devices: number }> {
    const out = { delivered: 0, gone: 0, transient: 0, devices: 0 };
    if (!(await this.loadKeys()) || !this.keys) return out;
    const keys = this.keys;
    for (const s of await this.list(userId)) {
      out.devices++;
      try {
        await this.transport({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), {
          vapidDetails: { subject: this.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
          TTL: NOTIFICATIONS.ttlSeconds,
          urgency: 'normal',
          topic,
          timeout: PUSH_TIMEOUT_MS,
          ...(process.env['HTTPS_PROXY'] ? { proxy: process.env['HTTPS_PROXY'] } : {}),
        });
        out.delivered++;
        if (s.failures) await this.db.kysely.updateTable('push_subscriptions').set({ failures: 0 }).where('id', '=', s.id).execute();
      } catch (e) {
        const status = typeof e === 'object' && e !== null && 'statusCode' in e ? Number((e as { statusCode: unknown }).statusCode) : 0;
        if (HTTP_GONE.includes(status)) {
          out.gone++;
          await this.db.kysely.deleteFrom('push_subscriptions').where('id', '=', s.id).execute();
        } else {
          out.transient++;
          await this.db.kysely.updateTable('push_subscriptions').set({ failures: s.failures + 1 }).where('id', '=', s.id).execute();
        }
      }
    }
    return out;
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
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), {
        vapidDetails: { subject: this.subject, publicKey: this.keys.publicKey, privateKey: this.keys.privateKey },
        TTL: NOTIFICATIONS.ttlSeconds,
        urgency: 'normal',
        timeout: PUSH_TIMEOUT_MS,
        ...(process.env['HTTPS_PROXY'] ? { proxy: process.env['HTTPS_PROXY'] } : {}),
      });
      if (s.failures) await this.db.kysely.updateTable('push_subscriptions').set({ failures: 0 }).where('id', '=', s.id).execute();
      return true;
    } catch (e) {
      const status = typeof e === 'object' && e !== null && 'statusCode' in e ? Number((e as { statusCode: unknown }).statusCode) : 0;
      if (HTTP_GONE.includes(status) || s.failures + 1 >= NOTIFICATIONS.maxFailures) await this.db.kysely.deleteFrom('push_subscriptions').where('id', '=', s.id).execute();
      else {
        await this.db.kysely.updateTable('push_subscriptions').set({ failures: s.failures + 1 }).where('id', '=', s.id).execute();
        this.log.warn(`A notification could not be sent (${status || (e instanceof Error ? e.message : 'error')})`);
      }
      return false;
    }
  }

  /** Words a reminder in the user's language */
  private word(n: DueNotification, loc: ReturnType<typeof localeSync>): { title: string; body: string } {
    const { m, fmt } = loc;
    const lead = m.notify.lead({ offsetH: n.offsetH, dateOnly: n.dateOnly });
    const when = n.dateOnly ? fmt.day(n.target) : `${fmt.day(n.target)}, ${fmt.time(n.target)}`;
    return {
      title: m.notify.title({ lead, step: n.step.slice(0, NOTIFY_TITLE_MAX) }),
      body: m.notify.body({ field: m.notify.field[n.field], when, line: n.line }),
    };
  }

  /** Records a reminder; true only for the instance that recorded it first */
  private async claim(userId: number, key: string): Promise<boolean> {
    const row = { user_id: userId, nkey: key, sent_at: nowIso() };
    const r = await this.db.kysely.insertInto('notifications_sent').values(row).onConflict((oc) => oc.columns(['user_id', 'nkey']).doNothing()).executeTakeFirst();
    return Number(r.numInsertedOrUpdatedRows ?? 0n) > 0;
  }

  /** Every minute: which reminders are due, for every user with a subscribed device */
  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const from = this.lastRun;
    const to = new Date();
    try {
      const byUser = new Map<number, PushRow[]>();
      for (const s of await this.list()) byUser.set(s.userId, [...(byUser.get(s.userId) ?? []), s]);
      for (const [userId, list] of byUser) {
        const user = await this.db.kysely.selectFrom('users').select(['locale', 'status', 'prefs']).where('id', '=', userId).executeTakeFirst();
        if (!user || user.status !== 'active') continue;
        const c = await this.plans.compiled(this.db.kysely, userId);
        if (!c.plan) continue;
        const states = await this.plans.states(this.db.kysely, userId);
        const lineRows = await this.plans.lineStates(this.db.kysely, userId);
        const byKey: Record<string, NodeRecord> = {};
        for (const [uid, rec] of Object.entries(states)) {
          const k = c.plan.uidToId[uid];
          if (k) byKey[k] = rec;
        }
        const lines: Record<string, LineState> = {};
        for (const l of c.plan.lanes) {
          const st = lineRows[l.uid];
          if (st) lines[l.id] = st;
        }
        const ev = evaluatePlan(c.plan, byKey, to, lines);
        const due = dueNotifications(c.plan, ev, from, to).filter((n) => to.getTime() - n.at.getTime() < NOTIFICATIONS.staleMs);
        if (!due.length) continue;
        // The 12 / 24 hours the person chose («auto» depends on the device: the language's own here)
        const hc = parseJson<UserPrefs>(user.prefs, {}).hourCycle;
        const loc = localeSync(localeOf(user.locale), hc === 'h12' || hc === 'h23' ? hc : null);
        for (const n of due) {
          if (!(await this.claim(userId, sha256(`${c.plan.uid}|${n.key}`)))) continue;
          const { title, body } = this.word(n, loc);
          for (const s of list) await this.send(s, { title, body, tag: `${n.nodeUid}-${n.field}`, url: `/?step=${n.nodeUid}` });
        }
      }
      if (Date.now() - this.lastPrune > DAY_MS) {
        this.lastPrune = Date.now();
        await this.db.kysely.deleteFrom('notifications_sent').where('sent_at', '<', new Date(Date.now() - SENT_KEEP_DAYS * DAY_MS).toISOString()).execute();
      }
    } catch (e) {
      this.log.warn(`Notification check: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.lastRun = to;
      this.running = false;
    }
  }
}
