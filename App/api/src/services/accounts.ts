import { ACCOUNT_STATUSES, API_TOKENS, LOCALES, PASSWORD_RESET, PROFILE_POLICY, RATE_LIMITS, REGISTRATION, SERVER, SESSION_COOKIE, type AccountStatus, type LocaleCode, type Role } from '@plan/config';
import type { AdminUser, Profile, SessionUser, TokenCreated, TokenInfo, UserPrefs } from '@plan/core';
import { minimalDocument } from '@plan/core/file';
import {
  adminUsernameProblems,
  cleanNotes,
  adminPasswordOk,
  cleanProfileText,
  emailKey,
  loginPasswordOk,
  passwordProblems,
  profileProblems,
  usernameKey,
  usernameProblems,
  type ProfileFields,
} from '@plan/core/policy';
import { newUid } from '@plan/core';
import bcrypt from 'bcryptjs';
import { jwtVerify, SignJWT } from 'jose';
import type { Transaction, Updateable } from 'kysely';
import type { Log } from '../bootstrap.ts';
import type { AccountMail } from './accountMail.ts';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { getSetting, nowIso, parseJson, randomToken, sha256, toBool, withAccount, type Q } from '../db/util.ts';
import { RateLimiter } from '../http/input.ts';
import { AVATAR_PENDING_DAYS, registrationAvatar, type Avatars } from './avatars.ts';
import type { Audit } from './audit.ts';
import { avatarVersion, type Avatars } from './avatars.ts';
import { appendChange } from './changes.ts';
import { AppError, badRequest, conflict, forbidden, notFound, tooMany, unauthorized, unprocessable } from './errors.ts';


/** A new account starts its first steps: language (when it has none), sizes, tutorial (SETUP_STEPS) */
const FIRST_STEPS: UserPrefs = { setup: 'sizes' };

/**
 * Accounts: sign-in (cookie for the site, bearer tokens for apps), registration requests,
 * profiles, preferences, passwords, and everything the administrator does with accounts.
 *
 *  · The administrator is a row with role «admin»; its username and password come from .env and
 *    are written at every start (changing them in .env and restarting is enough).
 *  · A request for an account is a user with status «pending» until the administrator approves it.
 *    Frozen accounts keep their data but cannot sign in.
 *  · Sessions are signed tokens (JWT) that carry the account's «token version»: changing the
 *    password, freezing or deleting the account invalidates sessions across API instances.
 */

export const SETTING_JWT = 'jwt_secret';
/** Accounts are re-read from the database after this long (sessions of frozen accounts end then) */
const USER_CACHE_MS = 10_000;
/** «last seen» is written at most this often per account */
const SEEN_EVERY_MS = 60_000;
const JWT_ALG = 'HS256';
const DAY_S = 86_400;
const BCRYPT_PREFIX = '$2';

export interface UserRow {
  id: number;
  uid: string;
  username: string;
  role: Role;
  status: AccountStatus;
  password_hash: string;
  token_version: number;
  first_names: string | null;
  last_names: string | null;
  birth_date: string | null;
  phone: string | null;
  email: string | null;
  avatar_key: string | null;
  admin_notes: string | null;
  locale: string | null;
  prefs: string | null;
  avatar_key: string | null;
  avatar_revision: number;
  api_access: boolean;
  created_at: string;
  approved_at: string | null;
  frozen_at: string | null;
  last_login_at: string | null;
  last_seen_at: string | null;
}

/** Passwords are pre-hashed (so bcrypt's 72-byte limit never truncates them) */
const prehash = (pw: string): string => sha256(pw.normalize('NFC'));
export const hashPassword = (pw: string): Promise<string> => bcrypt.hash(prehash(pw), SERVER.bcryptCost);
const checkPassword = (pw: string, hash: string): Promise<boolean> => (hash.startsWith(BCRYPT_PREFIX) ? bcrypt.compare(prehash(pw), hash) : Promise.resolve(false));

const isLocale = (v: unknown): v is LocaleCode => typeof v === 'string' && LOCALES.some((l) => l.code === v);

function normalize(r: Record<string, unknown>): UserRow {
  return {
    id: Number(r['id']),
    uid: String(r['uid']),
    username: String(r['username']),
    role: r['role'] === 'admin' ? 'admin' : 'user',
    status: (ACCOUNT_STATUSES as readonly string[]).includes(String(r['status'])) ? (r['status'] as AccountStatus) : 'frozen',
    password_hash: String(r['password_hash']),
    token_version: Number(r['token_version'] ?? 1),
    first_names: (r['first_names'] as string | null) ?? null,
    last_names: (r['last_names'] as string | null) ?? null,
    birth_date: (r['birth_date'] as string | null) ?? null,
    phone: (r['phone'] as string | null) ?? null,
    email: (r['email'] as string | null) ?? null,
    avatar_key: (r['avatar_key'] as string | null) ?? null,
    admin_notes: (r['admin_notes'] as string | null) ?? null,
    locale: (r['locale'] as string | null) ?? null,
    prefs: (r['prefs'] as string | null) ?? null,
    avatar_key: (r['avatar_key'] as string | null) ?? null,
    avatar_revision: Number(r['avatar_revision'] ?? 0),
    api_access: toBool(r['api_access']),
    created_at: String(r['created_at']),
    approved_at: (r['approved_at'] as string | null) ?? null,
    frozen_at: (r['frozen_at'] as string | null) ?? null,
    last_login_at: (r['last_login_at'] as string | null) ?? null,
    last_seen_at: (r['last_seen_at'] as string | null) ?? null,
  };
}

