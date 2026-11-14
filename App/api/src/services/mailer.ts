import { DAY_MS, MAIL } from '@plan/config';
import nodemailer, { type Transporter } from 'nodemailer';
import type { MailConfig } from '../config/env.ts';
import { RateLimiter } from '../http/input.ts';
import type { Log } from '../bootstrap.ts';

/** SMTP transport. Only the settings service can authorize production messages. */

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
  disabled?: boolean;
  /** The server may have accepted the message before its answer was lost. */
  uncertain?: boolean;
}

function smtpError(error: unknown): { safe: string; retry: boolean; uncertain: boolean } {
  const failure = error as { responseCode?: number; code?: string; command?: string } | null;
  const response = failure?.responseCode;
  if (typeof response === 'number' && response >= 400 && response < 600)
    return { safe: `SMTP ${response}`, retry: response < 500, uncertain: false };
  const command = failure?.command ?? '';
  const beforeData = /^(?:CONN|EHLO|HELO|STARTTLS|AUTH|MAIL FROM|RCPT TO)(?:\s|$)/.test(command);
  if (failure?.code === 'EAUTH') return { safe: 'SMTP authentication failed', retry: false, uncertain: false };
  return beforeData
    ? { safe: 'SMTP connection failed', retry: true, uncertain: false }
    : { safe: 'SMTP delivery could not be confirmed', retry: false, uncertain: true };
}

/** A header never carries a line break (no header can be added through a name or a subject) */
const oneLine = (v: string, max: number): string =>
  v
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export class Mailer {
  private readonly transport: Transporter;
  private readonly perRecipient = new RateLimiter(DAY_MS, MAIL.perRecipientPerDay);

  constructor(
    private readonly cfg: MailConfig,
    private readonly log: Log,
    /** Transport of tests (a local SMTP server); production uses the one made from cfg */
    transport?: Transporter,
  ) {
    this.transport = transport ?? Mailer.transportOf(cfg);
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
        if (info.accepted && info.accepted.length === 0) return { ok: false, error: 'SMTP rejected the recipient' };
        this.log.info(`E-mail «${kind}» accepted by the SMTP server`);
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
        if (mayRetry && !await mayRetry()) return { ok: false, disabled: true, error: 'SMTP settings changed before retry' };
      }
    }
  }

  /** Signs in to the mail server without sending a message. */
  async verify(): Promise<MailResult> {
    try {
      await this.transport.verify();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: smtpError(e).safe };
    }
  }
}
