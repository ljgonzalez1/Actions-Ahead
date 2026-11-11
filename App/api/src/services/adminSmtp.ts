import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { Log } from '../bootstrap.ts';
import type { ServerConfig, MailConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import { nowIso, setSettingOnce } from '../db/util.ts';
import type { Database } from '../db/schema.ts';
import { conflict, invalidBody, notFound, unavailable, unprocessable } from './errors.ts';
import { Mailer, type MailMessage, type MailResult } from './mailer.ts';
import { smtpKey, encryptSmtpCredentials, decryptSmtpCredentials } from './smtpCrypto.ts';
export { smtpKey, encryptSmtpCredentials, decryptSmtpCredentials } from './smtpCrypto.ts';

/** All configurable SMTP changes and challenges are serialized by this row across API instances. */
export const SMTP_KEY = 'admin_smtp_v1';
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_TEXT = 20_000;
const silentLog: Log = { info: () => undefined, warn: () => undefined, error: () => undefined };

export interface SmtpView {
  version: number;
  enabled: boolean;
  verified: boolean;
  keyConfigured: boolean;
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  authentication: boolean;
  hasCredentials: boolean;
  from: string;
  fromName: string;
  testRecipient: string | null;
  challengeExpiresAt: string | null;
  attemptsRemaining: number | null;
}

interface Challenge { version: number; recipient: string; hash: string; expiresAt: string; attempts: number }
interface SmtpRecord {
  version: number;
  enabled: boolean;
  verifiedVersion: number | null;
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  authentication: boolean;
  encryptedCredentials: string | null;
  from: string;
  fromName: string;
  challenge: Challenge | null;
}

export interface SaveSmtp {
  version: number;
  enabled: boolean;
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  authentication: boolean;
  username?: string;
  password?: string;
  from: string;
  fromName?: string;
}

const blank = (): SmtpRecord => ({ version: 0, enabled: false, verifiedVersion: null, host: '', port: 587, security: 'starttls', authentication: false, encryptedCredentials: null, from: '', fromName: '', challenge: null });
const digest = (v: string) => createHash('sha256').update(v).digest('hex');
const emailOk = (v: string) => /^[^\s@\u0000-\u001f]+@[^\s@\u0000-\u001f]+\.[^\s@\u0000-\u001f]+$/.test(v) && v.length <= 254;
const printable = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);

function validate(input: SaveSmtp): void {
  if (!Number.isSafeInteger(input.version) || input.version < 0) throw invalidBody('version');
  if (typeof input.enabled !== 'boolean' || typeof input.authentication !== 'boolean') throw invalidBody('enabled/authentication');
  if (!printable(input.host, 253) || !/^(?:[a-zA-Z0-9-]+\.)*[a-zA-Z0-9-]+$/.test(input.host)) throw invalidBody('host');
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw invalidBody('port');
  if (!['starttls', 'tls', 'none'].includes(input.security)) throw invalidBody('security');
  if (input.authentication && input.security === 'none') throw invalidBody('security');
  if (!printable(input.from, 254) || !emailOk(input.from)) throw invalidBody('from');
  if (input.fromName !== undefined && (typeof input.fromName !== 'string' || input.fromName.length > 120 || /[\r\n\u0000-\u001f]/.test(input.fromName))) throw invalidBody('fromName');
  if (input.username !== undefined && (typeof input.username !== 'string' || input.username.length > 255 || /[\r\n\u0000-\u001f]/.test(input.username))) throw invalidBody('username');
  if (input.password !== undefined && (typeof input.password !== 'string' || input.password.length > 1024 || /[\r\n\u0000]/.test(input.password))) throw invalidBody('password');
  if ((input.username?.length ?? 0) > 0 !== ((input.password?.length ?? 0) > 0)) throw invalidBody('credentials');
}

/** Never echo SMTP errors (servers often include addresses, usernames or other private fields). */
function safeDelivery(r: MailResult): MailResult {
  return r.ok ? { ok: true, ...(r.id ? { id: r.id } : {}) } : { ok: false, error: 'smtp-delivery-failed' };
}