export const profileOf = (u: UserRow): Profile => ({
  firstNames: u.first_names, lastNames: u.last_names, birthDate: u.birth_date, phone: u.phone, email: u.email,
  ...(u.avatar_key ? { avatarVersion: avatarVersion(u.avatar_key)! } : {}),
});

/** A non-administrator account lacks one of the fields every account has */
export const profileIncomplete = (u: UserRow): boolean => u.role !== 'admin' && (!u.first_names || !u.last_names || !u.birth_date || !u.phone || !u.email);

export function toSessionUser(u: UserRow): SessionUser {
  return {
    id: u.id,
    uid: u.uid,
    username: u.username,
    role: u.role,
    locale: isLocale(u.locale) ? u.locale : null,
    profile: profileOf(u),
    profileIncomplete: profileIncomplete(u),
    hasAvatar: !!u.avatar_key,
    avatarRevision: u.avatar_revision,
    apiAccess: u.api_access,
    prefs: parseJson<UserPrefs>(u.prefs, {}),
  };
}

/**
 * Fields of a profile received from the network: cleaned, then checked. All of them are required,
 * except with `partial` (an account the administrator creates: the user completes the rest at the
 * first sign-in), where only the fields given are checked and the others stay empty.
 */
export function readProfile(body: Record<string, unknown>, opts: { partial?: boolean } = {}): ProfileFields {
  const s = (k: string, max: number) => cleanProfileText(typeof body[k] === 'string' ? (body[k] as string) : '').slice(0, max);
  const fields: ProfileFields = {
    firstNames: s('firstNames', PROFILE_POLICY.nameMax + 1),
    lastNames: s('lastNames', PROFILE_POLICY.nameMax + 1),
    birthDate: s('birthDate', 10),
    phone: s('phone', 40),
    email: s('email', PROFILE_POLICY.emailMax + 1),
  };
  const problems = profileProblems(fields);
  if (opts.partial) for (const k of Object.keys(fields) as Array<keyof ProfileFields>) if (!fields[k]) delete problems[k];
  if (Object.keys(problems).length)
    throw unprocessable('profile-invalid', 'Some fields are not valid', { params: Object.fromEntries(Object.entries(problems).map(([k, v]) => [k, v ?? ''])) });
  return fields;
}

/** Profile fields as table columns (empty → null; the e-mail also as its lookup key) */
function profileColumns(p: ProfileFields) {
  const v = (x: string): string | null => (x ? x : null);
  return { first_names: v(p.firstNames), last_names: v(p.lastNames), birth_date: v(p.birthDate), phone: v(p.phone), email: v(p.email), email_key: p.email ? emailKey(p.email) : null };
}

export class Accounts {
  private secret: Uint8Array | null = null;
  private cache = new Map<number, { row: UserRow; at: number }>();
  private tokensSeen = new Map<number, number>();
  private seen = new Map<number, number>();
  private loginByIp = new RateLimiter(RATE_LIMITS.loginFailures.windowMs, RATE_LIMITS.loginFailures.max);
  private loginByName = new RateLimiter(RATE_LIMITS.loginFailures.windowMs, RATE_LIMITS.loginFailures.max);
  private registrations = new RateLimiter(RATE_LIMITS.registrations.windowMs, RATE_LIMITS.registrations.max);
  private passwordChanges = new RateLimiter(RATE_LIMITS.passwordChange.windowMs, RATE_LIMITS.passwordChange.max);
  private tokenCreations = new RateLimiter(RATE_LIMITS.tokenCreations.windowMs, RATE_LIMITS.tokenCreations.max);
  private avatarWrites = new RateLimiter(60_000, 10);
  private resets = new RateLimiter(PASSWORD_RESET.ttlMinutes * 60_000, PASSWORD_RESET.maxPerHour);
  private resetIps = new RateLimiter(PASSWORD_RESET.ttlMinutes * 60_000, PASSWORD_RESET.maxPerHour * 4);
  private resetConfirmations = new RateLimiter(PASSWORD_RESET.ttlMinutes * 60_000, PASSWORD_RESET.maxPerHour * 10);

  readonly cookieName = SESSION_COOKIE;

  /** The e-mails about accounts (set by the wiring; null in tests that do not send any) */
  mail: AccountMail | null = null;
  /** Current managed transport readiness, checked against DB across API instances. */
  mailReady: (() => Promise<boolean>) | null = null;
  avatars: Avatars | null = null;

  constructor(
    private readonly cfg: ServerConfig,
    private readonly db: Db,
    private readonly log: Log,
    private readonly audit: Audit,
    private readonly avatars: Avatars,
  ) {}

  /* ───────── secrets and the accounts from .env ───────── */

  private async key(): Promise<Uint8Array> {
    if (this.secret) return this.secret;
    const s = this.cfg.jwtSecret ?? (await getSetting(this.db.kysely, SETTING_JWT));
    if (!s) throw new Error('The session secret is missing: run the «migrate» command first');
    this.secret = new TextEncoder().encode(s);
    return this.secret;
  }

  /* ───────── reading accounts ───────── */

