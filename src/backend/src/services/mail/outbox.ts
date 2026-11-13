import { MAIL_OUTBOX } from '@plan/config';
import type { MailDeliveryView, MailFailureKind, MailOutboxEntry, MailOutboxStatus } from '@plan/core';
import { sql, type Selectable } from 'kysely';
import type { Log } from '../../bootstrap.ts';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';
import { parseJson, type Q } from '../../db/util.ts';
import { notFound } from '../errors.ts';
import type { Mailer, MailMessage } from '../mailer.ts';
import type { MailSettings } from './settings.ts';

/**
 * The durable outbox of e-mails (REQ_MAIL_ACCOUNTS, REQ_MAIL_MESSAGES, REQ_MAIL_VERIFY):
 *
 *  · Every logical e-mail is one row with a unique key (the transition or operation it belongs to:
 *    «approved:<user uid>», «message:<op id>»…), written in the same transaction as what it tells
 *    about. Repeating the transition or the operation never adds a second e-mail.
 *  · Workers on every API instance claim due rows with «for update skip locked» and a lease, one row
 *    at a time: its lease starts with its own attempt (a batch claimed at once would let the leases of
 *    its last rows run out before they were even tried, and another instance would then call them
 *    «ambiguous» and never send them). A
 *    transient failure is retried with exponential backoff and jitter (MAIL_OUTBOX.attemptsMax tries);
 *    a definitive one stops; an ambiguous one (the result is unknown, or a lease ran out while
 *    sending) is never retried automatically, so nothing is sent twice. The administration can send
 *    a failed, ambiguous or blocked e-mail again.
 *  · E-mails to users and applicants (gate «users») need the mail settings enabled and verified at
 *    the time they are sent; otherwise they end «blocked» (the account state never changes because of
 *    an e-mail). The test of the settings is allowed meanwhile (gate «test», bound to its revision).
 *  · An address receives MAIL_OUTBOX.perAddressPerDay e-mails in 24 hours at most, counted
 *    in PostgreSQL under an advisory lock of the address (every instance agrees). The kinds of
 *    MAIL_OUTBOX.ownLimitKinds (the error e-mails) have a daily limit of their own instead.
 *  · Messages that carry a secret (a verification code, a recovery link) keep it in memory only: the
 *    row stores the message with a placeholder and is held by the instance that has the secret (it is
 *    written «sending» with a lease, so other instances never claim it; its retries happen in this
 *    process). If the instance stops before sending, the e-mail fails («ask again») instead of the
 *    secret being stored.
 */

export type MailGate = 'users' | 'test' | 'admin';

/** What a row stores: the message (with «{{secret}}» where a secret goes) and its gate */
interface Payload {
  subject: string;
  text: string;
  html: string;
  gate: MailGate;
  /** The message carries a secret kept in memory */
  secret?: boolean;
}

export interface EnqueueInput {
  /** Unique per logical e-mail (transition, operation…) */
  dedupeKey: string;
  kind: string;
  to: string;
  locale: string | null;
  message: Omit<MailMessage, 'to'>;
  gate: MailGate;
  /** Replaces «{{secret}}» in the message when it is sent (never stored) */
  secret?: string;
  /** The revision of the settings a test belongs to */
  settingsRevision?: number | null;
}

export interface Enqueued {
  id: number;
  status: MailOutboxStatus;
  created: boolean;
}

type Row = Selectable<Database['mail_outbox']>;

export const SECRET_PLACEHOLDER = '{{secret}}';
const FINAL: readonly MailOutboxStatus[] = ['sent', 'failed', 'ambiguous', 'blocked', 'limited'];
const LOCK_NAMESPACE = 'mail-address';

export function deliveryOf(r: Pick<Row, 'status' | 'error_kind' | 'last_error'>): MailDeliveryView {
  return { status: r.status as MailOutboxStatus, errorKind: (r.error_kind as MailFailureKind | null) ?? null, error: r.last_error };
}

