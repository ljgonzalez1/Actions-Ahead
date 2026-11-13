import { MAIL, PROFILE_POLICY, type LocaleCode } from '@plan/config';
import type { AdminMailSettings, AdminMailStatus } from '@plan/core';
import { accountMessages } from '@plan/i18n';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Log } from '../bootstrap.ts';
import type { MailConfig, ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import { getSetting, nowIso, sameSecret, setSettingOnce, type Q } from '../db/util.ts';
import { badRequest, conflict, invalidBody, tooMany, unavailable } from './errors.ts';
import { Mailer, type MailMessage, type MailResult } from './mailer.ts';

const SETTINGS = 'smtp_settings_v1';
const VERIFICATION_MS = 15 * 60_000;
const NEW_CODE_DELAY_MS = 30_000;
const CODE_ATTEMPTS = 5;
const LOOPBACK = ['localhost', '127.0.0.1', '::1'];

interface Challenge {
  id: string;
  actor: number;
  digest: string;
  issuedAt: number;
  remaining: number;
  delivered: boolean;
}

interface SavedSettings {
  revision: string;
  settings: AdminMailSettings;
  credentials: string | null;
  verifiedAt: string | null;
  challenge: Challenge | null;
}

interface Credentials {
  username: string;
  password: string;
}

function transportContext(revision: string, settings: AdminMailSettings): Buffer {
  return Buffer.from(JSON.stringify([SETTINGS, revision, settings.host, settings.port, settings.security, settings.from, settings.fromName, settings.authenticate]));
}

export function mailAddress(value: unknown, field: string): string {
  const address = typeof value === 'string' ? value.trim() : '';
  if (address.length > PROFILE_POLICY.emailMax || !PROFILE_POLICY.emailPattern.test(address)) throw invalidBody(field);
  return address;
}

function readSettings(body: Record<string, unknown>): AdminMailSettings {
  const host = typeof body['host'] === 'string' ? body['host'].trim().toLowerCase() : '';
  const port = body['port'];
  const security = body['security'];
  const enabled = body['enabled'];
  const authenticate = body['authenticate'];
  const fromName = typeof body['fromName'] === 'string' ? body['fromName'].trim() : '';
  if (!host || host.length > 253 || (host !== '::1' && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host))) throw invalidBody('host');
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw invalidBody('port');
  if (security !== 'starttls' && security !== 'tls' && (security !== 'none' || !LOOPBACK.includes(host))) throw invalidBody('security');
  if (typeof enabled !== 'boolean' || typeof authenticate !== 'boolean') throw invalidBody('enabled');
  if (fromName.length > MAIL.subjectMax || /[\u0000-\u001f\u007f]/.test(fromName)) throw invalidBody('fromName');
  return { enabled, host, port, security, authenticate, from: mailAddress(body['from'], 'from'), fromName: fromName || null };
}

/** PostgreSQL holds the current revision and verification attempt across API replicas. */
export class SmtpSettings {
  private readonly key: Buffer | null;
  private cached: { revision: string; mailer: Mailer } | null = null;

  constructor(private readonly db: Db, cfg: ServerConfig, private readonly log: Log) {
    this.key = cfg.smtpSettingsKey ? Buffer.from(cfg.smtpSettingsKey, 'hex') : null;
  }

  private requireKey(): Buffer {
    if (!this.key) throw unavailable('feature-disabled', 'Configure SMTP_SETTINGS_KEY on the server before configuring mail');
    return this.key;
  }