  /**
   * An account by id (cached for a few seconds). Inside a transaction, pass it as `trx`: the row is
   * read there (it may hold changes not committed yet) and is not cached.
   */
  async byId(id: number, fresh = false, trx?: Transaction<Database>): Promise<UserRow | null> {
    if (trx) {
      const r = await trx.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
      return r ? normalize(r as unknown as Record<string, unknown>) : null;
    }
    const hit = this.cache.get(id);
    if (!fresh && hit && Date.now() - hit.at < USER_CACHE_MS) return hit.row;
    const r = await this.db.kysely.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) {
      this.cache.delete(id);
      return null;
    }
    const row = normalize(r as unknown as Record<string, unknown>);
    this.cache.set(id, { row, at: Date.now() });
    return row;
  }

  async byUsername(name: string, q: Q = this.db.kysely): Promise<UserRow | null> {
    const r = await q.selectFrom('users').selectAll().where('username_key', '=', usernameKey(name)).executeTakeFirst();
    return r ? normalize(r as unknown as Record<string, unknown>) : null;
  }

  forget(id: number): void {
    this.cache.delete(id);
  }

  /* ───────── sessions ───────── */

  async issueSession(u: UserRow): Promise<{ token: string; maxAgeS: number }> {
    const maxAgeS = this.cfg.sessionDays * DAY_S;
    const token = await new SignJWT({ tv: u.token_version, role: u.role })
      .setProtectedHeader({ alg: JWT_ALG })
      .setSubject(String(u.id))
      .setIssuer(SERVER.jwtIssuer)
      .setIssuedAt()
      .setExpirationTime(`${maxAgeS}s`)
      .sign(await this.key());
    return { token, maxAgeS };
  }

  /** Account behind a session cookie or a bearer token (null when it is not valid any more) */
  async verify(token: string | null): Promise<UserRow | null> {
    if (!token) return null;
    if (token.startsWith(API_TOKENS.prefix)) return this.verifyApiToken(token);
    const key = await this.key();
    const verified = await jwtVerify(token, key, { issuer: SERVER.jwtIssuer, algorithms: [JWT_ALG] }).catch(() => null);
    if (!verified) return null;
    const id = Number(verified.payload.sub);
    if (!Number.isSafeInteger(id) || id < 1) return null;
    // Propagate database failures. A temporary outage must not look like confirmed session expiry.
    const user = await this.byId(id, true);
    if (!user || user.status !== 'active' || user.token_version !== Number(verified.payload['tv'])) return null;
    this.touch(user.id);
    return user;
  }

  private async verifyApiToken(token: string): Promise<UserRow | null> {
    const now = nowIso();
    const row = await this.db.kysely.selectFrom('api_tokens')
      .innerJoin('users', 'users.id', 'api_tokens.user_id')
      .selectAll('users').select('api_tokens.id as used_token')
      .where('api_tokens.token_hash', '=', sha256(token))
      .where('api_tokens.revoked_at', 'is', null)
      .where((where) => where.or([where('api_tokens.expires_at', 'is', null), where('api_tokens.expires_at', '>', now)]))
      .executeTakeFirst();
    if (!row) return null;
    const user = normalize(row as unknown as Record<string, unknown>);
    if (user.status !== 'active' || user.role !== 'user' || !user.api_access) return null;
    const tokenId = Number(row.used_token);
    const stamp = Date.now();
    if (stamp - (this.tokensSeen.get(tokenId) ?? 0) >= SEEN_EVERY_MS) {
      this.tokensSeen.set(tokenId, stamp);
      void this.db.kysely.updateTable('api_tokens').set({ last_used_at: now }).where('id', '=', tokenId).execute().catch(() => undefined);
    }
    this.touch(user.id);
    return user;
  }

  private touch(id: number): void {
    const now = Date.now();
    if (now - (this.seen.get(id) ?? 0) < SEEN_EVERY_MS) return;
    this.seen.set(id, now);
    void this.db.kysely.updateTable('users').set({ last_seen_at: nowIso() }).where('id', '=', id).execute().catch(() => undefined);
  }

  /* ───────── sign-in, registration ───────── */

  async login(username: string, password: unknown, ip: string): Promise<UserRow> {
    const nameKey = usernameKey(username);
    if (this.loginByIp.blocked(ip) || this.loginByName.blocked(nameKey)) throw tooMany(Math.max(this.loginByIp.retryAfterS(ip), this.loginByName.retryAfterS(nameKey)));
    const u = username ? await this.byUsername(username) : null;
    const ok = !!u && loginPasswordOk(password) && (await checkPassword(password, u.password_hash));
    if (!ok || !u) {
      this.loginByIp.hit(ip);
      this.loginByName.hit(nameKey);
      throw new AppError(401, 'login-failed', 'Wrong username or password');
    }
    if (u.status === 'pending') throw new AppError(403, 'account-pending', 'Your account is waiting for the administrator’s approval');
    if (u.status === 'frozen') throw new AppError(403, 'account-frozen', 'Your account is frozen: contact the administrator');
    await this.db.kysely.updateTable('users').set({ last_login_at: nowIso() }).where('id', '=', u.id).execute();
    this.forget(u.id);
    await this.audit.log(u, 'login', '', ip);
    return u;
  }

  /** A request for an account: a pending user the administrator approves (or rejects) */
  async register(body: Record<string, unknown>, ip: string): Promise<void> {
    if (!this.cfg.registration) throw new AppError(403, 'registration-closed', 'New accounts cannot be requested on this server');
    if (this.registrations.blocked(ip)) throw tooMany(this.registrations.retryAfterS(ip));
    const profile = readProfile(body);
    const username = typeof body['username'] === 'string' ? body['username'].trim() : '';
    const password = typeof body['password'] === 'string' ? body['password'] : '';
    if (usernameProblems(username).length) throw unprocessable('username-policy', 'The username is not valid', { params: { rules: usernameProblems(username).join(',') } });
    if (passwordProblems(password).length) throw unprocessable('password-policy', 'The password does not follow the rules', { params: { rules: passwordProblems(password).join(',') } });
    const notes = typeof body['notes'] === 'string' ? cleanNotes(body['notes']) : '';
    const locale = isLocale(body['locale']) ? body['locale'] : null;
    const pending = await this.db.kysely.selectFrom('users').select((eb) => eb.fn.countAll<number>().as('n')).where('status', '=', 'pending').executeTakeFirst();
    if (Number(pending?.n ?? 0) >= REGISTRATION.pendingMax) throw new AppError(503, 'registration-full', 'There are too many requests waiting: try again later');
    this.registrations.hit(ip);
    const avatarBytes = registrationAvatar(body['avatarData']);
    const hash = await hashPassword(password);
    const accountUid = newUid();
    if (avatarBytes && !this.avatars) throw new AppError(503, 'avatar-unavailable', 'Avatar storage is unavailable');
    const avatarKey = avatarBytes ? await this.avatars!.prepare(accountUid, avatarBytes) : null;
    try {
      await this.db.kysely.transaction().execute(async (trx) => {
        await this.ensureFree(trx, username, profile.email, null);
        const now = nowIso();
        await trx.insertInto('users').values({ uid: accountUid, username, username_key: usernameKey(username), password_hash: hash,
          role: 'user', status: 'pending', ...profileColumns(profile), avatar_key: avatarKey,
          admin_notes: notes || null, locale, prefs: JSON.stringify(FIRST_STEPS), api_access: false,
          created_at: now, updated_at: now }).execute();
      });
    } catch (error) {
      if (avatarKey) await this.avatars!.deleteIfUnreferenced(avatarKey).catch(() => undefined);
      throw error;
    }
    await this.audit.log({ id: null, username }, 'register', profile.email, ip);
  }

  private async ensureFree(q: Q, username: string | null, email: string | null, exceptId: number | null): Promise<void> {
    if (username !== null) {
      const u = await q.selectFrom('users').select('id').where('username_key', '=', usernameKey(username)).executeTakeFirst();
      if (u && Number(u.id) !== exceptId) throw conflict('username-taken', 'That username is already taken', { params: { username } });
    }
    if (email !== null) {
      const e = await q.selectFrom('users').select('id').where('email_key', '=', emailKey(email)).executeTakeFirst();
      if (e && Number(e.id) !== exceptId) throw conflict('email-taken', 'That e-mail address already has an account');
    }
  }

  /* ───────── the account itself ───────── */

  async changePassword(u: UserRow, current: unknown, next: unknown, ip: string): Promise<UserRow> {
    // The administrator's password lives in .env (it is written again at every start)
    if (u.role === 'admin') throw forbidden();
    if (this.passwordChanges.blocked(String(u.id))) throw tooMany(this.passwordChanges.retryAfterS(String(u.id)));
    if (typeof current !== 'string' || !(await checkPassword(current, u.password_hash))) {
      this.passwordChanges.hit(String(u.id));
      throw badRequest('password-wrong', 'The current password is not right');
    }
    if (typeof next !== 'string' || passwordProblems(next).length) throw unprocessable('password-policy', 'The password does not follow the rules', { params: { rules: typeof next === 'string' ? passwordProblems(next).join(',') : 'minLength' } });
    const passwordHash = await hashPassword(next);
    await this.db.kysely.transaction().execute(async (trx) => {
      // Serialize credential changes with reset issuance and redemption.
      const currentUser = await trx.selectFrom('users').select(['password_hash', 'token_version']).where('id', '=', u.id).forUpdate().executeTakeFirstOrThrow();
      if (currentUser.password_hash !== u.password_hash) throw badRequest('password-wrong', 'The current password is not right');
      await trx.updateTable('users').set({ password_hash: passwordHash, token_version: Number(currentUser.token_version) + 1, updated_at: nowIso() }).where('id', '=', u.id).execute();
      await trx.deleteFrom('password_resets').where('user_id', '=', u.id).execute();
    });
    this.forget(u.id);
    await this.audit.log(u, 'password', '', ip);
    return (await this.byId(u.id, true)) as UserRow;
  }

  /**
   * The language of the account. The first time (a new account), the next first steps start: the
   * sizes of the text and of the interface, then the tutorial (SETUP_STEPS, kept in the preferences
   * so that a step left half done comes back on the next visit).
   */
  async setLocale(u: UserRow, locale: unknown): Promise<UserRow> {
    if (!isLocale(locale)) throw badRequest('locale-invalid', 'Unknown language');
    await this.db.kysely.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('users').select(['locale', 'prefs']).where('id', '=', u.id).executeTakeFirst();
      const prefs = parseJson<UserPrefs>(row?.prefs ?? null, {});
      const first = !!row && !isLocale(row.locale) && !prefs.setup;
      await trx
        .updateTable('users')
        .set({ locale, updated_at: nowIso(), ...(first ? { prefs: JSON.stringify({ ...prefs, setup: 'sizes' } satisfies UserPrefs) } : {}) })
        .where('id', '=', u.id)
        .execute();
    });
    this.forget(u.id);
    return (await this.byId(u.id, true)) as UserRow;
  }

  async setPrefs(u: UserRow, prefs: UserPrefs, trx?: Transaction<Database>): Promise<UserRow> {
    await (trx ?? this.db.kysely).updateTable('users').set({ prefs: JSON.stringify(prefs), updated_at: nowIso() }).where('id', '=', u.id).execute();
    this.forget(u.id);
    return (await this.byId(u.id, true, trx)) as UserRow;
  }

  async setProfile(u: UserRow, body: Record<string, unknown>, ip: string): Promise<UserRow> {
    if (u.role === 'admin') throw forbidden();
    const profile = readProfile(body);
    await this.db.kysely.transaction().execute(async (trx) => {
      const currentUser = await trx.selectFrom('users').select('email_key').where('id', '=', u.id).forUpdate().executeTakeFirstOrThrow();
      await this.ensureFree(trx, null, profile.email, u.id);
      const columns = profileColumns(profile);
      await trx.updateTable('users').set({ ...columns, updated_at: nowIso() }).where('id', '=', u.id).execute();
      if (currentUser.email_key !== columns.email_key) await trx.deleteFrom('password_resets').where('user_id', '=', u.id).execute();
    });
    this.forget(u.id);
    await this.audit.log(u, 'profile', '', ip);
    return updated;
  }

  /* ───────── access tokens for apps ───────── */

  async createToken(u: UserRow, name: unknown, days: unknown, ip: string): Promise<TokenCreated> {
    if (u.role !== 'user' || !u.api_access) throw new AppError(403, 'api-access', 'This account may not use apps: ask the administrator');
    if (this.tokenCreations.blocked(String(u.id))) throw tooMany(this.tokenCreations.retryAfterS(String(u.id)));
    const label = typeof name === 'string' ? name.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, API_TOKENS.nameMax) : '';
    if (!label) throw badRequest('invalid-body', 'Invalid request (name)', { params: { field: 'name' } });
    const n = typeof days === 'number' && Number.isInteger(days) && days >= 0 && days <= API_TOKENS.maxDays ? days : API_TOKENS.defaultDays;
    const count = await this.db.kysely.selectFrom('api_tokens').select((eb) => eb.fn.countAll<number>().as('n')).where('user_id', '=', u.id).where('revoked_at', 'is', null).executeTakeFirst();
    if (Number(count?.n ?? 0) >= API_TOKENS.maxPerUser) throw conflict('token-limit', 'There are too many access tokens: revoke one first', { params: { max: API_TOKENS.maxPerUser } });
    this.tokenCreations.hit(String(u.id));
    const token = `${API_TOKENS.prefix}${randomToken(API_TOKENS.bytes)}`;
    const now = nowIso();
    const expires = n > 0 ? new Date(Date.now() + n * DAY_S * 1000).toISOString() : null;
    const prefix = token.slice(0, API_TOKENS.prefix.length + 4);
    const r = await this.db.kysely
      .insertInto('api_tokens')
      .values({ user_id: u.id, name: label, prefix, token_hash: sha256(token), created_at: now, last_used_at: null, expires_at: expires, revoked_at: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.log(u, 'token-created', label, ip);
    return { token, info: { id: Number(r.id), name: label, prefix, createdAt: now, lastUsedAt: null, expiresAt: expires } };
  }

  /** Signs in from an app: a new access token for this device (the password is checked as at sign-in) */
  async tokenFromPassword(username: string, password: unknown, name: unknown, days: unknown, ip: string): Promise<TokenCreated> {
    const u = await this.login(username, password, ip);
    return this.createToken(u, name, days, ip);
  }

  async listTokens(u: UserRow): Promise<TokenInfo[]> {
    const rows = await this.db.kysely.selectFrom('api_tokens').selectAll().where('user_id', '=', u.id).where('revoked_at', 'is', null).orderBy('id', 'desc').execute();
    return rows.map((t) => ({ id: Number(t.id), name: t.name, prefix: t.prefix, createdAt: t.created_at, lastUsedAt: t.last_used_at, expiresAt: t.expires_at }));
  }

  async revokeToken(u: UserRow, id: number, ip: string): Promise<void> {
    const r = await this.db.kysely.updateTable('api_tokens').set({ revoked_at: nowIso() }).where('id', '=', id).where('user_id', '=', u.id).where('revoked_at', 'is', null).executeTakeFirst();
    if (!Number(r.numUpdatedRows ?? 0n)) throw notFound();
    this.forget(u.id);
    await this.audit.log(u, 'token-revoked', String(id), ip);
  }

  /* ───────── password reset ───────── */

  get canResetPassword(): boolean {
    return this.cfg.passwordReset && this.mail?.resetEnabled === true;
  }

  async canResetPasswordNow(): Promise<boolean> {
    return this.canResetPassword && (!this.mailReady || await this.mailReady());
  }

  async requestReset(email: string): Promise<void> {
    if (!await this.canResetPasswordNow()) throw new AppError(404, 'feature-disabled', 'Password reset is not available');
    const key = emailKey(email);
    if (!this.resets.hit(key)) return;
    const token = randomToken(PASSWORD_RESET.bytes);
    // Lock issuance against concurrent password changes and changes of recovery address.
    // In particular, a request that started before a credential update cannot issue a
    // usable link *after* the update has invalidated the existing links.
    const row = await this.db.kysely.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users').select(['id', 'username', 'first_names', 'email', 'locale', 'email_key']).where('email_key', '=', key).where('role', '=', 'user').where('status', '=', 'active').forUpdate().executeTakeFirst();
      if (!user || user.email_key !== key) return null;
      const now = Date.now();
      await trx.insertInto('password_resets')
        .values({ user_id: Number(user.id), token_hash: sha256(token), created_at: new Date(now).toISOString(), expires_at: new Date(now + PASSWORD_RESET.ttlMinutes * 60_000).toISOString(), used_at: null })
        .execute();
      return user;
    });
    if (!row) return;
    this.mail?.sendReset({ username: row.username, firstNames: row.first_names, email: row.email, locale: isLocale(row.locale) ? row.locale : null }, token, PASSWORD_RESET.ttlMinutes);
  }

  async confirmReset(token: string, next: string): Promise<void> {
    if (!await this.canResetPasswordNow()) throw new AppError(404, 'feature-disabled', 'Password reset is not available');
    const invalid = () => badRequest('upload-token', 'The link is not valid any more');
    if (token.length < 24 || token.length > 128 || !/^[A-Za-z0-9_-]+$/.test(token)) throw invalid();
    const problems = passwordProblems(next);
    if (problems.length) throw unprocessable('password-policy', 'The password does not follow the rules', { params: { rules: problems.join(',') } });
    const digest = sha256(token);
    const hint = await this.db.kysely.selectFrom('password_resets').select('user_id').where('token_hash', '=', digest).executeTakeFirst();
    if (!hint) throw invalid();
    const password = await hashPassword(next);
    const userId = Number(hint.user_id);
    await this.db.kysely.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users').select(['id', 'token_version']).where('id', '=', userId).where('role', '=', 'user').where('status', '=', 'active').forUpdate().executeTakeFirst();
      const now = nowIso();
      const reset = await trx.selectFrom('password_resets').select('id').where('user_id', '=', userId).where('token_hash', '=', digest).where('used_at', 'is', null).where('expires_at', '>', now).executeTakeFirst();
      if (!user || !reset) throw invalid();
      // Consume every outstanding link in the same transaction as the new password.
      await trx.deleteFrom('password_resets').where('user_id', '=', userId).execute();
      await trx.updateTable('users').set({ password_hash: password, token_version: Number(user.token_version) + 1, updated_at: now }).where('id', '=', userId).execute();
      await trx.updateTable('api_tokens').set({ revoked_at: now }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
    });
    this.forget(userId);
  }

  /* ───────── administration ───────── */

  /** Every user account and request (the administrator's own row is not listed) */
  async adminList(): Promise<AdminUser[]> {
    const rows = await this.db.kysely.selectFrom('users').selectAll().where('role', '=', 'user').orderBy('status').orderBy('username_key').execute();
    const storage = await this.db.kysely.selectFrom('attachments').select(['user_id', (eb) => eb.fn.sum<number>('size').as('bytes')]).groupBy('user_id').execute();
    const bytes = new Map(storage.map((s) => [Number(s.user_id), Number(s.bytes ?? 0)]));
    const plans = await this.db.kysely.selectFrom('plans').select(['user_id', 'document']).execute();
    const steps = new Map(plans.map((p) => [Number(p.user_id), parseJson<{ lines?: Array<{ steps?: unknown[] }> }>(p.document, {}).lines?.reduce((n, l) => n + (l.steps?.length ?? 0), 0) ?? 0]));
    return rows.map((r) => {
      const u = normalize(r as unknown as Record<string, unknown>);
      return {
        id: u.id,
        uid: u.uid,
        username: u.username,
        role: u.role,
        status: u.status,
        profile: profileOf(u),
        notes: u.admin_notes,
        locale: isLocale(u.locale) ? u.locale : null,
        apiAccess: u.api_access,
        createdAt: u.created_at,
        approvedAt: u.approved_at,
        frozenAt: u.frozen_at,
        lastLoginAt: u.last_login_at,
        lastSeenAt: u.last_seen_at,
        storageBytes: bytes.get(u.id) ?? 0,
        hasAvatar: !!u.avatar_key,
        avatarRevision: u.avatar_revision,
        steps: steps.get(u.id) ?? 0,
      };
    });
  }

  /** Creates the plan of an account (an empty plan) */
  private async createPlan(trx: Transaction<Database>, userId: number, title: string): Promise<void> {
    const doc = minimalDocument(title);
    await trx
      .insertInto('plans')
      .values({ user_id: userId, uid: doc.plan.uid, title: doc.plan.title, document: JSON.stringify(doc), hash: sha256(JSON.stringify(doc)).slice(0, 32), rev: 1, seq: 0, seq_hash: '', updated_at: nowIso() })
      .execute();
  }

  /**
   * A new account made by the administrator: only the username and the password are needed (every
   * field of the profile may stay empty), and the rules people follow do not apply to either (only
   * names nobody could type at the sign-in, and empty or too long passwords, are refused).
   */
  async adminCreate(admin: UserRow, body: Record<string, unknown>, ip: string): Promise<AdminUser> {
    const profile = readProfile(body, { partial: true });
    const username = typeof body['username'] === 'string' ? body['username'].normalize('NFC').trim() : '';
    const password = typeof body['password'] === 'string' ? body['password'] : '';
    const nameProblems = adminUsernameProblems(username);
    if (nameProblems.length) throw unprocessable('username-policy', 'The username is not valid', { params: { rules: nameProblems.join(','), admin: 1 } });
    if (!adminPasswordOk(password)) throw unprocessable('password-policy', 'The password is not valid', { params: { rules: 'minLength' } });
    const hash = await hashPassword(password);
    await this.db.kysely.transaction().execute(async (trx) => {
      await this.ensureFree(trx, username, profile.email || null, null);
      const now = nowIso();
      await trx
        .insertInto('users')
        .values({ uid: newUid(), username, username_key: usernameKey(username), password_hash: hash, role: 'user', status: 'active', ...profileColumns(profile), admin_notes: typeof body['notes'] === 'string' ? cleanNotes(body['notes']) || null : null, locale: null, prefs: JSON.stringify(FIRST_STEPS), api_access: body['apiAccess'] === true, created_at: now, updated_at: now, approved_at: now })
        .execute();
      const u = await this.byUsername(username, trx);
      if (u) {
        await this.createPlan(trx, u.id, username);
        await this.mail?.created(trx, u.uid, { username, firstNames: profile.firstNames || null, email: profile.email || null, locale: null }, isLocale(body['mailLocale']) ? body['mailLocale'] : null);
      }
    });
    this.mail?.startDelivery();
    await this.audit.log(admin, 'admin-create', username, ip);
    return this.adminOne(username);
  }

  private async adminOne(username: string): Promise<AdminUser> {
    const u = (await this.adminList()).find((x) => x.username.toLowerCase() === username.toLowerCase());
    if (!u) throw notFound('user-not-found', 'The account does not exist');
    return u;
  }

  private async target(id: number): Promise<UserRow> {
    const u = await this.byId(id, true);
    if (!u || u.role === 'admin') throw notFound('user-not-found', 'The account does not exist');
    return u;
  }

  async adminUpdate(admin: UserRow, id: number, body: Record<string, unknown>, ip: string): Promise<AdminUser> {
    const u = await this.target(id);
    const set: Updateable<Database['users']> = {};
    // The username identifies the account (sign-in, backups, the activity log): it never changes
    if (typeof body['username'] === 'string' && body['username'].normalize('NFC').trim() !== u.username) throw unprocessable('username-fixed', 'The username cannot be changed', { params: { username: u.username } });
    const hasProfile = ['firstNames', 'lastNames', 'birthDate', 'phone', 'email'].some((k) => k in body);
    let profile: ProfileFields | null = null;
    if (hasProfile) {
      profile = readProfile({ ...{ firstNames: u.first_names, lastNames: u.last_names, birthDate: u.birth_date, phone: u.phone, email: u.email }, ...body }, { partial: true });
      Object.assign(set, profileColumns(profile));
    }
    if (typeof body['apiAccess'] === 'boolean') set.api_access = body['apiAccess'];
    if ('notes' in body) set.admin_notes = typeof body['notes'] === 'string' ? cleanNotes(body['notes']) || null : null;
    if (!Object.keys(set).length) return this.adminOne(u.username);
    await this.db.kysely.transaction().execute(async (trx) => {
      const currentUser = await trx.selectFrom('users').select('email_key').where('id', '=', u.id).forUpdate().executeTakeFirstOrThrow();
      await this.ensureFree(trx, null, profile?.email ?? null, u.id);
      await trx.updateTable('users').set({ ...set, updated_at: nowIso() }).where('id', '=', u.id).execute();
      if (set.email_key !== undefined && currentUser.email_key !== set.email_key) await trx.deleteFrom('password_resets').where('user_id', '=', u.id).execute();
    });
    this.forget(u.id);
    await this.audit.log(admin, 'admin-update', u.username, ip);
    return this.adminOne(u.username);
  }

  async adminPassword(admin: UserRow, id: number, password: unknown, ip: string): Promise<void> {
    const u = await this.target(id);
    if (typeof password !== 'string' || !adminPasswordOk(password)) throw unprocessable('password-policy', 'The password is not valid', { params: { rules: 'minLength' } });
    const passwordHash = await hashPassword(password);
    await this.db.kysely.transaction().execute(async (trx) => {
      const currentUser = await trx.selectFrom('users').select('token_version').where('id', '=', u.id).forUpdate().executeTakeFirstOrThrow();
      await trx.updateTable('users').set({ password_hash: passwordHash, token_version: Number(currentUser.token_version) + 1, updated_at: nowIso() }).where('id', '=', u.id).execute();
      await trx.deleteFrom('password_resets').where('user_id', '=', u.id).execute();
    });
    this.forget(u.id);
    await this.audit.log(admin, 'admin-password', u.username, ip);
  }

  async adminApprove(admin: UserRow, id: number, ip: string): Promise<AdminUser> {
    const u = await this.target(id);
    if (u.status !== 'pending') return this.adminOne(u.username);
    await this.db.kysely.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('users').select('status').where('id', '=', u.id).forUpdate().executeTakeFirst();
      if (!row) throw notFound('user-not-found', 'The account does not exist');
      if (row.status !== 'pending') throw conflict('account-status', 'The account request is no longer pending');
      await trx.updateTable('users').set({ status: 'active', approved_at: nowIso(), updated_at: nowIso() }).where('id', '=', u.id).execute();
      const has = await trx.selectFrom('plans').select('user_id').where('user_id', '=', u.id).executeTakeFirst();
      if (!has) await this.createPlan(trx, u.id, row.username);
      await this.mail?.approved(trx, row.uid, { username: row.username, firstNames: row.first_names, email: row.email, locale: isLocale(row.locale) ? row.locale : null });
      return true;
    });
    if (!approved) return this.adminOne(u.username);
    this.forget(u.id);
    this.mail?.startDelivery();
    await this.audit.log(admin, 'admin-approve', u.username, ip);
    return this.adminOne(u.username);
  }

  async adminFreeze(admin: UserRow, id: number, frozen: boolean, ip: string): Promise<AdminUser> {
    const u = await this.target(id);
    if (u.status === 'pending') throw conflict('forbidden', 'Approve or reject the request first');
    await this.db.kysely.transaction().execute(async (trx) => {
      const current = await trx.selectFrom('users').select(['status', 'token_version']).where('id', '=', u.id).forUpdate().executeTakeFirstOrThrow();
      if (current.status === 'pending') throw conflict('forbidden', 'Approve or reject the request first');
      const now = nowIso();
      await trx.updateTable('users')
        .set(frozen ? { status: 'frozen', frozen_at: now, token_version: Number(current.token_version) + 1, updated_at: now } : { status: 'active', frozen_at: null, updated_at: now })
        .where('id', '=', u.id).execute();
      // A link issued before a freeze must not become usable when the account
      // is unfrozen inside its original one-hour validity window.
      if (frozen) await trx.deleteFrom('password_resets').where('user_id', '=', u.id).execute();
    });
    this.forget(u.id);
    await this.audit.log(admin, frozen ? 'admin-freeze' : 'admin-unfreeze', u.username, ip);
    return this.adminOne(u.username);
  }

  /** Deletes an account and everything it owns (a rejected request too) */
  async adminDelete(admin: UserRow, id: number, ip: string, deleteData: (trx: Transaction<Database>, userId: number) => Promise<void>): Promise<string> {
    const u = await this.target(id);
    await this.db.kysely.transaction().execute(async (trx) => {
      await deleteData(trx, u.id);
      const removed = await trx.deleteFrom('users').where('id', '=', u.id).returning('avatar_key').executeTakeFirst();
      if (removed) await this.avatars.retire(trx, removed.avatar_key);
    });
    this.forget(u.id);
    await this.audit.log(admin, u.status === 'pending' ? 'admin-reject' : 'admin-delete', u.username, ip);
    return u.username;
  }

  /** Pending requests expire after 30 days; row locks prevent racing an approval. */
  async expireRequests(now = Date.now()): Promise<number> {
    const cutoff = new Date(now - AVATAR_PENDING_DAYS * 86_400_000).toISOString();
    const expired = await this.db.kysely.transaction().execute(async (trx) => {
      const rows = await trx.selectFrom('users').select(['id', 'uid', 'avatar_key'])
        .where('status', '=', 'pending').where('created_at', '<', cutoff).forUpdate().skipLocked().execute();
      for (const row of rows) await trx.deleteFrom('users').where('id', '=', row.id).where('status', '=', 'pending').execute();
      return rows;
    });
    for (const row of expired) {
      this.forget(Number(row.id));
      if (row.avatar_key && this.avatars) await this.avatars.deleteIfUnreferenced(row.avatar_key).catch(() => undefined);
    }
    return expired.length;
  }

  /* ───────── start-up: the administrator and the first user from .env ───────── */

  async syncFromEnv(): Promise<void> {
    const now = nowIso();
    const { username, password } = this.cfg.admin;
    const admin = await this.db.kysely.selectFrom('users').selectAll().where('role', '=', 'admin').executeTakeFirst();
    if (!admin) {
      const clash = await this.byUsername(username);
      if (clash) throw new Error(`ADMIN_USERNAME «${username}» is already the username of a user account: choose another one`);
      await this.db.kysely
        .insertInto('users')
        .values({ uid: newUid(), username, username_key: usernameKey(username), password_hash: await hashPassword(password), role: 'admin', status: 'active', api_access: false, created_at: now, updated_at: now, approved_at: now })
        .execute();
      this.log.info(`Administrator «${username}» created`);
    } else {
      const row = normalize(admin as unknown as Record<string, unknown>);
      const set: Record<string, unknown> = {};
      if (row.username !== username) {
        const clash = await this.byUsername(username);
        if (clash && clash.id !== row.id) throw new Error(`ADMIN_USERNAME «${username}» is already the username of a user account: choose another one`);
        set['username'] = username;
        set['username_key'] = usernameKey(username);
      }
      if (!(await checkPassword(password, row.password_hash))) {
        set['password_hash'] = await hashPassword(password);
        set['token_version'] = row.token_version + 1;
      }
      if (row.status !== 'active') set['status'] = 'active';
      if (Object.keys(set).length) {
        await this.db.kysely.updateTable('users').set({ ...set, updated_at: now }).where('id', '=', row.id).execute();
        this.log.info('Administrator updated from .env');
      }
    }
    const init = this.cfg.initialUser;
    if (init && !(await this.byUsername(init.username))) {
      const p = init.profile;
      await this.db.kysely.transaction().execute(async (trx) => {
        await trx
          .insertInto('users')
          .values({
            uid: newUid(),
            username: init.username,
            username_key: usernameKey(init.username),
            password_hash: await hashPassword(init.password),
            role: 'user',
            status: 'active',
            first_names: p.firstNames ?? null,
            last_names: p.lastNames ?? null,
            birth_date: p.birthDate ?? null,
            phone: p.phone ?? null,
            email: p.email ?? null,
            email_key: p.email ? emailKey(p.email) : null,
            api_access: false,
            created_at: now,
            updated_at: now,
            approved_at: now,
          })
          .execute();
        const u = await this.byUsername(init.username, trx);
        if (u) await this.createPlan(trx, u.id, init.username);
      });
      this.log.info(`Initial user «${init.username}» created`);
    }
  }
}
