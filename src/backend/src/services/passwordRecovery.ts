import { MAIL_SETTINGS, PASSWORD_RECOVERY, PASSWORD_RESET, PROFILE_POLICY } from '@plan/config';
import { emailKey, passwordProblems } from '@plan/core/policy';
import { randomBytes } from 'node:crypto';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import { sha256 } from '../db/util.ts';
import { RateLimiter } from '../http/input.ts';
import { hashPassword, type Accounts } from './accounts.ts';
import type { AccountMail } from './accountMail.ts';
import type { Audit } from './audit.ts';
import { AppError, tooMany, unprocessable } from './errors.ts';
import type { MailOutbox } from './mail/outbox.ts';
import type { MailSettings } from './mail/settings.ts';

/**
 * Password recovery by e-mail (AP2_RECUPERAR_CONTRASENA), following the OWASP «Forgot Password»
 * guidance:
 *
 *  · Available only while sending is enabled AND the current mail settings are verified (and the app
 *    has a public address for the link): the sign-in screen shows the button then, and the endpoints
 *    check it again on every request («feature-disabled» otherwise).
 *  · A request answers the same whether the address belongs to an account or not; only an active
 *    user account gets an e-mail (never the administrator, whose password lives in .env). Limits per
 *    IP address and per account (counted in PostgreSQL, the same on every instance).
 *  · The link carries a random token (32 bytes) in the fragment «#reset=…» of the public address: it
 *    never reaches a server log nor a Referer. Only its SHA-256 is stored, with its expiry; a new
 *    request voids the previous links.
 *  · The token is consumed in the same transaction that changes the password (an UPDATE that only one
 *    of two concurrent confirmations can win). The change closes every session of the account (its
 *    token version grows) and voids its other links.
 */

const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;
const HOUR_MS = 3_600_000;

export const featureDisabled = () => new AppError(404, 'feature-disabled', 'Password recovery is not available');
const resetInvalid = () => new AppError(400, 'reset-invalid', 'The link is not valid any more');

export class PasswordRecovery {
  private readonly requestsByIp = new RateLimiter(HOUR_MS, PASSWORD_RECOVERY.perIpPerHour);
  private readonly confirmsByIp = new RateLimiter(HOUR_MS, PASSWORD_RECOVERY.confirmsPerIpPerHour);
  private cached: { at: number; value: boolean } | null = null;

  constructor(
    private readonly db: Db,
    private readonly accounts: Accounts,
    private readonly settings: MailSettings,
    private readonly mail: AccountMail,
    private readonly outbox: MailOutbox,
    private readonly publicUrl: string | null,
    private readonly log: Log,
    private readonly audit: Audit,
    private readonly now: () => number = Date.now,
  ) {}

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString();
  }

  /** Whether the recovery can be offered now (read fresh unless `cached`: the public configuration) */
  async available(cached = false): Promise<boolean> {
    if (cached && this.cached && Date.now() - this.cached.at < MAIL_SETTINGS.cacheMs) return this.cached.value;
    const value = !!this.publicUrl && (await this.settings.readiness()).ready;
    this.cached = { at: Date.now(), value };
    return value;
  }

  /** «Forgot your password?»: the same answer for every address (the caller replies 202) */
  async request(email: string, ip: string): Promise<void> {
    if (!(await this.available())) throw featureDisabled();
    if (!this.requestsByIp.hit(ip)) throw tooMany(this.requestsByIp.retryAfterS(ip));
    const address = email.normalize('NFC').trim();
    if (!address || address.length > PROFILE_POLICY.emailMax || !PROFILE_POLICY.emailPattern.test(address)) return;
    const u = await this.db.kysely.selectFrom('users').select(['id', 'uid', 'username', 'first_names', 'email', 'locale']).where('email_key', '=', emailKey(address)).where('status', '=', 'active').where('role', '=', 'user').executeTakeFirst();
    if (!u?.email) return;
    const userId = Number(u.id);
    const recent = await this.db.kysely
      .selectFrom('password_resets')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('user_id', '=', userId)
      .where('created_at', '>', this.iso(-HOUR_MS))
      .executeTakeFirst();
    if (Number(recent?.n ?? 0) >= PASSWORD_RESET.maxPerHour) {
      this.log.info(`Password recovery: account #${userId} asked too often (no e-mail sent)`);
      return;
    }
    const token = randomBytes(PASSWORD_RESET.bytes).toString('base64url');
    const to = u.email;
    await this.db.kysely.transaction().execute(async (trx) => {
      // A new link voids the previous ones
      await trx.updateTable('password_resets').set({ used_at: this.iso() }).where('user_id', '=', userId).where('used_at', 'is', null).execute();
      const row = await trx
        .insertInto('password_resets')
        .values({ user_id: userId, token_hash: sha256(token), created_at: this.iso(), expires_at: this.iso(PASSWORD_RESET.ttlMinutes * 60_000), used_at: null })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.mail.passwordReset(trx, { resetId: Number(row.id), token, to, username: u.username, firstNames: u.first_names, locale: u.locale });
    });
    this.outbox.kick();
    await this.audit.log({ id: userId, username: u.username }, 'password-reset-asked', '', ip);
  }

  /** Whether a link can still be used (the reset form asks before showing the fields) */
  async check(token: unknown): Promise<boolean> {
    if (!(await this.available())) throw featureDisabled();
    if (typeof token !== 'string' || !TOKEN.test(token)) return false;
    const r = await this.db.kysely.selectFrom('password_resets').select('id').where('token_hash', '=', sha256(token)).where('used_at', 'is', null).where('expires_at', '>', this.iso()).executeTakeFirst();
    return !!r;
  }

  /** The new password: the token is consumed with the change, once (every session of the account ends) */
  async confirm(token: unknown, password: unknown, ip: string): Promise<void> {
    if (!(await this.available())) throw featureDisabled();
    if (!this.confirmsByIp.hit(ip)) throw tooMany(this.confirmsByIp.retryAfterS(ip));
    if (typeof token !== 'string' || !TOKEN.test(token)) throw resetInvalid();
    if (typeof password !== 'string' || passwordProblems(password).length)
      throw unprocessable('password-policy', 'The password does not follow the rules', { params: { rules: typeof password === 'string' ? passwordProblems(password).join(',') : 'minLength' } });
    const hash = await hashPassword(password);
    const changed = await this.db.kysely.transaction().execute(async (trx) => {
      const taken = await trx.updateTable('password_resets').set({ used_at: this.iso() }).where('token_hash', '=', sha256(token)).where('used_at', 'is', null).where('expires_at', '>', this.iso()).returning(['user_id']).executeTakeFirst();
      if (!taken) return null;
      const userId = Number(taken.user_id);
      const u = await trx.selectFrom('users').select(['id', 'username', 'token_version', 'status', 'role']).where('id', '=', userId).forUpdate().executeTakeFirst();
      if (!u || u.status !== 'active' || u.role !== 'user') return null;
      await trx
        .updateTable('users')
        .set({ password_hash: hash, token_version: Number(u.token_version) + 1, updated_at: this.iso() })
        .where('id', '=', userId)
        .execute();
      await trx.updateTable('password_resets').set({ used_at: this.iso() }).where('user_id', '=', userId).where('used_at', 'is', null).execute();
      return { id: userId, username: u.username };
    });
    if (!changed) throw resetInvalid();
    this.accounts.forget(changed.id);
    await this.audit.log(changed, 'password-reset', '', ip);
  }
}
