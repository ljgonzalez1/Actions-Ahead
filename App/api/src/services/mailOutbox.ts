import type { AdminMailReceipt, MailDeliveryState } from '@plan/core';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import { nowIso, sha256, type Q } from '../db/util.ts';
import { backupMaintenance } from './backup/references.ts';
import { conflict, notFound } from './errors.ts';
import type { MailMessage, MailResult } from './mailer.ts';
import type { SmtpSettings } from './smtpSettings.ts';

const STALLED_MS = 10 * 60_000;
const MESSAGE_BATCH = 20;

interface PendingMessage {
  message: MailMessage;
  revision?: string;
  recipient?: number;
}

/** Jobs commit with account transitions. A relay acceptance with a lost reply remains uncertain. */
export class MailOutbox {
  private pending: Promise<void> | null = null;

  constructor(private readonly db: Db, private readonly smtp: SmtpSettings, private readonly log: Log) {}

  async enqueue(q: Q, id: string, kind: string, data: PendingMessage): Promise<AdminMailReceipt> {
    const job = sha256(id);
    const payload = JSON.stringify(data);
    const requestHash = sha256(payload);
    const now = nowIso();
    await q.insertInto('mail_outbox').values({
      job_id: job, request_hash: requestHash, kind, payload, state: 'pending', created_at: now, updated_at: now,
    }).onConflict((oc) => oc.column('job_id').doNothing()).execute();
    const row = await q.selectFrom('mail_outbox').select(['request_hash', 'state']).where('job_id', '=', job).executeTakeFirstOrThrow();
    if (row.request_hash !== requestHash) throw conflict('state-conflict', 'That message identifier belongs to another request');
    return { state: row.state as MailDeliveryState };
  }

  async receipt(id: string): Promise<AdminMailReceipt> {
    const row = await this.db.kysely.selectFrom('mail_outbox').select('state').where('job_id', '=', sha256(id)).executeTakeFirst();
    if (!row) throw notFound();
    return { state: row.state as MailDeliveryState };
  }

  start(): void {
    if (this.pending) return;
    this.pending = this.drain()
      .catch(() => this.log.warn('Could not process the mail outbox'))
      .finally(() => { this.pending = null; });
  }

  async settle(): Promise<void> {
    await this.pending;
  }

  private async drain(): Promise<void> {
    if (await backupMaintenance(this.db.kysely)) return;
    await this.db.kysely.updateTable('mail_outbox').set({ state: 'uncertain', payload: null, updated_at: nowIso() })
      .where('state', '=', 'sending').where('updated_at', '<=', new Date(Date.now() - STALLED_MS).toISOString()).execute();
    for (let index = 0; index < MESSAGE_BATCH; index++) {
      const job = await this.db.kysely.transaction().execute(async (trx) => {
        const row = await trx.selectFrom('mail_outbox').select(['job_id', 'kind', 'payload']).where('state', '=', 'pending')
          .orderBy('created_at').orderBy('job_id').forUpdate().skipLocked().executeTakeFirst();
        if (row) await trx.updateTable('mail_outbox').set({ state: 'sending', updated_at: nowIso() }).where('job_id', '=', row.job_id).execute();
        return row;
      });
      if (!job) return;
      const data = JSON.parse(job.payload ?? 'null') as PendingMessage | null;
      const recipient = data?.recipient === undefined ? null : await this.db.kysely.selectFrom('users').select('email')
        .where('id', '=', data.recipient).where('role', '=', 'user').executeTakeFirst();
      const valid = data && (data.recipient === undefined || recipient?.email === data.message.to);
      const result: MailResult = valid ? await this.smtp.deliver(data.message, job.kind, data.revision) : { ok: false };
      const state: MailDeliveryState = result.ok ? 'accepted' : result.uncertain ? 'uncertain' : result.disabled ? 'disabled' : 'failed';
      await this.db.kysely.updateTable('mail_outbox').set({ state, payload: null, updated_at: nowIso() }).where('job_id', '=', job.job_id)
        .where('state', '=', 'sending').execute();
    }
  }
}
