import { FALLBACK_LOCALE, type LocaleCode } from '@plan/config';
import type { Messages } from '@plan/i18n';
import { localeSync } from '@plan/i18n/all';
import { bcp47 } from '@plan/i18n';
import type { MailMessage, MailResult } from './mailer.ts';

interface MailPort { enabled: boolean; send(message: MailMessage, kind: string): void; deliver(message: MailMessage, kind: string): Promise<MailResult> }

/**
 * The e-mails about accounts (APP_CORREOS), in the language of the person:
 *  · request received — to whoever asked for an account and to the administrator;
 *  · account approved — when the administrator accepts the request;
 *  · account created — when the administrator makes an account for someone with an e-mail.
 * No password ever travels by e-mail. Every value written into a message is escaped. Nothing is
 * sent while the current SMTP configuration is disabled or unverified.
 */

export interface MailPerson {
  username: string;
  firstNames: string | null;
  lastNames?: string | null;
  email: string | null;
  locale: LocaleCode | null;
}

const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Text and HTML of a message: a greeting, a few paragraphs, maybe a button to sign in */
function compose(m: Messages, locale: LocaleCode, site: string, subject: string, name: string | null, paragraphs: string[], url: string | null, action = m.mail.signIn): Omit<MailMessage, 'to'> {
  const greeting = name ? m.mail.greeting({ name }) : m.mail.greetingNoName;
  const text = [greeting, '', ...paragraphs.flatMap((p) => [p, '']), ...(url ? [`${action}: ${url}`, ''] : []), '—', site, '', m.mail.footer].join('\n');
  const html = `<!doctype html>
<html lang="${esc(bcp47(locale))}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f3f4f8;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1c22;line-height:1.5">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;padding:28px 26px">
<p style="margin:0 0 18px;font-size:13px;font-weight:600;color:#5a5d6b">${esc(site)}</p>
<p style="margin:0 0 14px">${esc(greeting)}</p>
${paragraphs.map((p) => `<p style="margin:0 0 14px">${esc(p)}</p>`).join('\n')}
${url ? `<p style="margin:22px 0"><a href="${esc(url)}" style="display:inline-block;padding:11px 20px;border-radius:999px;background:#2f5bd3;color:#ffffff;text-decoration:none;font-weight:600">${esc(action)}</a></p>\n<p style="margin:0 0 14px;font-size:13px;color:#5a5d6b">${esc(m.mail.linkHint({ url }))}</p>` : ''}
<p style="margin:26px 0 0;font-size:12px;color:#6b6e7b">${esc(m.mail.footer)}</p>
</div>
</body>
</html>`;
  return { subject, text, html };
}

export class AccountMail {
  constructor(
    private readonly mailer: MailPort,
    private readonly cfg: AccountMailConfig,
  ) {}

  private parts(locale: LocaleCode | null): { m: Messages; locale: LocaleCode; site: string } {
    const loc = localeSync(locale ?? FALLBACK_LOCALE);
    return { m: loc.m, locale: loc.locale, site: loc.m.app.name };
  }

  /** To whoever asked for an account, and the request itself to the administrator */
  async requestReceived(q: Q, uid: string, p: MailPerson): Promise<void> {
    if (!await this.smtp.enabled(q)) return;
    if (p.email) {
      const { m, locale, site } = this.parts(p.locale);
      const subject = m.mail.requestReceived.subject({ site });
      const message = { to: p.email, ...compose(m, locale, site, subject, p.firstNames, [m.mail.requestReceived.body({ username: p.username })], null) };
      await this.outbox.enqueue(q, `request-received:${uid}`, 'request-received', { message });
    }
    const admin = await this.smtp.adminEmail(q);
    if (admin) {
      const { m, locale, site } = this.parts(null);
      const name = [p.firstNames, p.lastNames].filter(Boolean).join(' ') || p.username;
      const subject = m.mail.adminRequest.subject({ username: p.username });
      const message = { to: admin, ...compose(m, locale, site, subject, null, [m.mail.adminRequest.body({ username: p.username, name, email: p.email ?? '—' })], this.publicUrl) };
      await this.outbox.enqueue(q, `admin-request:${uid}`, 'admin-request', { message });
    }
  }

  /** The administrator accepted the request */
  async approved(q: Q, uid: string, p: MailPerson): Promise<void> {
    if (!p.email || !await this.smtp.enabled(q)) return;
    const { m, locale, site } = this.parts(p.locale);
    const subject = m.mail.approved.subject({ site });
    const message = { to: p.email, ...compose(m, locale, site, subject, p.firstNames, [m.mail.approved.body({ username: p.username })], this.publicUrl) };
    await this.outbox.enqueue(q, `approved:${uid}`, 'approved', { message });
  }

  /** The administrator made an account for this person (the password reaches them some other way) */
  async created(q: Q, uid: string, p: MailPerson, locale: LocaleCode | null): Promise<void> {
    if (!p.email || !await this.smtp.enabled(q)) return;
    const { m, locale: loc, site } = this.parts(p.locale ?? locale);
    const subject = m.mail.created.subject({ site });
    const message = { to: p.email, ...compose(m, loc, site, subject, p.firstNames, [m.mail.created.body({ username: p.username })], this.publicUrl) };
    await this.outbox.enqueue(q, `created:${uid}`, 'created', { message });
  }

  startDelivery(): void {
    this.outbox.start();
  }

  async resetEnabled(): Promise<boolean> {
    return !!this.publicUrl?.startsWith('https://') && this.smtp.enabled();
  }

  get resetEnabled(): boolean {
    return this.enabled && !!this.cfg.publicUrl?.startsWith('https://');
  }

  sendReset(person: MailPerson, token: string, minutes: number): void {
    if (!this.resetEnabled || !person.email || !this.cfg.publicUrl) return;
    const { m, locale, site } = this.parts(person.locale);
    const url = new URL(this.cfg.publicUrl);
    url.hash = `reset=${encodeURIComponent(token)}`;
    const labels = {
      es: ['Restablecer contraseña', `Usa el enlace para elegir una nueva contraseña. Caduca en ${minutes} minutos.`],
      fr: ['Réinitialiser le mot de passe', `Utilisez le lien pour choisir un nouveau mot de passe. Il expire dans ${minutes} minutes.`],
      pt: ['Redefinir senha', `Use o link para escolher uma nova senha. Ele expira em ${minutes} minutos.`],
    } as const;
    const language = locale.split('_')[0] ?? '';
    const [subject, body] = labels[language as keyof typeof labels] ?? ['Reset your password', `Use this link to choose a new password. It expires in ${minutes} minutes.`];
    this.mailer.send({ to: person.email, ...compose(m, locale, site, subject, person.firstNames ?? null, [body], url.toString()) }, 'password-reset');
  }

  /** A real test message (the «mail-test» command): waits for the mail server's answer */
  async test(to: string, locale: LocaleCode | null): Promise<MailResult> {
    const { m, locale: loc, site } = this.parts(locale);
    const subject = m.mail.test.subject({ site });
    return this.mailer.deliver({ to, ...compose(m, loc, site, subject, null, [m.mail.test.body], this.cfg.publicUrl) }, 'test');
  }
}
