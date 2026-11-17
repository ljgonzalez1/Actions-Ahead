import { ERROR_REPORTS } from '@plan/config';
import type { ErrorMailLimitView } from '@plan/core';
import { sql } from 'kysely';
import { hostname } from 'node:os';
import type { Log } from '../bootstrap.ts';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import { getSetting, setSetting, sha256, type Q } from '../db/util.ts';
import type { AccountMail } from './accountMail.ts';
import { AppError } from './errors.ts';

/**
 * Error reports (ERROR_REPORTS in shared/config): every error is written to the log with what is
 * known about it; the important and critical ones are also e-mailed to the administrator while
 * e-mail works, at most `dailyMax` a day for the whole installation (every replica counts the same
 * rows of the outbox, under one advisory lock, so the limit holds even when two fail at once), and
 * the same error at most once every ERROR_REPORTS.repeatMs per instance. The last e-mail allowed in a
 * day says that it is the last one. Nothing secret goes into a report: no cookies, no Authorization
 * header, no request body, no query string.
 */

export type ErrorSeverity = 'critical' | 'important' | 'minor';

export interface ErrorRequestContext {
  method: string;
  /** The path without its query string (tokens and filters stay out of the report) */
  path: string;
  route?: string | null;
  status?: number;
  id?: string;
  ip?: string;
  user?: { id: number | null; username?: string | null; role?: string | null } | null;
}

export interface ErrorContext {
  source: 'request' | 'process' | 'client' | 'worker' | 'startup';
  /** The reference shown to the person (the request id, or a new one) */
  ref?: string;
  request?: ErrorRequestContext;
  /** Anything else worth reading (a browser report: page, build, user agent…) */
  extra?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface ErrorReportResult {
  ref: string;
  logged: true;
  mailed: boolean;
  /** Why it was not e-mailed (or «queued») */
  reason: 'queued' | 'minor' | 'repeated' | 'disabled' | 'limit' | 'not-ready' | 'no-address' | 'duplicate' | 'error';
}

/** The limit in force and today's count (the answer of GET /api/admin/error-reports) */
export type ErrorMailLimit = ErrorMailLimitView;

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);

/** The parts of an error that can be shown, whatever was thrown */
export function describeError(e: unknown): { name: string; message: string; stack: string; code: string | null } {
  if (e instanceof Error) {
    const code = typeof (e as { code?: unknown }).code === 'string' ? String((e as { code?: unknown }).code) : null;
    return { name: e.name || 'Error', message: clip(e.message || '(no message)', ERROR_REPORTS.messageMax), stack: clip(e.stack ?? '', ERROR_REPORTS.stackMax), code };
  }
  let text: string;
  try {
    text = typeof e === 'string' ? e : JSON.stringify(e);
  } catch {
    text = String(e);
  }
  return { name: typeof e, message: clip(text ?? String(e), ERROR_REPORTS.messageMax), stack: '', code: null };
}

/** The same error: its name, its message without numbers and its first frame of our code */
export function fingerprintOf(e: unknown): string {
  const d = describeError(e);
  const frame = d.stack.split('\n').find((l) => /^\s+at /.test(l)) ?? '';
  return sha256(`${d.name}\n${d.message.replace(/\d+/g, '#')}\n${frame.replace(/:\d+:\d+\)?$/, '')}`).slice(0, 24);
}

