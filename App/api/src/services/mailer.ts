import { DAY_MS, MAIL } from '@plan/config';
import nodemailer, { type Transporter } from 'nodemailer';
import type { MailConfig } from '../config/env.ts';
import { RateLimiter } from '../http/input.ts';
import type { Log } from '../bootstrap.ts';

/**
 * Sending e-mail through SMTP2Go (APP_SMTP_CONFIG): an SMTP connection with TLS (STARTTLS on 2525
 * by default, or TLS from the start on 465), signed in with the SMTP user of .env, from the verified
 * sender MAIL_FROM. Messages leave in the background (a request never waits for the mail server, and
 * nobody learns from the answer whether an address got an e-mail); a passing failure is tried again
 * MAIL.retries times. One address gets MAIL.perRecipientPerDay e-mails a day at most.
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** What a sending attempt gave (the check of the configuration and the tests read it) */
export interface MailResult {
  ok: boolean;
  /** The id the mail server gave the message */
  id?: string;
  error?: string;
}

/** A header never carries a line break (no header can be added through a name or a subject) */
const oneLine = (v: string, max: number): string =>
  v
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export class Mailer {
  private readonly transport: Transporter | null;
  private readonly perRecipient = new RateLimiter(DAY_MS, MAIL.perRecipientPerDay);
  /** Messages still being sent (tests and the shutdown wait for them) */
  private readonly pending = new Set<Promise<MailResult>>();

  constructor(
    private readonly cfg: MailConfig | null,
    private readonly log: Log,
    /** Transport of tests (a local SMTP server); production uses the one made from cfg */
    transport?: Transporter,
  ) {
    this.transport = transport ?? (cfg ? Mailer.transportOf(cfg) : null);
  }

  static transportOf(cfg: MailConfig): Transporter {
    return nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.security === 'tls',
      // STARTTLS is required: without it nothing is sent (the password would travel in clear)
      requireTLS: cfg.security === 'starttls',
      ignoreTLS: cfg.security === 'none',
      auth: cfg.username ? { user: cfg.username, pass: cfg.password } : undefined,
      connectionTimeout: MAIL.connectionTimeoutMs,
      greetingTimeout: MAIL.greetingTimeoutMs,
      socketTimeout: MAIL.socketTimeoutMs,
      tls: { minVersion: 'TLSv1.2', servername: cfg.host, rejectUnauthorized: true },
    });
  }

  get enabled(): boolean {
    return !!this.cfg && !!this.transport;
  }

  /** In the background: the caller goes on at once */
  send(msg: MailMessage, kind: string): void {
    const p = this.deliver(msg, kind).finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Every message started has finished (tests; shutting down) */
  async settle(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  async deliver(msg: MailMessage, kind: string, maxRetries: number = MAIL.retries): Promise<MailResult> {
    if (!this.cfg || !this.transport) return { ok: false, error: 'mail is not configured' };
    const to = msg.to.trim().toLowerCase();
    if (!this.perRecipient.hit(to)) {
      this.log.warn(`E-mail «${kind}» not sent: this address got ${MAIL.perRecipientPerDay} e-mails today`);
      return { ok: false, error: 'daily limit of this address' };
    }
    const mail = {
      from: this.cfg.fromName ? { name: oneLine(this.cfg.fromName, MAIL.subjectMax), address: this.cfg.from } : this.cfg.from,
      to,
      subject: oneLine(msg.subject, MAIL.subjectMax),
      text: msg.text,
      html: msg.html,
      headers: { 'Auto-Submitted': 'auto-generated' },
    };
    for (let attempt = 0; ; attempt++) {
      try {
        const info = (await this.transport.sendMail(mail)) as { messageId?: string; accepted?: unknown[] };
        this.log.info(`E-mail «${kind}» sent (${info.messageId ?? 'no id'})`);
        return { ok: true, ...(info.messageId ? { id: info.messageId } : {}) };
      } catch (e) {
        const err = e as { message?: string; responseCode?: number; code?: string };
        // 5xx answers do not get better by trying again; connections and 4xx may
        const permanent = typeof err.responseCode === 'number' && err.responseCode >= 500;
        const text = `${err.code ?? ''} ${err.responseCode ?? ''} ${err.message ?? String(e)}`.trim();
        if (permanent || attempt >= maxRetries) {
          this.log.warn(`E-mail «${kind}» not sent: ${text}`);
          return { ok: false, error: text };
        }
        await new Promise((r) => setTimeout(r, MAIL.retryDelayMs * 2 ** attempt));
      }
    }
  }

  /** Signs in to the mail server without sending anything (the start and the «mail-check» command) */
  async verify(): Promise<MailResult> {
    if (!this.cfg || !this.transport) return { ok: false, error: 'mail is not configured (SMTP_USERNAME is empty)' };
    try {
      await this.transport.verify();
      return { ok: true };
    } catch (e) {
      const err = e as { message?: string; responseCode?: number; code?: string };
      return { ok: false, error: `${err.code ?? ''} ${err.responseCode ?? ''} ${err.message ?? String(e)}`.trim() };
    }
  }

  /** What is configured, without the password (logs, the «mail-check» command) */
  describe(): string {
    if (!this.cfg) return 'off (SMTP_USERNAME is empty)';
    return `${this.cfg.security === 'tls' ? 'smtps' : 'smtp'}://${this.cfg.username}@${this.cfg.host}:${this.cfg.port} (${this.cfg.security}), from ${this.cfg.from}${this.cfg.adminEmail ? `, requests to ${this.cfg.adminEmail}` : ''}`;
  }
}