export class AdminSmtp {
  private readonly key: Buffer | null;
  private readonly fallback: Mailer;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly db: Db, private readonly cfg: ServerConfig, log: Log, private readonly sender: (cfg: MailConfig) => Mailer = (mail) => new Mailer(mail, silentLog)) {
    this.key = smtpKey(cfg.smtpSettingsKey);
    this.fallback = new Mailer(cfg.mail, log);
  }

  /** Used for the optional legacy .env SMTP, but managed settings ALWAYS override it. */
  get enabled(): boolean { return this.key !== null || this.fallback.enabled; }
  send(message: MailMessage, kind: string): void {
    const task = this.deliver(message, kind).catch(() => ({ ok: false }));
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task));
  }
  async settle(): Promise<void> { while (this.pending.size) await Promise.allSettled([...this.pending]); }

  private requireKey(): Buffer {
    if (!this.key) throw unavailable('server-error', 'Set SMTP_SETTINGS_KEY (64 hex characters) on every API instance before configuring SMTP');
    return this.key;
  }
  private async seed(): Promise<void> {
    await setSettingOnce(this.db.kysely, this.db.dialect, SMTP_KEY, JSON.stringify(blank()));
  }
  private async locked(trx: Transaction<Database>): Promise<SmtpRecord> {
    const row = await trx.selectFrom('app_settings').select('value').where('key', '=', SMTP_KEY).forUpdate().executeTakeFirstOrThrow();
    return JSON.parse(row.value) as SmtpRecord;
  }
  private async write(trx: Transaction<Database>, record: SmtpRecord): Promise<void> {
    await trx.updateTable('app_settings').set({ value: JSON.stringify(record), updated_at: nowIso() }).where('key', '=', SMTP_KEY).execute();
  }
  private view(s: SmtpRecord): SmtpView {
    return { version: s.version, enabled: s.enabled, verified: s.version > 0 && s.verifiedVersion === s.version,
      host: s.host, port: s.port, security: s.security, authentication: s.authentication, hasCredentials: !!s.encryptedCredentials, keyConfigured: !!this.key,
      from: s.from, fromName: s.fromName, testRecipient: s.challenge?.recipient ?? null,
      challengeExpiresAt: s.challenge?.expiresAt ?? null,
      attemptsRemaining: s.challenge ? Math.max(0, MAX_ATTEMPTS - s.challenge.attempts) : null };
  }
  /** Fresh database read: the login screen and password reset may not advertise an unverified mail setup. */
  async ready(): Promise<boolean> {
    const row = await this.db.kysely.selectFrom('app_settings').select('value').where('key', '=', SMTP_KEY).executeTakeFirst();
    if (!row) return this.fallback.enabled;
    const s = JSON.parse(row.value) as SmtpRecord;
    return !!this.key && s.enabled && s.version > 0 && s.verifiedVersion === s.version;
  }
  async status(): Promise<SmtpView> {
    const row = await this.db.kysely.selectFrom('app_settings').select('value').where('key', '=', SMTP_KEY).executeTakeFirst();
    return this.view(row ? JSON.parse(row.value) as SmtpRecord : blank());
  }
  async save(input: SaveSmtp): Promise<SmtpView> {
    const key = this.requireKey();
    validate(input);
    await this.seed();
    return this.db.kysely.transaction().execute(async (trx) => {
      const old = await this.locked(trx);
      if (old.version !== input.version) throw conflict('state-conflict', 'SMTP settings changed on another device; reload before saving');
      let encryptedCredentials: string | null = null;
      if (input.authentication) {
        const hasNew = !!input.username && !!input.password;
        if (!hasNew && !old.authentication) throw invalidBody('credentials');
        encryptedCredentials = hasNew ? encryptSmtpCredentials(key, { username: input.username!, password: input.password! }) : old.encryptedCredentials;
        if (!encryptedCredentials) throw invalidBody('credentials');
      }
      // Saving unchanged settings must not revoke a previously verified configuration.
      const unchanged = !input.username && !input.password && old.enabled === input.enabled && old.host === input.host.trim()
        && old.port === input.port && old.security === input.security && old.authentication === input.authentication
        && old.encryptedCredentials === encryptedCredentials && old.from === input.from.trim().toLowerCase()
        && old.fromName === (input.fromName?.trim() ?? '');
      if (unchanged) return this.view(old);
      const next: SmtpRecord = { version: old.version + 1, enabled: input.enabled, verifiedVersion: null,
        host: input.host.trim(), port: input.port, security: input.security, authentication: input.authentication,
        encryptedCredentials, from: input.from.trim().toLowerCase(), fromName: input.fromName?.trim() ?? '', challenge: null };
      await this.write(trx, next);
      return this.view(next);
    });
  }

  private mailConfig(record: SmtpRecord): MailConfig {
    const cred = record.encryptedCredentials ? decryptSmtpCredentials(this.requireKey(), record.encryptedCredentials) : null;
    return { host: record.host, port: record.port, security: record.security, username: cred?.username ?? '', password: cred?.password ?? '',
      from: record.from, fromName: record.fromName || null, adminEmail: this.cfg.mail?.adminEmail ?? null };
  }

  /** Managed SMTP gates ALL automated account mail. The verification and row lock fence changes across instances. */
  async deliver(message: MailMessage, kind: string): Promise<MailResult> {
    const existing = await this.db.kysely.selectFrom('app_settings').select('key').where('key', '=', SMTP_KEY).executeTakeFirst();
    if (!existing) return this.fallback.deliver(message, kind);
    return this.db.kysely.transaction().execute(async (trx) => {
      const s = await this.locked(trx);
      if (!s.enabled || s.verifiedVersion !== s.version || !this.key) return { ok: false, error: 'smtp-not-verified' };
      return safeDelivery(await this.sender(this.mailConfig(s)).deliver(message, kind, 0));
    });
  }

  /** Sends a real one-time code; saving is not verification. Testing works even when disabled. */
  async requestTest(recipient: string): Promise<{ requested: true; expiresAt: string }> {
    this.requireKey();
    if (!emailOk(recipient)) throw invalidBody('recipient');
    await this.seed();
    return this.db.kysely.transaction().execute(async (trx) => {
      const s = await this.locked(trx);
      if (!s.version) throw unprocessable('invalid-body', 'Save SMTP settings before testing');
      const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
      const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
      const salt = randomBytes(20).toString('base64url');
      const hash = `${salt}.${createHmac('sha256', this.requireKey()).update(`${s.version}:${recipient.toLowerCase()}:${salt}:${code}`).digest('hex')}`;
      const mail = this.sender(this.mailConfig(s));
      const result = safeDelivery(await mail.deliver({ to: recipient.toLowerCase(), subject: 'Action Plan · SMTP verification', text: `SMTP verification code: ${code}\nExpires in 10 minutes.`, html: `<p>SMTP verification code: <strong>${code}</strong></p><p>Expires in 10 minutes.</p>` }, 'smtp-verification', 0));
      if (!result.ok) throw unavailable('server-error', 'SMTP test delivery failed; review host, TLS, authentication and sender settings');
      s.challenge = { version: s.version, recipient: recipient.toLowerCase(), hash, expiresAt, attempts: 0 };
      await this.write(trx, s);
      return { requested: true as const, expiresAt };
    });
  }
  async confirmTest(code: string, version: number): Promise<SmtpView> {
    this.requireKey();
    if (!/^\d{8}$/.test(code) || !Number.isSafeInteger(version)) throw invalidBody('code/version');
    await this.seed();
    const result = await this.db.kysely.transaction().execute(async (trx) => {
      const s = await this.locked(trx);
      const c = s.challenge;
      if (!c || c.version !== version || s.version !== version) throw conflict('state-conflict', 'SMTP configuration changed or no verification is pending');
      if (c.attempts >= MAX_ATTEMPTS || Date.parse(c.expiresAt) <= Date.now()) {
        s.challenge = null;
        await this.write(trx, s);
        return { accepted: false as const, reason: 'Verification expired or exhausted; send a new test' };
      }
      const [salt, expected] = c.hash.split('.');
      const actual = createHmac('sha256', this.requireKey()).update(`${version}:${c.recipient}:${salt}:${code}`).digest('hex');
      const a = Buffer.from(expected ?? '', 'hex');
      const b = Buffer.from(actual, 'hex');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        s.challenge = { ...c, attempts: c.attempts + 1 };
        await this.write(trx, s);
        return { accepted: false as const, reason: 'Incorrect verification code' };
      }
      s.verifiedVersion = s.version;
      s.challenge = null;
      await this.write(trx, s);
      return { accepted: true as const, view: this.view(s) };
    });
    if (!result.accepted) throw unprocessable('invalid-body', result.reason);
    return result.view;
  }

  /** Admin sends at most once per client-generated key, including concurrent/repeated HTTP requests. */
  async sendAdminMessage(input: { requestId: string; userId: number; recipientEmail: string; subject: string; text: string }, adminId: number): Promise<{ status: string; requestId: string }> {
    if (!/^[a-zA-Z0-9_-]{16,64}$/.test(input.requestId)) throw invalidBody('requestId');
    if (!Number.isSafeInteger(input.userId) || input.userId <= 0) throw invalidBody('userId');
    if (!emailOk(input.recipientEmail)) throw invalidBody('recipientEmail');
    if (!printable(input.subject, 200) || !printable(input.text, MAX_TEXT)) throw invalidBody('subject/text');
    this.requireKey();
    await this.seed();
    const hash = digest(JSON.stringify([adminId, input.userId, input.recipientEmail.toLowerCase(), input.subject, input.text]));
    const prepared = await this.db.kysely.transaction().execute(async (trx) => {
      const s = await this.locked(trx);
      const old = await trx.selectFrom('admin_mail_deliveries').selectAll().where('request_id', '=', input.requestId).executeTakeFirst();
      if (old) {
        if (old.payload_hash !== hash || old.admin_id !== adminId) throw conflict('state-conflict', 'This message key belongs to a different request');
        return { duplicate: true as const, status: old.status };
      }
      if (!s.enabled || s.verifiedVersion !== s.version || !this.key) throw unprocessable('invalid-body', 'Enable and verify SMTP before sending user messages');
      const user = await trx.selectFrom('users').select(['id', 'email', 'role', 'status']).where('id', '=', input.userId).executeTakeFirst();
      if (!user || user.role !== 'user' || user.status !== 'active') throw notFound('user-not-found');
      if (!user.email || !emailOk(user.email)) throw unprocessable('invalid-body', 'The user has no valid e-mail address');
      if (user.email.toLowerCase() !== input.recipientEmail.toLowerCase()) throw conflict('state-conflict', 'Recipient email changed since preview; reload the user list before sending');
      await trx.insertInto('admin_mail_deliveries').values({ request_id: input.requestId, payload_hash: hash, admin_id: adminId, user_id: user.id,
        config_version: s.version, status: 'sending', created_at: nowIso(), updated_at: nowIso() }).execute();
      return { duplicate: false as const, recipient: user.email, version: s.version };
    });
    if (prepared.duplicate) return { requestId: input.requestId, status: prepared.status };
    let status = 'delivery-unknown';
    try {
      const result = await this.db.kysely.transaction().execute(async (trx) => {
        const s = await this.locked(trx);
        if (!s.enabled || s.verifiedVersion !== s.version || !this.key || s.version !== prepared.version) return { ok: false, error: 'changed' };
        const escaped = input.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
        return safeDelivery(await this.sender(this.mailConfig(s)).deliver({ to: prepared.recipient, subject: input.subject, text: input.text, html: `<p>${escaped}</p>` }, 'admin-message', 0));
      });
      status = result.ok ? 'sent' : result.error === 'changed' ? 'configuration-changed' : 'delivery-unknown';
    } catch { status = 'delivery-unknown'; }
    await this.db.kysely.updateTable('admin_mail_deliveries').set({ status, updated_at: nowIso() }).where('request_id', '=', input.requestId).execute();
    // An unknown SMTP outcome must never automatically resend, because the server may have accepted the DATA.
    return { requestId: input.requestId, status };
  }
}
