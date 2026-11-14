import { MAIL } from '@plan/config';
import type { MailFailureKind, MailSecurity } from '@plan/core';
import nodemailer, { type Transporter } from 'nodemailer';

/**
 * One SMTP delivery (AP2_CORREO_PANEL): the server, its security and the sender come from the mail
 * settings of the administration (never from .env). STARTTLS is required when chosen (the password
 * never travels in clear), TLS from the start on «tls»; «none» only to a relay on the same machine.
 *
 * Every attempt says what happened (AP2_CORREO_CUENTAS): sent, or a failure that is
 *  · definitive — the server refused it (5xx): trying again does not help;
 *  · transient — no connection, a timeout or a 4xx before the message was handed over: retry later;
 *  · ambiguous — the connection broke after the server accepted the message data (354): it may have
 *    been delivered, so it is never retried automatically (no duplicates).
 * Retries, limits and the queue live in the outbox (mail/outbox.ts). Errors never carry the password.
 */

export interface SmtpConfig {
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
  /** Decrypted only to build the transport (never logged) */
  password: string;
  from: string;
  fromName: string | null;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export type DeliveryOutcome = { ok: true; id: string | null } | { ok: false; kind: MailFailureKind; error: string };

/** What a transport is built from (the tests inject a local one) */
export type TransportFactory = (cfg: SmtpConfig, logger: TransactionObserver) => Transporter;

/** Watches the SMTP conversation (only the server's replies matter: whether it accepted the data) */
export interface TransactionObserver {
  trace: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  fatal: (...args: unknown[]) => void;
}

/** A header never carries a line break (no header can be added through a name or a subject) */
export const oneLine = (v: string, max: number): string =>
  v
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** Codes of nodemailer for failures before anything was handed over */
const CONNECTION_CODES = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'ETLS', 'EPROTOCOL']);
/** Codes that are about the message or the settings, not the moment */
const DEFINITIVE_CODES = new Set(['EAUTH', 'EENVELOPE', 'EMESSAGE', 'EREQUIRETLS', 'ESTREAM']);

/**
 * The kind of a failure from the error of nodemailer and whether the server had accepted the data
 * (replied 354 to DATA) before it happened.
 */
export function classifyMailFailure(err: { code?: string; responseCode?: number; command?: string }, dataAccepted: boolean): MailFailureKind {
  const rc = typeof err.responseCode === 'number' ? err.responseCode : null;
  if (rc !== null && rc >= 500) return 'definitive';
  if (rc !== null && rc >= 400) return 'transient';
  if (dataAccepted) return 'ambiguous';
  if (err.code && DEFINITIVE_CODES.has(err.code)) return 'definitive';
  if (!err.code || CONNECTION_CODES.has(err.code)) return 'transient';
  return 'transient';
}

/** The text of an error without the password (servers may echo what they received) */
export function describeMailError(err: { message?: string; responseCode?: number; code?: string }, secrets: readonly string[]): string {
  let text = `${err.code ?? ''} ${err.responseCode ?? ''} ${err.message ?? ''}`.replace(/\s+/g, ' ').trim();
  for (const s of secrets) if (s && s.length >= 3) text = text.split(s).join('***');
  return text.slice(0, 400) || 'unknown error';
}

export class Mailer {
  constructor(private readonly factory: TransportFactory = Mailer.transportOf) {}

  static transportOf(cfg: SmtpConfig, logger: TransactionObserver): Transporter {
    return nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.security === 'tls',
      // STARTTLS is required: without it nothing is sent (the password would travel in clear)
      requireTLS: cfg.security === 'starttls',
      ignoreTLS: cfg.security === 'none',
      ...(cfg.username ? { auth: { user: cfg.username, pass: cfg.password } } : {}),
      connectionTimeout: MAIL.connectionTimeoutMs,
      greetingTimeout: MAIL.greetingTimeoutMs,
      socketTimeout: MAIL.socketTimeoutMs,
      tls: { minVersion: 'TLSv1.2', servername: cfg.host, rejectUnauthorized: true },
      // Only the replies of the server are watched (nothing is written anywhere)
      logger,
      transactionLog: true,
    });
  }

  /** One attempt (no retries here: the outbox decides) */
  async send(cfg: SmtpConfig, msg: MailMessage, kind: string): Promise<DeliveryOutcome> {
    let dataAccepted = false;
    const watch = (...args: unknown[]) => {
      const entry = args[0] as { tnx?: string } | undefined;
      if (entry?.tnx === 'server' && args.slice(1).some((a) => typeof a === 'string' && /^354\b/.test(a.trim()))) dataAccepted = true;
    };
    const observer: TransactionObserver = { trace: watch, debug: watch, info: () => undefined, warn: () => undefined, error: () => undefined, fatal: () => undefined };
    const transport = this.factory(cfg, observer);
    const mail = {
      from: cfg.fromName ? { name: oneLine(cfg.fromName, MAIL.subjectMax), address: cfg.from } : cfg.from,
      to: msg.to.trim(),
      subject: oneLine(msg.subject, MAIL.subjectMax),
      text: msg.text,
      html: msg.html,
      headers: { 'Auto-Submitted': 'auto-generated', 'X-Action-Plan-Mail': oneLine(kind, 40) },
    };
    try {
      const info = (await transport.sendMail(mail)) as { messageId?: string };
      return { ok: true, id: info.messageId ?? null };
    } catch (e) {
      const err = e as { message?: string; responseCode?: number; code?: string; command?: string };
      return { ok: false, kind: classifyMailFailure(err, dataAccepted), error: describeMailError(err, [cfg.password]) };
    } finally {
      transport.close();
    }
  }

  /** Signs in to the server without sending anything (the «mail:status» command) */
  async verify(cfg: SmtpConfig): Promise<{ ok: boolean; error?: string }> {
    const transport = this.factory(cfg, { trace: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, fatal: () => undefined });
    try {
      await transport.verify();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: describeMailError(e as { message?: string }, [cfg.password]) };
    } finally {
      transport.close();
    }
  }
}
