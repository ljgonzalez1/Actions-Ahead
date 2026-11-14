import type { AdminAlertSender } from '../../backup/alerts.ts';
import type { Log } from '../../bootstrap.ts';
import type { ServerConfig } from '../../config/env.ts';
import type { Db } from '../../db/connection.ts';
import { AccountMail } from '../accountMail.ts';
import { Audit } from '../audit.ts';
import { Mailer, type TransportFactory } from '../mailer.ts';
import { MailOutbox } from './outbox.ts';
import { readSecretsKey, SecretBox } from './secrets.ts';
import { MailSettings } from './settings.ts';

/**
 * The mail side of the backup's alerts (AP2_BACKUP_CORREO, AP2_ADMIN_PERFIL): implements the
 * AdminAlertSender port of backend/src/backup/alerts.ts over the services' mail.
 *  · isReady: the administrator's own profile has an e-mail address AND sending is enabled AND the
 *    current mail settings are verified (and the SMTP password is readable with this server's key).
 *  · send: one row of the outbox, keyed «backup:<key>» (idempotent across instances and restarts),
 *    to the saved admin address. It resolves once the outbox accepted it (or already had it) and
 *    throws when it could not (not ready, no address); the delivery itself follows the outbox's
 *    rules (retries with backoff on transient failures, never twice).
 */
export class OutboxAlertSender implements AdminAlertSender {
  constructor(
    private readonly db: Db,
    private readonly settings: MailSettings,
    private readonly mail: AccountMail,
  ) {}

  async isReady(): Promise<boolean> {
    const [ready, admin] = await Promise.all([this.settings.readiness(), this.settings.adminAddress()]);
    return ready.ready && !!admin.email;
  }

  async send(input: { key: string; subject: string; text: string }): Promise<void> {
    const r = await this.mail.adminAlert(this.db.kysely, `backup:${input.key}`, { subject: input.subject, text: input.text });
    if (r.reason === 'not-ready') throw new Error('mail is not enabled and verified');
    if (r.reason === 'no-address') throw new Error('the administrator has no e-mail address');
  }
}

/**
 * The mail stack a process outside the API needs to send alerts (the backup worker): the settings
 * (with the key of stored secrets: mount SECRETS_KEY_FILE there too), the outbox and the e-mails.
 * The outbox of that process sends what it enqueues at once; anything left (a transient failure) is
 * sent by the API instances' outbox workers.
 */
export function createAlertMail(cfg: ServerConfig, db: Db, log: Log, transport?: TransportFactory): { sender: OutboxAlertSender; outbox: MailOutbox } {
  const settings = new MailSettings(db, new SecretBox(readSecretsKey(cfg.secrets)), log, new Audit(db));
  const outbox = new MailOutbox(db, settings, new Mailer(transport), log);
  const mail = new AccountMail(outbox, settings, { publicUrl: cfg.publicUrl });
  return { sender: new OutboxAlertSender(db, settings, mail), outbox };
}
