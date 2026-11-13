import { FALLBACK_LOCALE, MAIL_SETTINGS, PASSWORD_RECOVERY, PASSWORD_RESET, type LocaleCode } from '@plan/config';
import type { Messages } from '@plan/i18n';
import { bcp47, isLocale } from '@plan/i18n';
import { localeSync } from '@plan/i18n/all';
import type { Q } from '../db/util.ts';
import type { MailMessage } from './mailer.ts';
import { SECRET_PLACEHOLDER, type Enqueued, type MailOutbox } from './mail/outbox.ts';
import type { MailSettings, MailTestAttempt } from './mail/settings.ts';

/**
 * The e-mails of the app, in the language of the person, from the no-reply sender of the mail
 * settings (REQ_MAIL_ACCOUNTS, REQ_MAIL_VERIFY, REQ_MAIL_MESSAGES, REQ_RECOVER_PASSWORD):
 *  · request received — to whoever asked for an account, and the request to the administrator;
 *  · account approved — when the administrator accepts the request;
 *  · account created — when the administrator makes an account for someone with an e-mail;
 *  · the code of a test of the settings, a password recovery link, a message of the administrator
 *    and the alerts of the administration (to the administrator's own address).
 * Each one is a row of the outbox with a unique key, written in the transaction of what it tells
 * about. No password ever travels by e-mail. Every value written into a message is escaped.
 */

export interface MailPerson {
  /** The uid of the account: the e-mails of its transitions are keyed by it */
  uid: string;
  username: string;
  firstNames: string | null;
  lastNames?: string | null;
  email: string | null;
  locale: LocaleCode | null;
}

export interface AccountMailConfig {
  /** The address of the app (links to sign in, recovery links); null: the e-mails carry no link */
  publicUrl: string | null;
}

const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

interface ComposeInput {
  subject: string;
  name: string | null;
  paragraphs: string[];
  /** A button with a link (and the link written below it) */
  link?: { url: string; label: string } | null;
  /** Smaller paragraphs after the button */
  notes?: string[];
}

/** Text and HTML of a message: a greeting, a few paragraphs, maybe a button */
export function composeMail(m: Messages, locale: LocaleCode, site: string, c: ComposeInput): Omit<MailMessage, 'to'> {
  const greeting = c.name ? m.mail.greeting({ name: c.name }) : m.mail.greetingNoName;
  const notes = c.notes ?? [];
  const text = [greeting, '', ...c.paragraphs.flatMap((p) => [p, '']), ...(c.link ? [`${c.link.label}: ${c.link.url}`, ''] : []), ...notes.flatMap((p) => [p, '']), '—', site, '', m.mail.footer].join('\n');
  const html = `<!doctype html>
<html lang="${esc(bcp47(locale))}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(c.subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f3f4f8;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1c22;line-height:1.5">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;padding:28px 26px">
<p style="margin:0 0 18px;font-size:13px;font-weight:600;color:#5a5d6b">${esc(site)}</p>
<p style="margin:0 0 14px">${esc(greeting)}</p>
${c.paragraphs.map((p) => `<p style="margin:0 0 14px;white-space:pre-line">${esc(p)}</p>`).join('\n')}
${c.link ? `<p style="margin:22px 0"><a href="${esc(c.link.url)}" style="display:inline-block;padding:11px 20px;border-radius:999px;background:#2f5bd3;color:#ffffff;text-decoration:none;font-weight:600">${esc(c.link.label)}</a></p>\n<p style="margin:0 0 14px;font-size:13px;color:#5a5d6b">${esc(m.mail.linkHint({ url: c.link.url }))}</p>` : ''}
${notes.map((p) => `<p style="margin:0 0 14px;font-size:13px;color:#5a5d6b">${esc(p)}</p>`).join('\n')}
<p style="margin:26px 0 0;font-size:12px;color:#6b6e7b">${esc(m.mail.footer)}</p>
</div>
</body>
</html>`;
  return { subject: c.subject, text, html };
}

const NOTHING: Enqueued = { id: 0, status: 'blocked', created: false };