  private seal(credentials: Credentials, revision: string, settings: AdminMailSettings): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.requireKey(), nonce);
    cipher.setAAD(transportContext(revision, settings));
    const body = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url');
  }

  private unseal(saved: SavedSettings): Credentials | null {
    if (!saved.settings.authenticate) return null;
    try {
      if (!saved.credentials) throw new Error();
      const body = Buffer.from(saved.credentials, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', this.requireKey(), body.subarray(0, 12));
      decipher.setAAD(transportContext(saved.revision, saved.settings));
      decipher.setAuthTag(body.subarray(12, 28));
      const value = JSON.parse(Buffer.concat([decipher.update(body.subarray(28)), decipher.final()]).toString('utf8')) as Credentials;
      if (typeof value.username !== 'string' || typeof value.password !== 'string') throw new Error();
      return value;
    } catch {
      throw unavailable('feature-disabled', 'The SMTP credentials cannot be opened with the configured key');
    }
  }

  private mailer(saved: SavedSettings): Mailer {
    if (this.cached?.revision === saved.revision) return this.cached.mailer;
    const credentials = this.unseal(saved) ?? { username: null, password: null };
    const cfg: MailConfig = { ...saved.settings, ...credentials };
    const mailer = new Mailer(cfg, this.log);
    this.cached = { revision: saved.revision, mailer };
    return mailer;
  }

  private async read(q: Q = this.db.kysely): Promise<SavedSettings | null> {
    const value = await getSetting(q, SETTINGS);
    try {
      const saved = value ? JSON.parse(value) as SavedSettings | null : null;
      if (saved && (!saved.settings || !saved.revision)) throw new Error();
      return saved;
    } catch {
      this.log.warn('Saved SMTP settings could not be read');
      return null;
    }
  }

  private async change<T>(apply: (current: SavedSettings | null) => { next?: SavedSettings; result: T }): Promise<T> {
    this.requireKey();
    await setSettingOnce(this.db.kysely, this.db.dialect, SETTINGS, 'null');
    return this.db.kysely.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('app_settings').select('value').where('key', '=', SETTINGS).forUpdate().executeTakeFirstOrThrow();
      const { next, result } = apply(JSON.parse(row.value) as SavedSettings | null);
      if (next) await trx.updateTable('app_settings').set({ value: JSON.stringify(next), updated_at: nowIso() }).where('key', '=', SETTINGS).execute();
      return result;
    });
  }

  private view(saved: SavedSettings | null): AdminMailStatus {
    return { canConfigure: !!this.key, revision: saved?.revision ?? null, settings: saved?.settings ?? null, verifiedAt: this.key ? saved?.verifiedAt ?? null : null };
  }

  async status(): Promise<AdminMailStatus> {
    const saved = await this.read();
    if (saved && this.key) this.unseal(saved);
    return this.view(saved);
  }

  async save(body: Record<string, unknown>): Promise<AdminMailStatus> {
    const settings = readSettings(body);
    return this.change((current) => {
      if (body['revision'] !== (current?.revision ?? null)) throw conflict('state-conflict', 'The SMTP settings changed. Reload them and try again.');
      const old = current ? this.unseal(current) : null;
      let credentials: Credentials | null = null;
      if (settings.authenticate) {
        const username = typeof body['username'] === 'string' ? body['username'].trim() : '';
        const password = typeof body['password'] === 'string' ? body['password'] : '';
        credentials = { username: username || old?.username || '', password: password || old?.password || '' };
        if (!credentials.username || credentials.username.length > 256 || /[\u0000-\u001f\u007f]/.test(credentials.username)) throw invalidBody('username');
        if (!credentials.password || credentials.password.length > 2048 || /[\r\n\u0000]/.test(credentials.password)) throw invalidBody('password');
        const endpointChanged = current && (current.settings.host !== settings.host || current.settings.port !== settings.port || current.settings.security !== settings.security);
        if (!password && (endpointChanged || (username && old?.username !== username))) throw invalidBody('password');
      }
      const credentialsChanged = credentials?.username !== old?.username || credentials?.password !== old?.password;
      const parametersChanged = !current || !transportContext('', settings).equals(transportContext('', current.settings));
      if (current && !credentialsChanged && !parametersChanged && settings.enabled === current.settings.enabled)
        return { result: this.view(current) };
      const revision = randomUUID();
      const next: SavedSettings = {
        revision, settings,
        credentials: credentials ? this.seal(credentials, revision, settings) : null,
        verifiedAt: credentialsChanged || parametersChanged ? null : current?.verifiedAt ?? null,
        challenge: null,
      };
      return { next, result: this.view(next) };
    });
  }

  private digest(revision: string, attempt: string, code: string): string {
    return createHmac('sha256', this.requireKey()).update(`smtp-code:${revision}:${attempt}:${code}`).digest('hex');
  }

  async sendCode(actor: number, locale: LocaleCode | null, body: Record<string, unknown>): Promise<{ attempt: string }> {
    const to = mailAddress(body['to'], 'to');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const attempt = randomUUID();
    const now = Date.now();
    const saved = await this.change((current) => {
      if (!current || body['revision'] !== current.revision) throw conflict('state-conflict', 'Save or reload the SMTP settings first.');
      const nextAllowed = (current.challenge?.issuedAt ?? 0) + NEW_CODE_DELAY_MS;
      if (now < nextAllowed) throw tooMany(Math.ceil((nextAllowed - now) / 1000));
      const challenge = { id: attempt, actor, digest: this.digest(current.revision, attempt, code), issuedAt: now, remaining: CODE_ATTEMPTS, delivered: false };
      return { next: { ...current, challenge }, result: current };
    });
    const labels = accountMessages(locale).mail;
    const result = await this.mailer(saved).deliver({ to, subject: labels.codeSubject, text: labels.codeEmail(code), html: `<p>${code}</p>` }, 'smtp-verification', 0);
    if (!result.ok) throw unavailable('unavailable', 'The SMTP server did not confirm delivery of the code');
    const recorded = await this.change((current) => {
      if (!current || current.revision !== saved.revision || current.challenge?.id !== attempt) return { result: false };
      return { next: { ...current, challenge: { ...current.challenge, delivered: true } }, result: true };
    });
    if (!recorded) throw conflict('state-conflict', 'The SMTP settings or verification attempt changed while the code was sent.');
    return { attempt };
  }

  async verifyCode(actor: number, body: Record<string, unknown>): Promise<AdminMailStatus> {
    const { code, attempt, revision } = body;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw invalidBody('code');
    const verified = await this.change((current) => {
      const challenge = current?.challenge;
      if (!current || !challenge?.delivered || challenge.actor !== actor || challenge.id !== attempt || current.revision !== revision ||
        challenge.remaining < 1 || Date.now() >= challenge.issuedAt + VERIFICATION_MS) return { result: null };
      if (!sameSecret(challenge.digest, this.digest(current.revision, challenge.id, code)))
        return { next: { ...current, challenge: { ...challenge, remaining: challenge.remaining - 1 } }, result: null };
      const next = { ...current, verifiedAt: nowIso(), challenge: null };
      return { next, result: this.view(next) };
    });
    if (!verified) throw badRequest('invalid-body', 'The verification code is invalid, expired, or already used', { params: { field: 'code' } });
    return verified;
  }

  async enabled(q: Q = this.db.kysely): Promise<boolean> {
    if (!this.key) return false;
    const saved = await this.read(q);
    if (!saved?.settings.enabled || !saved.verifiedAt) return false;
    try {
      this.unseal(saved);
      return true;
    } catch {
      return false;
    }
  }

  async adminEmail(q: Q = this.db.kysely): Promise<string | null> {
    const admin = await q.selectFrom('users').select('email').where('role', '=', 'admin').where('status', '=', 'active').orderBy('id').executeTakeFirst();
    return admin?.email ?? null;
  }

  async deliver(msg: MailMessage, kind: string, revision?: string, retries?: number): Promise<MailResult> {
    const saved = await this.read();
    if (!this.key || !saved?.settings.enabled || !saved.verifiedAt || (revision && revision !== saved.revision))
      return { ok: false, error: 'verified mail is disabled', disabled: true };
    let mailer: Mailer;
    try {
      mailer = this.mailer(saved);
    } catch {
      return { ok: false, error: 'SMTP credentials unavailable', disabled: true };
    }
    return mailer.deliver(msg, kind, retries, async () => {
      const current = await this.read();
      return current?.revision === saved.revision && !!current.verifiedAt && current.settings.enabled;
    });
  }
}
