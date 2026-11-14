import { FALLBACK_LOCALE, HOUR_MS, type LocaleCode } from '@plan/config';
import type { BackupIncident } from '@plan/core';
import { isLocale } from '@plan/i18n';
import { localeSync } from '@plan/i18n/all';
import type { AlertContent } from './alerts.ts';

/* The AdminAlertSender port is implemented by the mail of the services area: services/mail/adminAlerts.ts (OutboxAlertSender) */

/** The e-mail about a stall, in the administrator's language: what is stuck, since when, the last good copy */
export function composeStallMail(incident: BackupIncident, ctx: { locale: string | null; pending: number; intervalMs: number }): AlertContent {
  const locale: LocaleCode = isLocale(ctx.locale) ? ctx.locale : FALLBACK_LOCALE;
  const m = localeSync(locale).m.areas.backup;
  const what = [
    incident.table ? (incident.operation && incident.operation in m.operation ? m.incident.where({ table: incident.table, operation: m.operation[incident.operation as keyof typeof m.operation] }) : m.incident.table({ table: incident.table })) : null,
    incident.record ? m.incident.record({ record: incident.record }) : null,
    incident.column ? m.incident.column({ column: incident.column }) : null,
    m.incident.code[incident.code as keyof typeof m.incident.code] ?? m.incident.code.unknown,
  ]
    .filter((x): x is string => !!x)
    .join(' · ');
  const lines = [
    m.mail.since({ date: incident.startedAt }),
    incident.lastSuccessAt ? m.mail.lastGood({ date: incident.lastSuccessAt }) : m.mail.noGood,
    m.mail.what({ what }),
    m.mail.pending({ n: ctx.pending }),
    m.mail.diagnostic({ id: incident.diagnosticId }),
    '',
    m.mail.action,
    m.mail.next({ h: Math.max(1, Math.round(ctx.intervalMs / HOUR_MS)) }),
  ];
  return { subject: m.mail.subject, text: lines.join('\n') };
}