export class AccountMail {
  constructor(
    private readonly outbox: MailOutbox,
    private readonly settings: MailSettings,
    private readonly cfg: AccountMailConfig,
  ) {}

  /** Messages, locale and site name (the sender's name of the settings, or the name of the app) */
  private async parts(q: Q, locale: string | null): Promise<{ m: Messages; locale: LocaleCode; site: string }> {
    const loc = localeSync(isLocale(locale) ? locale : FALLBACK_LOCALE);
    const row = await this.settings.row(q);
    return { m: loc.m, locale: loc.locale, site: row.from_name || loc.m.app.name };
  }

  /** To whoever asked for an account, and the request itself to the administrator (in the request's transaction) */
  async requestReceived(q: Q, p: MailPerson): Promise<void> {
    if (p.email) {
      const { m, locale, site } = await this.parts(q, p.locale);
      const subject = m.mail.requestReceived.subject({ site });
      await this.outbox.enqueue(q, {
        dedupeKey: `request-received:${p.uid}`,
        kind: 'request-received',
        to: p.email,
        locale,
        gate: 'users',
        message: composeMail(m, locale, site, { subject, name: p.firstNames, paragraphs: [m.mail.requestReceived.body({ username: p.username })] }),
      });
    }
    const admin = await this.settings.adminAddress(q);
    if (admin.email) {
      const { m, locale, site } = await this.parts(q, admin.locale);
      const name = [p.firstNames, p.lastNames].filter(Boolean).join(' ') || p.username;
      const subject = m.mail.adminRequest.subject({ username: p.username });
      const link = this.cfg.publicUrl ? { url: this.cfg.publicUrl, label: m.mail.signIn } : null;
      await this.outbox.enqueue(q, {
        dedupeKey: `admin-request:${p.uid}`,
        kind: 'admin-request',
        to: admin.email,
        locale,
        gate: 'users',
        message: composeMail(m, locale, site, { subject, name: null, paragraphs: [m.mail.adminRequest.body({ username: p.username, name, email: p.email ?? '—' })], link }),
      });
    }
  }

  /** The administrator accepted the request (in the approval's transaction) */
  async approved(q: Q, p: MailPerson): Promise<void> {
    if (!p.email) return;
    const { m, locale, site } = await this.parts(q, p.locale);
    const subject = m.mail.approved.subject({ site });
    const link = this.cfg.publicUrl ? { url: this.cfg.publicUrl, label: m.mail.signIn } : null;
    await this.outbox.enqueue(q, {
      dedupeKey: `approved:${p.uid}`,
      kind: 'approved',
      to: p.email,
      locale,
      gate: 'users',
      message: composeMail(m, locale, site, { subject, name: p.firstNames, paragraphs: [m.mail.approved.body({ username: p.username })], link }),
    });
  }

  /** The administrator made an account for this person (the password reaches them some other way) */
  async created(q: Q, p: MailPerson, adminLocale: LocaleCode | null): Promise<void> {
    if (!p.email) return;
    const { m, locale, site } = await this.parts(q, p.locale ?? adminLocale);
    const subject = m.mail.created.subject({ site });
    const link = this.cfg.publicUrl ? { url: this.cfg.publicUrl, label: m.mail.signIn } : null;
    await this.outbox.enqueue(q, {
      dedupeKey: `created:${p.uid}`,
      kind: 'created',
      to: p.email,
      locale,
      gate: 'users',
      message: composeMail(m, locale, site, { subject, name: p.firstNames, paragraphs: [m.mail.created.body({ username: p.username })], link }),
    });
  }

