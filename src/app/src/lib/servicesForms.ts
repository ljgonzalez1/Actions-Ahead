import { ADMIN_MESSAGE, MAIL_SETTINGS, PROFILE_POLICY } from '@plan/config';
import type { AdminMessageRequest, AdminProfileRequest, MailSecurity, MailSettingsSaveRequest, MailSettingsView, StorageDeletionEntry, StoragePurgePreview } from '@plan/core';
import { cleanProfileText, profileProblems, type ProfileProblems } from '@plan/core/policy';
import { cleanLine, cleanPassword, cleanText } from './sanitize.ts';

/**
 * The forms of the v0.8.3 services, without React: what the administrator types becomes the request
 * the API receives, cleaned and checked with the same rules the server applies (the server checks
 * again). Pure functions: the panels use them and the tests read them as tables.
 */

/* ───────────── Mail settings (AP2_CORREO_PANEL) ───────────── */

export const MAIL_SECURITIES: readonly MailSecurity[] = ['starttls', 'tls', 'none'];

/** What happens to the stored SMTP password when saving */
export type PasswordMode = 'keep' | 'replace' | 'remove';

export interface MailForm {
  enabled: boolean;
  host: string;
  port: string;
  security: MailSecurity;
  authUser: string;
  passwordMode: PasswordMode;
  password: string;
  fromAddress: string;
  fromName: string;
}

export type MailField = 'host' | 'port' | 'security' | 'authUser' | 'password' | 'fromAddress' | 'fromName';
/** required · format · range (port) · plain (no TLS outside this machine) · length */
export type MailProblem = 'required' | 'format' | 'range' | 'plain' | 'length';
export type MailProblems = Partial<Record<MailField, MailProblem>>;

/** A host name or an IPv4/IPv6 address (the server checks it again) */
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$|^\[?[0-9a-f:]+\]?$/;
const PORT_MAX = 65_535;

export function mailFormOf(v: MailSettingsView): MailForm {
  return { enabled: v.enabled, host: v.host, port: String(v.port), security: v.security, authUser: v.authUser, passwordMode: 'keep', password: '', fromAddress: v.fromAddress, fromName: v.fromName };
}

/** SMTP2Go: the defaults of the server (any compatible one can be written instead) */
export function withSmtp2GoDefaults(f: MailForm): MailForm {
  return { ...f, host: MAIL_SETTINGS.defaults.host, port: String(MAIL_SETTINGS.defaults.port), security: MAIL_SETTINGS.defaults.security };
}