/** A new reference for an error without a request («E» and 10 letters or digits) */
export function newErrorRef(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = 'E';
  for (let i = 0; i < 10; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return s;
}

/** Severity of an error caught by the HTTP layer: unexpected failures are important, the rest minor */
export function requestSeverity(e: unknown, status: number): ErrorSeverity {
  if (e instanceof AppError) return 'minor';
  return status >= 500 ? 'important' : 'minor';
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The advisory lock every instance takes to count and queue an error e-mail */
const LOCK_NAMESPACE = 'error-mail';

export interface ErrorReportsOptions {
  now?: () => number;
  /** Runs the mail outbox (after the transaction that queued an e-mail commits) */
  kick?: () => void;
}

export class ErrorReports {
  /** fingerprint → the last time it was e-mailed (and how many times it happened since) */
  private readonly recent = new Map<string, { at: number; repeats: number }>();
  private readonly now: () => number;
  private readonly kick: () => void;

  constructor(
    private readonly cfg: ServerConfig,
    private readonly db: Db,
    private readonly mail: Pick<AccountMail, 'adminAlert'>,
    private readonly log: Log,
    opts: ErrorReportsOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.kick = opts.kick ?? (() => undefined);
  }

  /** The limit in force: the administration's value when it saved one, else .env's (or its default) */
  async limit(q: Q = this.db.kysely): Promise<ErrorMailLimit> {
    const day = utcDay(this.now());
    const saved = await getSetting(q, ERROR_REPORTS.settingKey);
    const n = saved === null ? Number.NaN : Number(saved);
    const admin = Number.isInteger(n) && n >= ERROR_REPORTS.dailyMaxMin && n <= ERROR_REPORTS.dailyMaxMax;
    return { dailyMax: admin ? n : this.cfg.errorMails.dailyMax, source: admin ? 'admin' : 'env', envDailyMax: this.cfg.errorMails.dailyMax, sentToday: await this.sentOn(q, day), day };
  }

  /** Saves the administration's limit (null: back to the value of .env) */
  async setLimit(dailyMax: number | null): Promise<ErrorMailLimit> {
    if (dailyMax !== null && (!Number.isInteger(dailyMax) || dailyMax < ERROR_REPORTS.dailyMaxMin || dailyMax > ERROR_REPORTS.dailyMaxMax)) {
      throw new AppError(422, 'invalid-body', `The number of error e-mails a day goes from ${ERROR_REPORTS.dailyMaxMin} to ${ERROR_REPORTS.dailyMaxMax}`, { params: { field: 'dailyMax' } });
    }
    if (dailyMax === null) await this.db.kysely.deleteFrom('app_settings').where('key', '=', ERROR_REPORTS.settingKey).execute();
    else await setSetting(this.db.kysely, ERROR_REPORTS.settingKey, String(dailyMax));
    return this.limit();
  }

  /** Error e-mails queued in a UTC day (whatever happened to them next: a queued one counts) */
  private async sentOn(q: Q, day: string): Promise<number> {
    const r = await q
      .selectFrom('mail_outbox')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('dedupe_key', 'like', `alert:error:${day}:%`)
      .executeTakeFirst();
    return Number(r?.n ?? 0);
  }

  /**
   * Writes the error to the log and, when it is important or critical, e-mails it to the
   * administrator within the daily limit. Never throws: a failure to report is logged too.
   */
  async report(e: unknown, severity: ErrorSeverity, ctx: ErrorContext): Promise<ErrorReportResult> {
    const ref = ctx.ref ?? newErrorRef();
    const d = describeError(e);
    // One entry with everything known (the log is the full record; the e-mail is only a copy)
    const context = JSON.stringify({ severity, source: ctx.source, code: d.code, request: ctx.request, extra: ctx.extra });
    const entry = `${severity === 'critical' ? 'CRITICAL ' : ''}${d.name}: ${d.message} (ref ${ref}) ${context}${d.stack ? `\n${d.stack}` : ''}`;
    if (severity === 'minor') this.log.warn(entry);
    else this.log.error(entry);
    if (severity === 'minor') return { ref, logged: true, mailed: false, reason: 'minor' };
    try {
      return await this.mailIt(e, severity, ctx, ref);
    } catch (err) {
      this.log.warn(`Error report ${ref} not e-mailed: ${err instanceof Error ? err.message : String(err)}`);
      return { ref, logged: true, mailed: false, reason: 'error' };
    }
  }

  private async mailIt(e: unknown, severity: ErrorSeverity, ctx: ErrorContext, ref: string): Promise<ErrorReportResult> {
    const now = this.now();
    const fp = fingerprintOf(e);
    const seen = this.recent.get(fp);
    if (seen && now - seen.at < ERROR_REPORTS.repeatMs) {
      seen.repeats++;
      return { ref, logged: true, mailed: false, reason: 'repeated' };
    }
    // Claimed at once: the same error failing again meanwhile counts as a repeat
    this.recent.set(fp, { at: now, repeats: 0 });
    const repeats = seen?.repeats ?? 0;
    const d = describeError(e);
    const subject = `${severity === 'critical' ? 'Critical error' : 'Error'}: ${clip(`${d.name}: ${d.message}`.replace(/\s+/g, ' '), 90)}`;
    let reason: ErrorReportResult['reason'] = 'error';
    try {
      reason = await this.db.kysely.transaction().execute(async (trx) => {
        await sql`select pg_advisory_xact_lock(hashtext(${LOCK_NAMESPACE}), 0)`.execute(trx);
        const lim = await this.limit(trx);
        if (lim.dailyMax === 0) return 'disabled' as const;
        if (lim.sentToday >= lim.dailyMax) return 'limit' as const;
        const nth = lim.sentToday + 1;
        const text = this.compose(e, severity, ctx, ref, { nth, of: lim.dailyMax, last: nth === lim.dailyMax, repeats, source: lim.source });
        return (await this.mail.adminAlert(trx, `error:${lim.day}:${fp}:${ref}`, { subject, text }, 'error')).reason;
      });
    } finally {
      if (reason !== 'queued') {
        if (seen) this.recent.set(fp, seen);
        else this.recent.delete(fp);
      }
    }
    if (reason === 'queued') this.kick();
    return { ref, logged: true, mailed: reason === 'queued', reason };
  }

  /** The text of the e-mail: everything known about the error, in plain paragraphs */
  compose(e: unknown, severity: ErrorSeverity, ctx: ErrorContext, ref: string, count: { nth: number; of: number; last: boolean; repeats: number; source: 'env' | 'admin' }): string {
    const d = describeError(e);
    const when = new Date(this.now()).toISOString();
    const req = ctx.request;
    const lines: string[] = [];
    lines.push(`${severity === 'critical' ? 'A critical error' : 'An error'} happened in Action Plan ${this.cfg.version} (${ctx.source}). Reference: ${ref}. When: ${when}.`);
    lines.push(`What: ${d.name}${d.code ? ` [${d.code}]` : ''}: ${d.message}`);
    if (req) {
      const who = req.user ? `user ${req.user.username ?? req.user.id ?? '?'} (${req.user.role ?? 'unknown role'}, id ${req.user.id ?? '-'})` : 'no session';
      const status = req.status === undefined ? '' : ` → ${req.status}`;
      lines.push(`${ctx.source === 'client' ? 'Page' : 'Request'}: ${req.method} ${req.path || '/'}${req.route ? ` (route ${req.route})` : ''}${status}; request id ${req.id ?? '-'}; client address ${req.ip ?? '-'}; ${who}.`);
    }
    if (ctx.extra && Object.keys(ctx.extra).length) lines.push(`Details: ${Object.entries(ctx.extra).map(([k, v]) => `${k}=${String(v)}`).join('; ')}`);
    lines.push(`Server: host ${hostname()}, Node ${process.version}, up ${Math.round(process.uptime())} s, memory ${Math.round(process.memoryUsage().rss / 1048576)} MiB.`);
    if (count.repeats > 0) lines.push(`The same error happened ${count.repeats} more time(s) since the previous e-mail about it.`);
    if (d.stack) lines.push(`Stack:\n${d.stack}`);
    lines.push(`This is error e-mail ${count.nth} of ${count.of} allowed today (UTC). Every error is also in the log of the API (search for the reference).`);
    if (count.last)
      lines.push(
        `THIS IS THE LAST ERROR E-MAIL ALLOWED TODAY: until 00:00 UTC errors are only written to the log. The limit is ${count.of} a day (${count.source === 'admin' ? 'set in Administration → E-mail' : 'ERROR_MAIL_DAILY_MAX in .env'}); change it in Administration → E-mail.`,
      );
    return lines.join('\n\n');
  }

  /** Only for the tests: forget which errors were e-mailed lately */
  forgetRecent(): void {
    this.recent.clear();
  }
}