  /** The code of a test of the settings (allowed before they are verified; bound to the revision tested) */
  async testCode(q: Q, attempt: MailTestAttempt, adminLocale: string | null): Promise<Enqueued> {
    const { m, locale, site } = await this.parts(q, adminLocale);
    const t = m.areas.services.mail.code;
    const subject = t.subject({ site });
    const minutes = Math.round(MAIL_SETTINGS.code.ttlMs / 60_000);
    return this.outbox.enqueue(q, {
      dedupeKey: `test:${attempt.attemptId}`,
      kind: 'test',
      to: attempt.to,
      locale,
      gate: 'test',
      settingsRevision: attempt.revision,
      secret: attempt.code,
      message: composeMail(m, locale, site, { subject, name: null, paragraphs: [t.body({ code: SECRET_PLACEHOLDER, minutes })], notes: [t.hint] }),
    });
  }

  /** A password recovery link (the token is kept in memory only, see the outbox) */
  async passwordReset(q: Q, r: { resetId: number; token: string; to: string; username: string; firstNames: string | null; locale: string | null }): Promise<Enqueued> {
    if (!this.cfg.publicUrl) return NOTHING;
    const { m, locale, site } = await this.parts(q, r.locale);
    const t = m.areas.services.mail.reset;
    const subject = t.subject({ site });
    const url = `${this.cfg.publicUrl}/#${PASSWORD_RECOVERY.linkFragment}=${SECRET_PLACEHOLDER}`;
    return this.outbox.enqueue(q, {
      dedupeKey: `password-reset:${r.resetId}`,
      kind: 'password-reset',
      to: r.to,
      locale,
      gate: 'users',
      secret: r.token,
      message: composeMail(m, locale, site, { subject, name: r.firstNames, paragraphs: [t.body({ username: r.username, minutes: PASSWORD_RESET.ttlMinutes })], link: { url, label: t.button }, notes: [t.ignore] }),
    });
  }

  /** A message the administrator wrote to a user (one per operation id) */
  async adminMessage(q: Q, r: { dedupeKey: string; to: string; name: string | null; locale: string | null; subject: string; body: string }): Promise<Enqueued> {
    const { m, locale, site } = await this.parts(q, r.locale);
    return this.outbox.enqueue(q, {
      dedupeKey: r.dedupeKey,
      kind: 'message',
      to: r.to,
      locale,
      gate: 'users',
      message: composeMail(m, locale, site, {
        subject: r.subject,
        name: r.name,
        paragraphs: r.body
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean),
        notes: [m.areas.services.mail.message.signature({ site })],
      }),
    });
  }

  /** What an administrator message looks like (the preview: no e-mail is written) */
  async previewAdminMessage(q: Q, r: { name: string | null; locale: string | null; subject: string; body: string }): Promise<{ subject: string; text: string }> {
    const { m, locale, site } = await this.parts(q, r.locale);
    const c = composeMail(m, locale, site, {
      subject: r.subject,
      name: r.name,
      paragraphs: r.body
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean),
      notes: [m.areas.services.mail.message.signature({ site })],
    });
    return { subject: c.subject, text: c.text };
  }

  /**
   * An alert of the administration (for example a stuck backup, REQ_BACKUP_MAIL): sent to the
   * administrator's own address only when sending is enabled and verified, once per `key` (repeating
   * the same key never sends it again, whatever the instance). Returns what happened.
   */
  async adminAlert(q: Q, key: string, alert: { subject: string; text: string }, kind: 'alert' | 'error' = 'alert'): Promise<{ queued: boolean; reason: 'queued' | 'duplicate' | 'not-ready' | 'no-address' }> {
    const ready = await this.settings.readiness(q);
    if (!ready.ready) return { queued: false, reason: 'not-ready' };
    const admin = await this.settings.adminAddress(q);
    if (!admin.email) return { queued: false, reason: 'no-address' };
    const { m, locale, site } = await this.parts(q, admin.locale);
    const subject = m.areas.services.mail.alert.subject({ site, subject: alert.subject });
    const r = await this.outbox.enqueue(q, { dedupeKey: `alert:${key}`, kind, to: admin.email, locale, gate: 'users', message: composeMail(m, locale, site, { subject, name: null, paragraphs: alert.text.split(/\n{2,}/).filter(Boolean) }) });
    if (r.created) this.outbox.kick();
    return { queued: r.created, reason: r.created ? 'queued' : 'duplicate' };
  }
}
