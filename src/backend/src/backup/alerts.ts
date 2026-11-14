import { BACKUP } from '@plan/config';
import type { BackupIncident, BackupMode } from '@plan/core';
import type { Q } from './tables.ts';

/**
 * E-mails about a stalled backup (AP2_BACKUP_CORREO): while the backup is enabled and stuck, one
 * e-mail to the administrator per interval (6 hours by default) counted from the start of the stall.
 *
 * Durable queue with one key per stall and interval («<incident>:<n>», backup_alerts): inserting it
 * is idempotent, and sending needs to move the row from pending to «sending» first, so two workers
 * (or a restart) never send the same interval twice. Sending is at most once: a claim that is
 * left in «sending» (the worker died while talking to the mail server) becomes «unknown» and is not
 * sent again. Before sending, the stall must still be open, the backup enabled and the mail service
 * ready (admin e-mail, mail enabled and verified); otherwise the row waits within its interval. An
 * interval that ends without its e-mail expires; recovery or disabling cancels what is pending.
 */

/** The mail side the backup depends on (integration point: the mail service of the services area implements it) */
export interface AdminAlertSender {
  /** The administrator has an e-mail address and mail is enabled and verified */
  isReady(): Promise<boolean>;
  /** Sends one e-mail to the administrator (throws when it was not accepted) */
  send(input: { key: string; subject: string; text: string }): Promise<void>;
}

export interface AlertContent {
  subject: string;
  text: string;
}

/** Index of the interval `now` falls in, counted from the start of the stall (0: the first) */
export function intervalIndexOf(startMs: number, nowMs: number, intervalMs: number): number {
  if (nowMs < startMs || intervalMs <= 0) return 0;
  return Math.floor((nowMs - startMs) / intervalMs);
}

export const alertKeyOf = (incidentId: string, index: number): string => `${incidentId}:${index}`;

export type AlertOutcome = 'none' | 'cancelled' | 'waiting' | 'sent' | 'failed' | 'already' | 'skipped';

export interface AlertContext {
  q: Q;
  sender: AdminAlertSender | null;
  mode: BackupMode;
  incident: BackupIncident | null;
  nowMs: number;
  intervalMs: number;
  compose: (incident: BackupIncident, index: number) => Promise<AlertContent>;
  /** Re-reads whether the stall is still open and the backup enabled, right before sending */
  stillStuck: (incidentId: string) => Promise<boolean>;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** One pass over the queue (the worker runs it every BACKUP.alertCheckMs) */
export async function processAlerts(ctx: AlertContext): Promise<AlertOutcome> {
  const { q, nowMs } = ctx;
  const now = iso(nowMs);
  // A claim left by a worker that died is never sent again (at most once)
  await q
    .updateTable('backup_alerts')
    .set({ status: 'unknown', updated_at: now })
    .where('status', '=', 'sending')
    .where('updated_at', '<', iso(nowMs - BACKUP.alertSendingStaleMs))
    .execute();
  const incident = ctx.incident;
  if (ctx.mode !== 'available' || !incident || incident.resolvedAt) {
    await q.updateTable('backup_alerts').set({ status: 'cancelled', updated_at: now }).where('status', 'in', ['pending', 'failed']).execute();
    return 'cancelled';
  }
  if (!incident.confirmed) return 'none';
  const startMs = Date.parse(incident.startedAt);
  const index = intervalIndexOf(startMs, nowMs, ctx.intervalMs);
  const key = alertKeyOf(incident.id, index);
  // Earlier intervals that ended without their e-mail are not sent late
  await q.updateTable('backup_alerts').set({ status: 'expired', updated_at: now }).where('incident_id', '=', incident.id).where('interval_index', '<', index).where('status', 'in', ['pending', 'failed']).execute();
  await q
    .insertInto('backup_alerts')
    .values({ alert_key: key, incident_id: incident.id, interval_index: index, due_at: iso(startMs + index * ctx.intervalMs), status: 'pending', attempts: 0, updated_at: now })
    .onConflict((oc) => oc.column('alert_key').doNothing())
    .execute();
  const row = await q.selectFrom('backup_alerts').selectAll().where('alert_key', '=', key).executeTakeFirst();
  if (!row) return 'none';
  if (row.status === 'sent' || row.status === 'unknown' || row.status === 'sending') return 'already';
  if (row.status !== 'pending' && row.status !== 'failed') return 'skipped';
  if (Number(row.attempts) >= BACKUP.alertMaxAttempts) return 'skipped';
  if (!ctx.sender || !(await ctx.sender.isReady().catch(() => false))) {
    await q.updateTable('backup_alerts').set({ last_error: 'mail-not-ready', updated_at: now }).where('alert_key', '=', key).where('status', 'in', ['pending', 'failed']).execute();
    return 'waiting';
  }
  const claim = await q
    .updateTable('backup_alerts')
    .set({ status: 'sending', attempts: Number(row.attempts) + 1, updated_at: now })
    .where('alert_key', '=', key)
    .where('status', '=', row.status)
    .where('attempts', '=', Number(row.attempts))
    .executeTakeFirst();
  if (Number(claim.numUpdatedRows ?? 0n) === 0) return 'already';
  if (!(await ctx.stillStuck(incident.id))) {
    await q.updateTable('backup_alerts').set({ status: 'cancelled', updated_at: now }).where('alert_key', '=', key).execute();
    return 'cancelled';
  }
  try {
    const content = await ctx.compose(incident, index);
    await ctx.sender.send({ key, subject: content.subject, text: content.text });
    await q.updateTable('backup_alerts').set({ status: 'sent', sent_at: now, last_error: null, updated_at: now }).where('alert_key', '=', key).execute();
    return 'sent';
  } catch (e) {
    // Kept for the panel without addresses (an SMTP answer may quote the recipient)
    const message =
      e instanceof Error
        ? e.message
            .replace(/[\r\n]+/g, ' ')
            .replace(/\S+@\S+/g, '***')
            .slice(0, 200)
        : 'not sent';
    await q.updateTable('backup_alerts').set({ status: 'failed', last_error: message, updated_at: now }).where('alert_key', '=', key).execute();
    return 'failed';
  }
}