export function entryOf(r: Row): MailOutboxEntry {
  return {
    id: Number(r.id),
    kind: r.kind,
    to: r.to_address,
    status: r.status as MailOutboxStatus,
    attempts: Number(r.attempts),
    errorKind: (r.error_kind as MailFailureKind | null) ?? null,
    error: r.last_error,
    createdAt: r.created_at,
    sentAt: r.sent_at,
    nextAttemptAt: r.status === 'pending' ? r.next_attempt_at : null,
  };
}

/** Wait before the n-th retry (1-based): a random time up to retryBaseMs × 2^(n-1), at most retryMaxMs */
export function outboxRetryDelayMs(retry: number, random: () => number = Math.random): number {
  const ceiling = Math.min(MAIL_OUTBOX.retryMaxMs, MAIL_OUTBOX.retryBaseMs * 2 ** Math.max(0, retry - 1));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

/** Waits for `p` at most `ms` (never rejects: what is waited for goes on by itself) */
async function settleWithin(p: Promise<unknown>, ms: number): Promise<void> {
  if (ms <= 0) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      p.catch(() => undefined),
      new Promise<void>((ok) => {
        timer = setTimeout(ok, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class MailOutbox {
  /** Secrets of the e-mails this instance holds (id → secret), never stored */
  private readonly secrets = new Map<number, string>();
  private readonly heldRunning = new Map<number, Promise<void>>();
  private running: Promise<number> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Db,
    private readonly settings: MailSettings,
    private readonly mailer: Mailer,
    private readonly log: Log,
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((ok) => setTimeout(ok, ms)),
  ) {}

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString();
  }

  /**
   * Adds an e-mail (inside the caller's transaction when given one: it commits with the transition it
   * tells about). An e-mail to users while sending is off or unverified is recorded as «blocked».
   */
  async enqueue(q: Q, input: EnqueueInput): Promise<Enqueued> {
    const to = input.to.trim();
    const gate = input.gate === 'users' ? await this.settings.readiness(q) : null;
    const blocked = gate && !gate.ready ? gate.status : null;
    const payload: Payload = { subject: input.message.subject, text: input.message.text, html: input.message.html, gate: input.gate, ...(input.secret ? { secret: true } : {}) };
    const now = this.iso();
    const row = await q
      .insertInto('mail_outbox')
      .values({
        dedupe_key: input.dedupeKey.slice(0, 255),
        kind: input.kind,
        to_address: to,
        to_key: to.toLowerCase(),
        locale: input.locale,
        payload: JSON.stringify(payload),
        // Held by this instance when it carries a secret (no other instance claims it)
        status: blocked ? 'blocked' : input.secret ? 'sending' : 'pending',
        attempts: 0,
        error_kind: null,
        last_error: blocked ? `mail ${blocked}` : null,
        provider_id: null,
        settings_revision: input.settingsRevision ?? gate?.revision ?? null,
        next_attempt_at: now,
        lease_until: input.secret && !blocked ? this.iso(MAIL_OUTBOX.leaseMs) : null,
        created_at: now,
        updated_at: now,
        sent_at: null,
      })
      .onConflict((oc) => oc.column('dedupe_key').doNothing())
      .returning(['id', 'status'])
      .executeTakeFirst();
    if (row) {
      if (input.secret && !blocked) this.secrets.set(Number(row.id), input.secret);
      return { id: Number(row.id), status: row.status as MailOutboxStatus, created: true };
    }
    const existing = await q.selectFrom('mail_outbox').select(['id', 'status']).where('dedupe_key', '=', input.dedupeKey.slice(0, 255)).executeTakeFirstOrThrow();
    return { id: Number(existing.id), status: existing.status as MailOutboxStatus, created: false };
  }

  /** Something was enqueued (and committed): look for due e-mails soon */
  kick(): void {
    for (const id of this.secrets.keys()) if (!this.heldRunning.has(id)) this.startHeld(id);
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.drain()
      .catch((e: unknown) => {
        this.log.warn(`Mail outbox: ${e instanceof Error ? e.message : String(e)}`);
        return 0;
      })
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Every drain and held delivery started has finished (tests; shutting down) */
  async settle(): Promise<void> {
    while (this.running || this.heldRunning.size) {
      if (this.running) await this.running;
      await Promise.allSettled(this.heldRunning.values());
    }
  }

  private startHeld(id: number): void {
    const p = this.runHeld(id)
      .catch((e: unknown) => this.log.warn(`Mail outbox: e-mail #${id} not handled (${e instanceof Error ? e.message : String(e)})`))
      .finally(() => this.heldRunning.delete(id));
    this.heldRunning.set(id, p);
  }

  /** An e-mail with a secret, sent by this instance (its retries wait here) */
  private async runHeld(id: number): Promise<void> {
    for (;;) {
      if (!this.secrets.has(id)) return;
      const claimed = await sql<Row>`
        update mail_outbox set attempts = attempts + 1, lease_until = ${this.iso(MAIL_OUTBOX.leaseMs)}, updated_at = ${this.iso()}
        where id = ${id} and status = 'sending' returning *`.execute(this.db.kysely);
      const r = claimed.rows[0];
      // Not committed yet (the next kick tries again), or ended meanwhile
      if (!r) {
        const there = await this.db.kysely.selectFrom('mail_outbox').select('status').where('id', '=', id).executeTakeFirst();
        if (there && there.status !== 'sending') this.secrets.delete(id);
        return;
      }
      const retryInMs = await this.deliver(r);
      if (retryInMs === null) return;
      await this.db.kysely
        .updateTable('mail_outbox')
        .set({ lease_until: this.iso(retryInMs + MAIL_OUTBOX.leaseMs) })
        .where('id', '=', id)
        .execute();
      await this.sleep(retryInMs);
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.kick(), MAIL_OUTBOX.pollMs);
    this.timer.unref();
    this.kick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Sends what is due now, at most `limit` rows in this run; returns how many rows were handled */
  async drain(limit: number = MAIL_OUTBOX.batch): Promise<number> {
    // A lease that ran out while sending: nobody knows whether it left (never sent again by itself);
    // one that carried a secret is lost with its instance (the person asks again)
    const held = new Set(this.secrets.keys());
    const expired = await this.db.kysely.selectFrom('mail_outbox').select(['id', 'payload']).where('status', '=', 'sending').where('lease_until', '<', this.iso()).execute();
    for (const e of expired) {
      if (held.has(Number(e.id))) continue;
      const secret = parseJson<Payload | null>(e.payload, null)?.secret === true;
      await this.db.kysely
        .updateTable('mail_outbox')
        .set(
          secret
            ? { status: 'failed', error_kind: 'definitive', last_error: 'The secret of this e-mail is no longer available: ask for a new one', lease_until: null, updated_at: this.iso() }
            : { status: 'ambiguous', error_kind: 'ambiguous', last_error: 'The sender stopped while this e-mail was being sent: its result is unknown', lease_until: null, updated_at: this.iso() },
        )
        .where('id', '=', Number(e.id))
        .where('status', '=', 'sending')
        .execute();
    }
    let handled = 0;
    // One row per claim, oldest first: its lease covers its own attempt only
    while (handled < limit) {
      const claimed = await sql<Row>`
        update mail_outbox set status = 'sending', attempts = attempts + 1, lease_until = ${this.iso(MAIL_OUTBOX.leaseMs)}, updated_at = ${this.iso()}
        where id in (select id from mail_outbox where status = 'pending' and next_attempt_at <= ${this.iso()} order by id limit 1 for update skip locked)
        returning *`.execute(this.db.kysely);
      const r = claimed.rows[0];
      if (!r) return handled;
      try {
        const retryInMs = await this.deliver(r);
        // A transient failure: due again later (any instance)
        if (retryInMs !== null)
          await this.db.kysely
            .updateTable('mail_outbox')
            .set({ status: 'pending', next_attempt_at: this.iso(retryInMs), lease_until: null })
            .where('id', '=', Number(r.id))
            .execute();
      } catch (e) {
        this.log.warn(`Mail outbox: e-mail #${r.id} not handled (${e instanceof Error ? e.message : String(e)})`);
        await this.finish(Number(r.id), { status: 'failed', error_kind: 'transient', last_error: 'The e-mail could not be prepared' }).catch(() => undefined);
      }
      handled++;
    }
    // More may be due: the next run goes on at once
    this.again = true;
    return handled;
  }

  private async finish(id: number, set: Partial<Pick<Row, 'status' | 'error_kind' | 'last_error' | 'provider_id' | 'sent_at' | 'next_attempt_at'>>): Promise<void> {
    await this.db.kysely
      .updateTable('mail_outbox')
      .set({ ...set, lease_until: null, updated_at: this.iso() })
      .where('id', '=', id)
      .execute();
    if (set.status && FINAL.includes(set.status as MailOutboxStatus)) this.secrets.delete(id);
  }

  /**
   * One claimed row: the gate, the daily limit of its address, then one attempt. Returns the wait
   * before the next try after a transient failure (the caller schedules it), or null when it ended.
   */
  private async deliver(r: Row): Promise<number | null> {
    const id = Number(r.id);
    const end = async (set: Parameters<MailOutbox['finish']>[1]): Promise<null> => {
      await this.finish(id, set);
      return null;
    };
    const p = parseJson<Payload | null>(r.payload, null);
    if (!p) return end({ status: 'failed', error_kind: 'definitive', last_error: 'The stored message cannot be read' });
    const cur = await this.settings.row();
    const status = this.settings.statusOf(cur);
    if (p.gate === 'users' && status !== 'ready') return end({ status: 'blocked', error_kind: null, last_error: `mail ${status}` });
    if (p.gate === 'test' && Number(r.settings_revision) !== Number(cur.revision)) return end({ status: 'blocked', error_kind: null, last_error: 'The settings changed after this test was asked for' });
    if (status === 'locked') return end({ status: 'blocked', error_kind: null, last_error: 'mail locked' });
    let secret: string | undefined;
    if (p.secret) {
      secret = this.secrets.get(id);
      if (secret === undefined) return end({ status: 'failed', error_kind: 'definitive', last_error: 'The secret of this e-mail is no longer available: ask for a new one' });
    }
    if (!MAIL_OUTBOX.ownLimitKinds.includes(r.kind) && !(await this.takeDailySlot(id, r.to_key))) return end({ status: 'limited', error_kind: 'definitive', last_error: `daily limit of this address (${MAIL_OUTBOX.perAddressPerDay})` });
    const smtp = this.settings.smtpOf(cur);
    const put = (v: string) => (secret === undefined ? v : v.split(SECRET_PLACEHOLDER).join(secret));
    const outcome = await this.mailer.send(smtp, { to: r.to_address, subject: put(p.subject), text: put(p.text), html: put(p.html) }, r.kind);
    if (outcome.ok) {
      this.log.info(`E-mail «${r.kind}» #${id} sent (${outcome.id ?? 'no id'})`);
      return end({ status: 'sent', error_kind: null, last_error: null, provider_id: outcome.id?.slice(0, 255) ?? null, sent_at: this.iso() });
    }
    this.log.warn(`E-mail «${r.kind}» #${id} not sent (${outcome.kind}, attempt ${r.attempts}): ${outcome.error}`);
    if (outcome.kind === 'transient' && Number(r.attempts) < MAIL_OUTBOX.attemptsMax) {
      await this.db.kysely.updateTable('mail_outbox').set({ error_kind: 'transient', last_error: outcome.error, updated_at: this.iso() }).where('id', '=', id).execute();
      return outboxRetryDelayMs(Number(r.attempts), this.random);
    }
    return end({ status: outcome.kind === 'ambiguous' ? 'ambiguous' : 'failed', error_kind: outcome.kind, last_error: outcome.error });
  }

  /** Under an advisory lock of the address: fewer than perAddressPerDay e-mails in the last 24 hours */
  private async takeDailySlot(id: number, toKey: string): Promise<boolean> {
    return this.db.kysely.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext(${LOCK_NAMESPACE}), hashtext(${toKey}))`.execute(trx);
      const since = this.iso(-24 * 3_600_000);
      const r = await trx
        .selectFrom('mail_outbox')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('to_key', '=', toKey)
        .where('id', '!=', id)
        .where('kind', 'not in', [...MAIL_OUTBOX.ownLimitKinds])
        .where((eb) => eb.or([eb.and([eb('status', '=', 'sent'), eb('sent_at', '>', since)]), eb.and([eb('status', 'in', ['sending', 'ambiguous']), eb('updated_at', '>', since)])]))
        .executeTakeFirst();
      return Number(r?.n ?? 0) < MAIL_OUTBOX.perAddressPerDay;
    });
  }

  /**
   * Runs the outbox now and waits (at most waitMs) for this e-mail to end. «pending» comes back when a
   * transient failure scheduled a retry, or when it did not end in time.
   */
  async deliverNow(id: number, waitMs: number = MAIL_OUTBOX.waitForResultMs): Promise<MailDeliveryView> {
    const edge = Date.now() + waitMs;
    for (;;) {
      this.kick();
      // Never longer than the wait (MAIL_WAIT): a slow mail server, or an e-mail held for a retry
      // (its backoff may last minutes), goes on by itself and the answer says «pending»
      await settleWithin(this.settle(), edge - Date.now());
      const r = await this.db.kysely.selectFrom('mail_outbox').select(['status', 'error_kind', 'last_error', 'next_attempt_at']).where('id', '=', id).executeTakeFirst();
      if (!r) throw notFound();
      // Ended, or waiting for a retry after a transient failure (it goes on by itself)
      if (FINAL.includes(r.status as MailOutboxStatus) || r.error_kind === 'transient' || Date.now() >= edge) return deliveryOf(r);
      await new Promise((ok) => setTimeout(ok, 50));
    }
  }

  async get(id: number): Promise<MailOutboxEntry | null> {
    const r = await this.db.kysely.selectFrom('mail_outbox').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? entryOf(r) : null;
  }

  async list(limit: number = MAIL_OUTBOX.listMax): Promise<MailOutboxEntry[]> {
    const rows = await this.db.kysely.selectFrom('mail_outbox').selectAll().orderBy('id', 'desc').limit(limit).execute();
    return rows.map(entryOf);
  }

  /**
   * «Send again» from the administration: a failed, ambiguous, blocked or limited e-mail is tried once
   * more (a new attempt of the same logical e-mail). One that carried a secret cannot: ask for a new one.
   */
  async retry(id: number): Promise<MailOutboxEntry> {
    const r = await this.db.kysely.selectFrom('mail_outbox').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) throw notFound();
    const p = parseJson<Payload | null>(r.payload, null);
    if (['failed', 'ambiguous', 'blocked', 'limited'].includes(r.status) && !p?.secret) {
      await this.db.kysely
        .updateTable('mail_outbox')
        .set({ status: 'pending', attempts: 0, error_kind: null, last_error: null, next_attempt_at: this.iso(), lease_until: null, updated_at: this.iso() })
        .where('id', '=', id)
        .where('status', '=', r.status)
        .execute();
      this.kick();
    }
    return (await this.get(id)) ?? entryOf(r);
  }

  /** Finished rows older than keepMs are removed */
  async prune(): Promise<number> {
    const r = await this.db.kysely
      .deleteFrom('mail_outbox')
      .where('status', 'in', [...FINAL])
      .where('updated_at', '<', this.iso(-MAIL_OUTBOX.keepMs))
      .executeTakeFirst();
    return Number(r.numDeletedRows ?? 0n);
  }
}
