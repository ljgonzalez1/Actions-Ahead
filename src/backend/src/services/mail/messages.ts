import { ADMIN_MESSAGE, OPS } from '@plan/config';
import type { AdminMessagePreview, AdminMessageSendResponse } from '@plan/core';
import type { Db } from '../../db/connection.ts';
import { parseJson } from '../../db/util.ts';
import type { AccountMail } from '../accountMail.ts';
import type { Actor, Audit } from '../audit.ts';
import { AppError, invalidBody, notFound } from '../errors.ts';
import { deliveryOf, type MailOutbox } from './outbox.ts';
import type { MailSettings } from './settings.ts';

/**
 * Messages the administrator writes to a user (AP2_CORREO_MENSAJES): pick any user account, write a
 * subject and a text, see the recipient (and whether e-mail can be sent) in a preview, send.
 *  · The recipient's address is resolved on the server from the account (never typed by the panel).
 *  · The sending repeats what the preview showed (address and revision of the mail settings): when
 *    either changed meanwhile it stops (mail-recipient-changed / mail-config-changed).
 *  · An operation id makes a double click or a retry send once; the same id with another message is
 *    refused.
 *  · The same gate as every e-mail to users: sending enabled and the current settings verified.
 */

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export interface MessageInput {
  userId: number;
  subject: string;
  body: string;
}

/** A message received from the network, cleaned and checked */
export function readMessage(b: Record<string, unknown>): MessageInput {
  const userId = b['userId'];
  if (typeof userId !== 'number' || !Number.isInteger(userId) || userId <= 0) throw invalidBody('userId');
  const subject =
    typeof b['subject'] === 'string'
      ? b['subject']
          .normalize('NFC')
          .replace(/[\r\n\t]+/g, ' ')
          .replace(CONTROL, '')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  const body =
    typeof b['body'] === 'string'
      ? b['body']
          .normalize('NFC')
          .replace(/\r\n?/g, '\n')
          .replace(CONTROL, '')
          .replace(/[ \t]+\n/g, '\n')
          .trim()
      : '';
  if (!subject || subject.length > ADMIN_MESSAGE.subjectMax) throw new AppError(422, 'mail-message-invalid', 'The subject is missing or too long', { params: { field: 'subject', max: ADMIN_MESSAGE.subjectMax } });
  if (!body || body.length > ADMIN_MESSAGE.bodyMax) throw new AppError(422, 'mail-message-invalid', 'The message is missing or too long', { params: { field: 'body', max: ADMIN_MESSAGE.bodyMax } });
  return { userId, subject, body };
}

export class AdminMessages {
  constructor(
    private readonly db: Db,
    private readonly settings: MailSettings,
    private readonly mail: AccountMail,
    private readonly outbox: MailOutbox,
    private readonly audit: Audit,
  ) {}

  private async recipient(userId: number) {
    const u = await this.db.kysely.selectFrom('users').select(['id', 'uid', 'username', 'first_names', 'last_names', 'email', 'locale']).where('id', '=', userId).where('role', '=', 'user').executeTakeFirst();
    if (!u) throw notFound('user-not-found', 'The account does not exist');
    return { id: Number(u.id), username: u.username, name: [u.first_names, u.last_names].filter(Boolean).join(' ') || null, firstNames: u.first_names, email: u.email, locale: u.locale };
  }

  async preview(b: Record<string, unknown>): Promise<AdminMessagePreview> {
    const m = readMessage(b);
    const to = await this.recipient(m.userId);
    const ready = await this.settings.readiness();
    const rendered = await this.mail.previewAdminMessage(this.db.kysely, { name: to.firstNames, locale: to.locale, subject: m.subject, body: m.body });
    return { recipient: { id: to.id, username: to.username, name: to.name, email: to.email }, mailRevision: ready.revision, ready: ready.ready, subject: rendered.subject, text: rendered.text };
  }

  async send(admin: Actor & { id: number }, b: Record<string, unknown>, ip: string): Promise<AdminMessageSendResponse> {
    const m = readMessage(b);
    const opId = b['opId'];
    if (typeof opId !== 'string' || !OPS.idPattern.test(opId)) throw invalidBody('opId');
    const to = await this.recipient(m.userId);
    if (!to.email) throw new AppError(422, 'mail-no-address', 'The account has no e-mail address');
    const expectedEmail = typeof b['expectedEmail'] === 'string' ? b['expectedEmail'].trim().toLowerCase() : '';
    if (expectedEmail !== to.email.toLowerCase()) throw new AppError(409, 'mail-recipient-changed', 'The address of the recipient changed after the preview');
    const ready = await this.settings.readiness();
    if (b['expectedRevision'] !== ready.revision) throw new AppError(409, 'mail-config-changed', 'The mail settings changed after the preview');
    if (ready.status === 'disabled') throw new AppError(409, 'mail-disabled', 'Sending e-mail is off');
    if (ready.status === 'locked') throw new AppError(503, 'mail-secrets', 'The SMTP password cannot be read with the key of this server');
    if (ready.status === 'unverified') throw new AppError(409, 'mail-unverified', 'The mail settings are not verified');
    const dedupeKey = `message:${admin.id}:${opId}`;
    const q = await this.mail.adminMessage(this.db.kysely, { dedupeKey, to: to.email, name: to.firstNames, locale: to.locale, subject: m.subject, body: m.body });
    if (!q.created) {
      // The same operation again: its result, never a second e-mail (and never another message under its id)
      const row = await this.db.kysely.selectFrom('mail_outbox').select(['to_key', 'payload', 'status', 'error_kind', 'last_error']).where('id', '=', q.id).executeTakeFirstOrThrow();
      const stored = parseJson<{ subject?: string } | null>(row.payload, null);
      if (row.to_key !== to.email.toLowerCase() || stored?.subject !== m.subject) throw new AppError(409, 'invalid-body', 'This operation id was already used for another message', { params: { field: 'opId' } });
      return { entryId: q.id, delivery: deliveryOf(row) };
    }
    const delivery = await this.outbox.deliverNow(q.id);
    await this.audit.log(admin, 'mail-message', `${to.username}: ${delivery.status}`, ip);
    return { entryId: q.id, delivery };
  }
}
