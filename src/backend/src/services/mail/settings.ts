import { MAIL_SETTINGS, PROFILE_POLICY } from '@plan/config';
import type { MailSecurity, MailSettingsView, MailStatus } from '@plan/core';
import { randomBytes, randomInt } from 'node:crypto';
import type { Selectable, Transaction } from 'kysely';
import type { Log } from '../../bootstrap.ts';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';
import { sameSecret, sha256, toBool, type Q } from '../../db/util.ts';
import type { Actor, Audit } from '../audit.ts';
import { AppError, tooMany } from '../errors.ts';
import type { SmtpConfig } from '../mailer.ts';
import { SecretUnreadable, type SecretBox } from './secrets.ts';

/**
 * The mail settings of the administration (AP2_CORREO_PANEL, AP2_CORREO_VERIFICAR): the only way to
 * configure e-mail in v0.8.1. One row (id 1) in PostgreSQL:
 *
 *  · `revision` counts the changes of the SMTP and sender data; `version` counts every save (the panel
 *    sends it back: a save made elsewhere meanwhile is refused with «mail-conflict»).
 *  · The password is encrypted (secrets.ts) and never leaves the server: the panel only learns
 *    whether one is stored.
 *  · «Save» and «Test» are separate. A test sends a random code (only its hash is kept) to an address
 *    the administrator types, bound to the revision tested; entering it verifies that revision. Any
 *    change of the SMTP or sender data starts a new revision: the verification no longer applies and
 *    the codes sent before are void. Codes expire, have a limited number of tries and are used once.
 *  · E-mails to users and applicants need sending enabled AND the current revision verified (and the
 *    password readable with this server's key); the test itself is allowed meanwhile.
 */

type Row = Selectable<Database['mail_settings']>;

const SINGLE_ROW = 1;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const SECURITIES: readonly MailSecurity[] = ['none', 'starttls', 'tls'];
const ATTEMPT_ID = /^[0-9a-f]{24}$/;
const NO_REPLY = /^(no-?reply|do-?not-?reply|noreply)([+._-].*)?@/i;

export const mailInvalid = (field: string) => new AppError(422, 'mail-invalid', `The mail setting «${field}» is not valid`, { params: { field } });
const mailSecrets = () => new AppError(503, 'mail-secrets', 'There is no key to protect the SMTP password, or the stored one cannot be read with it');

/** What the e-mails to users may do now, and with which settings */
export interface MailReadiness {
  status: MailStatus;
  revision: number;
  ready: boolean;
}

export interface MailTestAttempt {
  attemptId: string;
  code: string;
  to: string;
  revision: number;
  expiresAt: string;
}

function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max + 1);
}