const cleanHost = (v: string): string => cleanLine(v, MAIL_SETTINGS.hostMax + 1).toLowerCase();
/** A sender name goes into a header: one line, without quotes nor angle brackets */
const cleanFromName = (v: string): string => cleanLine(v.replace(/["<>]/g, ' '), MAIL_SETTINGS.fromNameMax + 1);

/** The problems of the form (an empty object: it can be saved) */
export function mailProblems(f: MailForm, passwordSet: boolean): MailProblems {
  const out: MailProblems = {};
  const host = cleanHost(f.host);
  if (!host) out.host = 'required';
  else if (host.length > MAIL_SETTINGS.hostMax || !HOST.test(host)) out.host = 'format';
  const port = Number(f.port.trim());
  if (!f.port.trim()) out.port = 'required';
  else if (!/^\d+$/.test(f.port.trim()) || !Number.isInteger(port) || port < 1 || port > PORT_MAX) out.port = 'range';
  if (!MAIL_SECURITIES.includes(f.security)) out.security = 'format';
  // The password would travel unencrypted: only towards a relay on this same machine
  else if (f.security === 'none' && host && !MAIL_SETTINGS.plainHosts.includes(host.replace(/^\[|\]$/g, ''))) out.security = 'plain';
  const user = cleanLine(f.authUser, MAIL_SETTINGS.userMax + 1);
  if (user.length > MAIL_SETTINGS.userMax) out.authUser = 'length';
  const password = cleanPassword(f.password, MAIL_SETTINGS.passwordMax + 1);
  if (password.length > MAIL_SETTINGS.passwordMax) out.password = 'length';
  else if (f.passwordMode === 'replace' && !password && passwordSet) out.password = 'required';
  else if (user && !passwordSet && !password && f.passwordMode !== 'remove') out.password = 'required';
  const from = cleanProfileText(f.fromAddress);
  if (!from) out.fromAddress = 'required';
  else if (from.length > PROFILE_POLICY.emailMax || !PROFILE_POLICY.emailPattern.test(from)) out.fromAddress = 'format';
  if (cleanFromName(f.fromName).length > MAIL_SETTINGS.fromNameMax) out.fromName = 'length';
  return out;
}

/** The request of «Save» (null while the form has problems) */
export function mailRequestOf(f: MailForm, view: Pick<MailSettingsView, 'version' | 'passwordSet'>): MailSettingsSaveRequest | null {
  if (Object.keys(mailProblems(f, view.passwordSet)).length) return null;
  const req: MailSettingsSaveRequest = {
    version: view.version,
    enabled: f.enabled,
    host: cleanHost(f.host),
    port: Number(f.port.trim()),
    security: f.security,
    authUser: cleanLine(f.authUser, MAIL_SETTINGS.userMax),
    fromAddress: cleanProfileText(f.fromAddress),
    fromName: cleanFromName(f.fromName),
  };
  const password = cleanPassword(f.password, MAIL_SETTINGS.passwordMax);
  // Absent: the stored one stays · '': removed · text: the new one
  if (f.passwordMode === 'remove') req.password = '';
  else if (password && (f.passwordMode === 'replace' || !view.passwordSet)) req.password = password;
  return req;
}

/** The form differs from what is saved (a test always uses the saved settings) */
export function mailFormDirty(f: MailForm, v: MailSettingsView): boolean {
  const saved = mailFormOf(v);
  return (
    f.enabled !== saved.enabled ||
    cleanHost(f.host) !== saved.host ||
    f.port.trim() !== saved.port ||
    f.security !== saved.security ||
    cleanLine(f.authUser, MAIL_SETTINGS.userMax) !== saved.authUser ||
    cleanProfileText(f.fromAddress) !== saved.fromAddress ||
    cleanFromName(f.fromName) !== saved.fromName ||
    f.passwordMode === 'remove' ||
    (f.passwordMode === 'replace' && f.password !== '') ||
    (!v.passwordSet && f.password !== '')
  );
}

/** A sender that does not look like a no-reply address gets a warning (replies would reach it) */
export function senderHintOf(address: string): 'ok' | 'not-no-reply' | 'missing' {
  const a = cleanProfileText(address);
  if (!a || !a.includes('@')) return 'missing';
  const local = a.slice(0, a.lastIndexOf('@'));
  return /^(no[-._]?reply|do[-._]?not[-._]?reply|donotreply|noreply)([-._+].*)?$/i.test(local) ? 'ok' : 'not-no-reply';
}

/** The address of a test, or null when it is not one */
export function testAddressOf(v: string): string | null {
  const a = cleanProfileText(v);
  return a && a.length <= PROFILE_POLICY.emailMax && PROFILE_POLICY.emailPattern.test(a) ? a : null;
}

/** The code typed (digits only: spaces and dashes of a pasted code are dropped) */
export function codeOf(v: string, digits: number = MAIL_SETTINGS.code.digits): string | null {
  const c = v.replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${digits}}$`).test(c) ? c : null;
}

/* ───────────── Messages to a user (AP2_CORREO_MENSAJES) ───────────── */

export interface MessageForm {
  userId: number | null;
  subject: string;
  body: string;
}

/** The request of «Preview» (null: something is missing or too long) */
export function messageRequestOf(f: MessageForm): AdminMessageRequest | null {
  const subject = cleanLine(f.subject, ADMIN_MESSAGE.subjectMax + 1);
  const body = cleanText(f.body, ADMIN_MESSAGE.bodyMax + 1);
  if (f.userId === null || !Number.isInteger(f.userId) || f.userId <= 0) return null;
  if (!subject || subject.length > ADMIN_MESSAGE.subjectMax || !body || body.length > ADMIN_MESSAGE.bodyMax) return null;
  return { userId: f.userId, subject, body };
}

/** Whether the preview still matches what is written (any edit asks for a new preview) */
export function sameMessage(a: AdminMessageRequest | null, b: AdminMessageRequest | null): boolean {
  return !!a && !!b && a.userId === b.userId && a.subject === b.subject && a.body === b.body;
}

/* ───────────── The administrator's profile (AP2_ADMIN_PERFIL) ───────────── */

export interface AdminProfileForm {
  firstNames: string;
  lastNames: string;
  phone: string;
  email: string;
}

/** The rules of a profile, but every field may stay empty (the administrator has no birth date) */
export function adminProfileProblems(f: AdminProfileForm): ProfileProblems {
  const clean = { firstNames: cleanProfileText(f.firstNames), lastNames: cleanProfileText(f.lastNames), birthDate: '', phone: cleanProfileText(f.phone), email: cleanProfileText(f.email) };
  const problems = profileProblems(clean);
  const out: ProfileProblems = {};
  for (const k of ['firstNames', 'lastNames', 'phone', 'email'] as const) if (clean[k] && problems[k]) out[k] = problems[k];
  return out;
}

export function adminProfileRequestOf(f: AdminProfileForm): AdminProfileRequest | null {
  if (Object.keys(adminProfileProblems(f)).length) return null;
  return { firstNames: cleanProfileText(f.firstNames), lastNames: cleanProfileText(f.lastNames), phone: cleanProfileText(f.phone), email: cleanProfileText(f.email) };
}

/* ───────────── Storage purge (AP2_S3_RECORTAR) ───────────── */

/** A preview can be confirmed until it expires (the server checks it again) */
export function previewExpired(p: Pick<StoragePurgePreview, 'expiresAt'>, nowMs: number): boolean {
  const at = Date.parse(p.expiresAt);
  return !Number.isFinite(at) || nowMs >= at;
}

/** Candidates grouped by why they are candidates (count and bytes), in a fixed order */
export function purgeGroups(p: Pick<StoragePurgePreview, 'candidates'>): Array<{ reason: 'unreferenced' | 'incomplete' | 'stray'; count: number; bytes: number }> {
  const order = ['unreferenced', 'incomplete', 'stray'] as const;
  return order
    .map((reason) => {
      const list = p.candidates.filter((c) => c.reason === reason);
      return { reason, count: list.length, bytes: list.reduce((n, c) => n + c.sizeBytes, 0) };
    })
    .filter((g) => g.count > 0);
}

/** Deletions that «Retry pending» would try again */
export const retryableDeletions = (entries: readonly StorageDeletionEntry[]): number => entries.filter((e) => e.status === 'pending' || e.status === 'failed').length;
