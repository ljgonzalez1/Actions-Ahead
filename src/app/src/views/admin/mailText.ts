import { MAIL_OUTBOX } from '@plan/config';
import type { MailDeliveryView, MailOutboxStatus, MailStatus } from '@plan/core';
import type { Messages } from '@plan/i18n';

/** Words of the mail panels shared by the settings, the outbox and the messages (AP2_CORREO_*) */

export type Tone = 'ok' | 'info' | 'warn' | 'error';

/** The colour of a status: green ready/sent, amber waiting or unverified, grey off, red failed */
export const STATUS_TAGS: Record<MailStatus, string> = { ready: 'tag-active', unverified: 'tag-pending', locked: 'tag-pending', disabled: 'tag-frozen' };
export const OUTBOX_TAGS: Record<MailOutboxStatus, string> = { sent: 'tag-active', pending: 'tag-pending', sending: 'tag-pending', ambiguous: 'tag-pending', failed: 'tag-frozen', blocked: 'tag-frozen', limited: 'tag-frozen' };

/** Statuses an administrator can send again (a sent or running e-mail cannot) */
export const RETRYABLE: readonly MailOutboxStatus[] = ['failed', 'ambiguous', 'blocked', 'limited'];

/** What the result of a sending means for the person who asked for it */
export function deliveryOutcome(m: Messages, d: MailDeliveryView): { tone: Tone; text: string } | null {
  switch (d.status) {
    case 'sent':
      return null;
    case 'pending':
    case 'sending':
      return { tone: 'info', text: '' };
    case 'limited':
      return { tone: 'error', text: m.errors['mail-limit']({ max: MAIL_OUTBOX.perAddressPerDay }) };
    case 'blocked':
      return { tone: 'warn', text: m.errors['mail-unverified']({}) };
    case 'ambiguous':
      return { tone: 'warn', text: m.errors['mail-send-failed']({ kind: 'ambiguous', reason: d.error ?? '' }) };
    case 'failed':
      return { tone: 'error', text: m.errors['mail-send-failed']({ kind: d.errorKind ?? 'definitive', reason: d.error ?? '' }) };
  }
}

/** The label of a kind of e-mail of the outbox (unknown kinds are shown as they come) */
export function outboxKind(m: Messages, kind: string): string {
  const kinds: Record<string, string> = m.areas.admin.mail.outbox.kinds;
  return kinds[kind] ?? kind;
}