/** A name of the sender that cannot break a header */
const cleanFromName = (v: unknown): string =>
  cleanText(v, MAIL_SETTINGS.fromNameMax)
    .replace(/["<>\\]/g, '')
    .trim()
    .slice(0, MAIL_SETTINGS.fromNameMax);

export const isEmail = (v: string): boolean => v.length <= PROFILE_POLICY.emailMax && PROFILE_POLICY.emailPattern.test(v);

export class MailSettings {
  constructor(
    private readonly db: Db,
    private readonly box: SecretBox,
    private readonly log: Log,
    private readonly audit: Audit,
    private readonly now: () => number = Date.now,
  ) {}

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString();
  }

  /** The row (created with the SMTP2Go defaults the first time) */
  async row(q: Q = this.db.kysely, lock = false): Promise<Row> {
    let r =
      lock && 'isTransaction' in q && q.isTransaction
        ? await (q as Transaction<Database>).selectFrom('mail_settings').selectAll().where('id', '=', SINGLE_ROW).forUpdate().executeTakeFirst()
        : await q.selectFrom('mail_settings').selectAll().where('id', '=', SINGLE_ROW).executeTakeFirst();
    if (!r) {
      const d = MAIL_SETTINGS.defaults;
      await q
        .insertInto('mail_settings')
        .values({
          id: SINGLE_ROW,
          enabled: false,
          host: d.host,
          port: d.port,
          security: d.security,
          auth_user: '',
          auth_password_enc: null,
          from_address: '',
          from_name: '',
          revision: 1,
          version: 1,
          verified_revision: null,
          verified_at: null,
          verified_to: null,
          updated_by: null,
          updated_at: this.iso(),
        })
        .onConflict((oc) => oc.column('id').doNothing())
        .execute();
      r =
        lock && 'isTransaction' in q && q.isTransaction
          ? await (q as Transaction<Database>).selectFrom('mail_settings').selectAll().where('id', '=', SINGLE_ROW).forUpdate().executeTakeFirst()
          : await q.selectFrom('mail_settings').selectAll().where('id', '=', SINGLE_ROW).executeTakeFirst();
    }
    if (!r) throw new Error('The mail settings could not be created');
    return r;
  }

  get secretsAvailable(): boolean {
    return this.box.available;
  }

  statusOf(r: Row): MailStatus {
    if (!toBool(r.enabled)) return 'disabled';
    if (r.auth_password_enc && !this.box.canOpen(r.auth_password_enc)) return 'locked';
    if (r.verified_revision === null || Number(r.verified_revision) !== Number(r.revision)) return 'unverified';
    return 'ready';
  }

  async readiness(q: Q = this.db.kysely): Promise<MailReadiness> {
    const r = await this.row(q);
    const status = this.statusOf(r);
    return { status, revision: Number(r.revision), ready: status === 'ready' };
  }

  /** The SMTP settings of a row, with the password decrypted (throws mail-secrets when it cannot be) */
  smtpOf(r: Row): SmtpConfig {
    let password = '';
    if (r.auth_password_enc) {
      try {
        password = this.box.open(r.auth_password_enc);
      } catch (e) {
        if (e instanceof SecretUnreadable || !this.box.available) throw mailSecrets();
        throw e;
      }
    }
    return { host: r.host, port: Number(r.port), security: r.security as MailSecurity, username: r.auth_user, password, from: r.from_address, fromName: r.from_name || null };
  }

  async view(): Promise<MailSettingsView> {
    const r = await this.row();
    const open = await this.db.kysely
      .selectFrom('mail_tests')
      .selectAll()
      .where('revision', '=', Number(r.revision))
      .where('consumed_at', 'is', null)
      .where('voided_at', 'is', null)
      .where('expires_at', '>', this.iso())
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    const verified = r.verified_revision !== null && Number(r.verified_revision) === Number(r.revision);
    return {
      enabled: toBool(r.enabled),
      host: r.host,
      port: Number(r.port),
      security: r.security as MailSecurity,
      authUser: r.auth_user,
      passwordSet: !!r.auth_password_enc,
      fromAddress: r.from_address,
      fromName: r.from_name,
      revision: Number(r.revision),
      version: Number(r.version),
      updatedAt: r.updated_at,
      status: this.statusOf(r),
      verified,
      verifiedAt: verified ? r.verified_at : null,
      verifiedTo: verified ? r.verified_to : null,
      secretsKey: this.box.available,
      senderHint: !r.from_address ? 'missing' : NO_REPLY.test(r.from_address) ? 'ok' : 'not-no-reply',
      pendingTest: open ? { attemptId: open.attempt_id, to: open.to_address, expiresAt: open.expires_at, attemptsLeft: Math.max(0, MAIL_SETTINGS.code.attemptsMax - Number(open.attempts)) } : null,
    };
  }

  /** «Save» (AP2_CORREO_PANEL): validated; a change of the SMTP or sender data starts a new revision */
  async save(admin: Actor, body: Record<string, unknown>, ip: string): Promise<MailSettingsView> {
    const version = body['version'];
    if (typeof version !== 'number' || !Number.isInteger(version)) throw mailInvalid('version');
    if (typeof body['enabled'] !== 'boolean') throw mailInvalid('enabled');
    const enabled = body['enabled'];
    const host = cleanText(body['host'], MAIL_SETTINGS.hostMax).toLowerCase();
    if (!host || host.length > MAIL_SETTINGS.hostMax || !(HOST.test(host) || IPV4.test(host) || host === '::1')) throw mailInvalid('host');
    const port = body['port'];
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) throw mailInvalid('port');
    const security = body['security'];
    if (typeof security !== 'string' || !(SECURITIES as readonly string[]).includes(security)) throw mailInvalid('security');
    // The password travels in clear without TLS: only to a relay on this machine
    if (security === 'none' && !MAIL_SETTINGS.plainHosts.includes(host)) throw mailInvalid('security');
    const authUser = cleanText(body['authUser'], MAIL_SETTINGS.userMax);
    if (authUser.length > MAIL_SETTINGS.userMax) throw mailInvalid('authUser');
    const rawPassword = body['password'];
    if (rawPassword !== undefined && (typeof rawPassword !== 'string' || rawPassword.length > MAIL_SETTINGS.passwordMax || CONTROL.test(rawPassword))) throw mailInvalid('password');
    const fromAddress = cleanText(body['fromAddress'], PROFILE_POLICY.emailMax);
    if (fromAddress && !isEmail(fromAddress)) throw mailInvalid('fromAddress');
    const fromName = cleanFromName(body['fromName']);
    if (rawPassword && !this.box.available) throw mailSecrets();

    const out = await this.db.kysely.transaction().execute(async (trx) => {
      const cur = await this.row(trx, true);
      if (Number(cur.version) !== version) throw new AppError(409, 'mail-conflict', 'The mail settings were saved elsewhere meanwhile', { params: { version: Number(cur.version) } });
      let passwordEnc = cur.auth_password_enc;
      let passwordChanged = false;
      if (rawPassword !== undefined) {
        if (rawPassword === '') {
          passwordChanged = passwordEnc !== null;
          passwordEnc = null;
        } else {
          let same = false;
          try {
            same = !!cur.auth_password_enc && this.box.canOpen(cur.auth_password_enc) && this.box.open(cur.auth_password_enc) === rawPassword;
          } catch {
            same = false;
          }
          if (!same) {
            passwordEnc = this.box.seal(rawPassword);
            passwordChanged = true;
          }
        }
      }
      // Sending can only be enabled with what an e-mail needs (a password readable by this server included)
      if (enabled) {
        if (!fromAddress) throw mailInvalid('fromAddress');
        if (authUser && !passwordEnc) throw mailInvalid('password');
        if (passwordEnc && !this.box.canOpen(passwordEnc)) throw mailSecrets();
      }
      const smtpChanged = passwordChanged || host !== cur.host || port !== Number(cur.port) || security !== cur.security || authUser !== cur.auth_user || fromAddress !== cur.from_address || fromName !== cur.from_name;
      const enabledChanged = enabled !== toBool(cur.enabled);
      if (!smtpChanged && !enabledChanged) return { changed: false, smtpChanged };
      const revision = Number(cur.revision) + (smtpChanged ? 1 : 0);
      await trx
        .updateTable('mail_settings')
        .set({ enabled, host, port, security, auth_user: authUser, auth_password_enc: passwordEnc, from_address: fromAddress, from_name: fromName, revision, version: Number(cur.version) + 1, updated_by: admin.username, updated_at: this.iso() })
        .where('id', '=', SINGLE_ROW)
        .execute();
      // A new revision: the codes sent for the previous ones are void (the verification no longer applies)
      if (smtpChanged) await trx.updateTable('mail_tests').set({ voided_at: this.iso() }).where('consumed_at', 'is', null).where('voided_at', 'is', null).execute();
      return { changed: true, smtpChanged };
    });
    if (out.changed) {
      const parts = [out.smtpChanged ? 'smtp or sender changed (verification required)' : null, `sending ${enabled ? 'on' : 'off'}`].filter(Boolean).join(', ');
      this.log.info(`Mail settings saved by ${admin.username}: ${parts}`);
      await this.audit.log(admin, 'mail-settings', parts, ip);
    }
    return this.view();
  }

  /**
   * «Test»: a code for an address, bound to the saved revision the panel shows. Returns the code to
   * put into the e-mail (only its hash is kept). Allowed while the settings are not verified or
   * sending is off; refused when the panel shows another revision.
   */
  async startTest(to: unknown, revision: unknown): Promise<MailTestAttempt> {
    const address = cleanText(to, PROFILE_POLICY.emailMax);
    if (!isEmail(address)) throw mailInvalid('to');
    if (typeof revision !== 'number' || !Number.isInteger(revision)) throw mailInvalid('revision');
    const recent = await this.db.kysely
      .selectFrom('mail_tests')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('created_at', '>', this.iso(-3_600_000))
      .executeTakeFirst();
    if (Number(recent?.n ?? 0) >= MAIL_SETTINGS.testsPerHour) throw tooMany(60);
    return this.db.kysely.transaction().execute(async (trx) => {
      const cur = await this.row(trx, true);
      if (Number(cur.revision) !== revision) throw new AppError(409, 'mail-conflict', 'The mail settings changed: load them again before testing', { params: { revision: Number(cur.revision) } });
      if (!cur.from_address) throw mailInvalid('fromAddress');
      if (cur.auth_user && !cur.auth_password_enc) throw mailInvalid('password');
      if (cur.auth_password_enc && !this.box.canOpen(cur.auth_password_enc)) throw mailSecrets();
      const attemptId = randomBytes(12).toString('hex');
      const code = String(randomInt(0, 10 ** MAIL_SETTINGS.code.digits)).padStart(MAIL_SETTINGS.code.digits, '0');
      const expiresAt = this.iso(MAIL_SETTINGS.code.ttlMs);
      // One open test per revision: an older code stops working when a new one is sent
      await trx.updateTable('mail_tests').set({ voided_at: this.iso() }).where('consumed_at', 'is', null).where('voided_at', 'is', null).execute();
      await trx
        .insertInto('mail_tests')
        .values({ attempt_id: attemptId, revision, to_address: address, code_hash: sha256(`${attemptId}|${code}`), attempts: 0, created_at: this.iso(), expires_at: expiresAt, consumed_at: null, voided_at: null })
        .execute();
      return { attemptId, code, to: address, revision, expiresAt };
    });
  }

  /**
   * The code of a test (AP2_CORREO_VERIFICAR): verifies the revision it was sent for, only if that is
   * still the current one (checked under the lock of the settings: a save made meanwhile wins).
   */
  async verify(admin: Actor, attemptId: unknown, code: unknown, ip: string): Promise<MailSettingsView> {
    if (typeof attemptId !== 'string' || !ATTEMPT_ID.test(attemptId)) throw mailInvalid('code');
    const given = typeof code === 'string' ? code.replace(/\s+/g, '') : '';
    if (!/^\d{4,10}$/.test(given)) throw mailInvalid('code');
    const result = await this.db.kysely.transaction().execute(async (trx) => {
      const cur = await this.row(trx, true);
      const t = await trx.selectFrom('mail_tests').selectAll().where('attempt_id', '=', attemptId).forUpdate().executeTakeFirst();
      if (!t || t.voided_at || Number(t.revision) !== Number(cur.revision)) return { error: 'mail-code-stale' as const };
      if (t.consumed_at) return { error: 'mail-code-used' as const };
      if (t.expires_at <= this.iso()) return { error: 'mail-code-expired' as const };
      if (Number(t.attempts) >= MAIL_SETTINGS.code.attemptsMax) return { error: 'mail-code-attempts' as const };
      const attempts = Number(t.attempts) + 1;
      if (!sameSecret(sha256(`${attemptId}|${given}`), t.code_hash)) {
        await trx.updateTable('mail_tests').set({ attempts }).where('attempt_id', '=', attemptId).execute();
        return { error: 'mail-code-wrong' as const, left: MAIL_SETTINGS.code.attemptsMax - attempts };
      }
      await trx.updateTable('mail_tests').set({ attempts, consumed_at: this.iso() }).where('attempt_id', '=', attemptId).execute();
      await trx
        .updateTable('mail_settings')
        .set({ verified_revision: Number(t.revision), verified_at: this.iso(), verified_to: t.to_address, version: Number(cur.version) + 1, updated_at: this.iso() })
        .where('id', '=', SINGLE_ROW)
        .execute();
      return { error: null, to: t.to_address, revision: Number(t.revision) };
    });
    if (result.error === 'mail-code-wrong') throw new AppError(422, 'mail-code-wrong', 'The code is not right', { params: { n: Math.max(0, result.left) } });
    if (result.error === 'mail-code-attempts') throw new AppError(422, 'mail-code-attempts', 'Too many wrong codes: send a new test');
    if (result.error === 'mail-code-expired') throw new AppError(422, 'mail-code-expired', 'The code expired: send a new test');
    if (result.error === 'mail-code-used') throw new AppError(409, 'mail-code-used', 'The code was already used');
    if (result.error === 'mail-code-stale') throw new AppError(409, 'mail-code-stale', 'The settings changed after the code was sent: send a new test');
    this.log.info(`Mail settings verified (revision ${result.revision})`);
    await this.audit.log(admin, 'mail-verified', `revision ${result.revision}`, ip);
    return this.view();
  }

  /** The e-mail address alerts of the administration go to: the administrator's own profile (AP2_ADMIN_PERFIL) */
  async adminAddress(q: Q = this.db.kysely): Promise<{ email: string | null; locale: string | null }> {
    const r = await q.selectFrom('users').select(['email', 'locale']).where('role', '=', 'admin').executeTakeFirst();
    return { email: r?.email ?? null, locale: r?.locale ?? null };
  }
}
