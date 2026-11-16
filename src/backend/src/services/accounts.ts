import { ACCOUNT_STATUSES, type AccountStatus, API_TOKENS, BACKUP, type LocaleCode, LOCALES, MAIL_SETTINGS, PROFILE_POLICY, RATE_LIMITS, REGISTRATION, type Role, SERVER, SESSION_COOKIE } from '@plan/config';
import type { AdminUser, AvatarInfo, Profile, SessionUser, TokenCreated, TokenInfo, UserPrefs } from '@plan/core';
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
import type { Avatars } from './avatars.ts';
import type { MailOutbox } from './mail/outbox.ts';
import type { ServerConfig } from '../config/env.ts';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { getSetting, nowIso, parseJson, randomToken, sha256, toBool, type Q } from '../db/util.ts';
import { sql } from 'kysely';
import { RateLimiter } from '../http/input.ts';
import type { Audit } from './audit.ts';
import { readSyncEpoch } from './epoch.ts';
import { AppError, badRequest, conflict, forbidden, notFound, tooMany, unprocessable } from './errors.ts';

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
 *    password, freezing or deleting the account closes every session at once (on every instance,
 *    within the few seconds accounts are cached).
 */

export const SETTING_JWT = 'jwt_secret';
/** Accounts are re-read from the database after this long (sessions of frozen accounts end then) */
const USER_CACHE_MS = 10_000;
/**
 * How long a replica trusts the generation of the data it read (the sync epoch). A restore starts a
 * new one: every session and media key of the previous one ends on every replica within this time.
 */
const GENERATION_CACHE_MS = BACKUP.barrierCacheMs;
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
  admin_notes: string | null;
  locale: string | null;
  prefs: string | null;
  api_access: boolean;
  created_at: string;
  approved_at: string | null;
  frozen_at: string | null;
  last_login_at: string | null;
  last_seen_at: string | null;
  /** Revision of the active avatar (null: none), REQ_AVATAR_SETTINGS */
  avatar_rev: number | null;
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
    admin_notes: (r['admin_notes'] as string | null) ?? null,
    locale: (r['locale'] as string | null) ?? null,
    prefs: (r['prefs'] as string | null) ?? null,
    api_access: toBool(r['api_access']),
    created_at: String(r['created_at']),
    approved_at: (r['approved_at'] as string | null) ?? null,
    frozen_at: (r['frozen_at'] as string | null) ?? null,
    last_login_at: (r['last_login_at'] as string | null) ?? null,
    last_seen_at: (r['last_seen_at'] as string | null) ?? null,
    avatar_rev: r['avatar_rev'] === null || r['avatar_rev'] === undefined ? null : Number(r['avatar_rev']),
  };
}

/** The avatar of the signed-in account (the URL changes with every revision: no cache keeps an old picture) */
export const sessionAvatarOf = (u: Pick<UserRow, 'avatar_rev'>): AvatarInfo | null => (u.avatar_rev === null ? null : { rev: u.avatar_rev, url: `/api/me/avatar?v=${u.avatar_rev}` });

/** The avatar of an account as the administration sees it */
export const adminAvatarOf = (id: number, rev: number | undefined): AvatarInfo | null => (rev === undefined ? null : { rev, url: `/api/admin/users/${id}/avatar?v=${rev}` });

/** Columns of an account read with its avatar (one query: the session and the cache carry it) */
const userWithAvatar = (q: Q) =>
  q
    .selectFrom('users')
    .leftJoin('user_avatars', (j) => j.onRef('user_avatars.user_id', '=', 'users.id').on('user_avatars.object_id', 'is not', null))
    .selectAll('users')
    .select(sql<number | null>`user_avatars.rev`.as('avatar_rev'));

export const profileOf = (u: UserRow): Profile => ({ firstNames: u.first_names, lastNames: u.last_names, birthDate: u.birth_date, phone: u.phone, email: u.email });

/** A non-administrator account lacks one of the fields every account has */
export const profileIncomplete = (u: UserRow): boolean => u.role !== 'admin' && (!u.first_names || !u.last_names || !u.birth_date || !u.phone || !u.email);

export function toSessionUser(u: UserRow): SessionUser {
  const prefs = parseJson<UserPrefs>(u.prefs, {});
  // REQ_ADMIN_NO_TUTORIAL: the administrator never has first steps (no welcome, sizes nor tutorial), resolved from its role
  if (u.role === 'admin') delete prefs.setup;
  return {
    id: u.id,
    uid: u.uid,
    username: u.username,
    role: u.role,
    locale: isLocale(u.locale) ? u.locale : null,
    profile: profileOf(u),
    profileIncomplete: profileIncomplete(u),
    apiAccess: u.api_access,
    prefs,
    avatar: sessionAvatarOf(u),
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
  private tokenCache = new Map<string, { userId: number; tokenId: number; at: number }>();
  private generation: { value: string; at: number } | null = null;
  private seen = new Map<number, number>();
  private loginByIp = new RateLimiter(RATE_LIMITS.loginFailures.windowMs, RATE_LIMITS.loginFailures.max);
  private loginByName = new RateLimiter(RATE_LIMITS.loginFailures.windowMs, RATE_LIMITS.loginFailures.max);
  private registrations = new RateLimiter(RATE_LIMITS.registrations.windowMs, RATE_LIMITS.registrations.max);
  private passwordChanges = new RateLimiter(RATE_LIMITS.passwordChange.windowMs, RATE_LIMITS.passwordChange.max);
  private tokenCreations = new RateLimiter(RATE_LIMITS.tokenCreations.windowMs, RATE_LIMITS.tokenCreations.max);

  readonly cookieName = SESSION_COOKIE;

  /** The e-mails about accounts, written to the outbox in the transaction of each transition (set by the wiring) */
  mail: AccountMail | null = null;
  outbox: MailOutbox | null = null;
  /**
   * Whether e-mail can be sent now (enabled AND its settings verified in Administration → E-mail),
   * set by the wiring. Requests for an account need it: the applicant and the administrator are
   * written to, so without a working mail server the sign-in page does not offer the form.
   */
  mailReady: (() => Promise<boolean>) | null = null;
  private registrationCache: { at: number; value: boolean } | null = null;
  /** Pictures of the requests for an account (set by the wiring) */
  avatars: Avatars | null = null;

  constructor(
    private readonly cfg: ServerConfig,
    private readonly db: Db,
    private readonly log: Log,
    private readonly audit: Audit,
    private readonly opts: { generationCacheMs?: number } = {},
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
      const r = await userWithAvatar(trx).where('users.id', '=', id).executeTakeFirst();
      return r ? normalize(r as unknown as Record<string, unknown>) : null;
    }
    const hit = this.cache.get(id);
    if (!fresh && hit && Date.now() - hit.at < USER_CACHE_MS) return hit.row;
    const r = await userWithAvatar(this.db.kysely).where('users.id', '=', id).executeTakeFirst();
    if (!r) {
      this.cache.delete(id);
      return null;
    }
    const row = normalize(r as unknown as Record<string, unknown>);
    this.cache.set(id, { row, at: Date.now() });
    return row;
  }

  async byUsername(name: string, q: Q = this.db.kysely): Promise<UserRow | null> {
    const r = await userWithAvatar(q).where('users.username_key', '=', usernameKey(name)).executeTakeFirst();
    return r ? normalize(r as unknown as Record<string, unknown>) : null;
  }

  forget(id: number): void {
    this.cache.delete(id);
    for (const [k, v] of this.tokenCache) if (v.userId === id) this.tokenCache.delete(k);
  }

  /* ───────── sessions ───────── */

  /**
   * The generation of the data: the sync epoch, which every restore rotates. Sessions and media keys
   * carry it, so after a restore every one issued before ends (also for an account whose numeric id
   * and session version the restored rows repeat). A new generation also empties the caches of
   * accounts and tokens of this replica: they describe the data before the restore.
   */
  async authGeneration(): Promise<string> {
    const g = this.generation;
    if (g && Date.now() - g.at < (this.opts.generationCacheMs ?? GENERATION_CACHE_MS)) return g.value;
    const value = await readSyncEpoch(this.db.kysely);
    if (g && g.value !== value) {
      this.cache.clear();
      this.tokenCache.clear();
    }
    this.generation = { value, at: Date.now() };
    return value;
  }

  /**
   * A session for the account: signed with the session secret; names the account by its numeric id
   * AND its stable uid, its session version and the generation of the data (REQ_AUTH_SESSION). A
   * numeric id alone never authenticates: a restore can make the same id name another account.
   */
  async issueSession(u: UserRow): Promise<{ token: string; maxAgeS: number }> {
    const maxAgeS = this.cfg.sessionDays * DAY_S;
    const token = await new SignJWT({ tv: u.token_version, role: u.role, uid: u.uid, gen: await this.authGeneration() })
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
    try {
      const { payload } = await jwtVerify(token, await this.key(), { issuer: SERVER.jwtIssuer, algorithms: [JWT_ALG] });
      const id = Number(payload.sub);
      if (!Number.isInteger(id)) return null;
      // Issued in another generation of the data (before a restore): ended
      if (payload['gen'] !== (await this.authGeneration())) return null;
      const u = await this.byId(id);
      if (!u || u.status !== 'active' || u.uid !== payload['uid'] || u.token_version !== Number(payload['tv'])) return null;
      this.touch(u.id);
      return u;
    } catch {
      return null;
    }
  }

  private async verifyApiToken(token: string): Promise<UserRow | null> {
    const hash = sha256(token);
    const hit = this.tokenCache.get(hash);
    let userId: number;
    if (hit && Date.now() - hit.at < API_TOKENS.cacheMs) userId = hit.userId;
    else {
      const t = await this.db.kysely.selectFrom('api_tokens').select(['id', 'user_id', 'expires_at', 'revoked_at']).where('token_hash', '=', hash).executeTakeFirst();
      if (!t || t.revoked_at || (t.expires_at && t.expires_at < nowIso())) return null;
      userId = Number(t.user_id);
      this.tokenCache.set(hash, { userId, tokenId: Number(t.id), at: Date.now() });
      void this.db.kysely.updateTable('api_tokens').set({ last_used_at: nowIso() }).where('id', '=', Number(t.id)).execute().catch(() => undefined);
    }
    const u = await this.byId(userId);
    if (!u || u.status !== 'active' || u.role !== 'user' || !u.api_access) return null;
    this.touch(u.id);
    return u;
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

  /**
   * Whether people may ask for an account now: REGISTRATION_ENABLED and a working mail server (read
   * fresh unless `cached`: the public configuration asks on every page load)
   */
  /** Forgets the cached answer (after the mail settings change) */
  forgetRegistrationCache(): void {
    this.registrationCache = null;
  }

  async registrationOpen(cached = false): Promise<boolean> {
    if (!this.cfg.registration) return false;
    if (cached && this.registrationCache && Date.now() - this.registrationCache.at < MAIL_SETTINGS.cacheMs) return this.registrationCache.value;
    const value = this.mailReady ? await this.mailReady().catch(() => false) : false;
    this.registrationCache = { at: Date.now(), value };
    return value;
  }

  /** A request for an account: a pending user the administrator approves (or rejects) */
  async register(body: Record<string, unknown>, ip: string): Promise<void> {
    if (!(await this.registrationOpen())) throw new AppError(403, 'registration-closed', 'New accounts cannot be requested on this server');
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
    const hash = await hashPassword(password);
    await this.db.kysely.transaction().execute(async (trx) => {
      await this.ensureFree(trx, username, profile.email, null);
      // The picture chosen with the request (REQ_AVATAR_SIGNUP): its token is used once, and the account takes the uid it was stored under
      const picture = this.avatars ? await this.avatars.claimRegistration(trx, body['avatarToken']) : null;
      const uid = picture?.userUid ?? newUid();
      const now = nowIso();
      const row = await trx
        .insertInto('users')
        .values({ uid, username, username_key: usernameKey(username), password_hash: hash, role: 'user', status: 'pending', ...profileColumns(profile), admin_notes: notes || null, locale, prefs: JSON.stringify(FIRST_STEPS), api_access: false, created_at: now, updated_at: now })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (picture && this.avatars) await this.avatars.bindRegistration(trx, Number(row.id), picture);
      // «We received your request», and the request to the administrator: one e-mail each, committed with the request (REQ_MAIL_ACCOUNTS)
      await this.mail?.requestReceived(trx, { uid, username, firstNames: profile.firstNames || null, lastNames: profile.lastNames || null, email: profile.email || null, locale });
    });
    this.outbox?.kick();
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
    await this.db.kysely
      .updateTable('users')
      .set({ password_hash: await hashPassword(next), token_version: u.token_version + 1, updated_at: nowIso() })
      .where('id', '=', u.id)
      .execute();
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
      // The administrator never gets first steps (REQ_ADMIN_NO_TUTORIAL)
      const first = !!row && u.role !== 'admin' && !isLocale(row.locale) && !prefs.setup;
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
      await this.ensureFree(trx, null, profile.email, u.id);
      await trx.updateTable('users').set({ ...profileColumns(profile), updated_at: nowIso() }).where('id', '=', u.id).execute();
    });
    this.forget(u.id);
    await this.audit.log(u, 'profile', '', ip);
    return (await this.byId(u.id, true)) as UserRow;
  }

  /**
   * The administrator's own profile (REQ_ADMIN_PROFILE): names, phone and e-mail (the address alerts of
   * the administration go to). The identity is the session's: a body naming an account, a username or
   * a role is refused, and nothing else of the account changes (its username and password live in .env).
   */
  async setAdminProfile(u: UserRow, body: Record<string, unknown>, ip: string): Promise<UserRow> {
    if (u.role !== 'admin') throw forbidden();
    for (const k of ['id', 'uid', 'userId', 'username', 'role', 'status', 'password']) if (k in body) throw new AppError(403, 'profile-identity', 'The identity of the account cannot change here', { params: { field: k } });
    const current = { firstNames: u.first_names ?? '', lastNames: u.last_names ?? '', birthDate: u.birth_date ?? '', phone: u.phone ?? '', email: u.email ?? '' };
    const merged: Record<string, unknown> = { ...current };
    for (const k of ['firstNames', 'lastNames', 'phone', 'email'] as const) if (k in body) merged[k] = body[k];
    const profile = readProfile(merged, { partial: true });
    await this.db.kysely.transaction().execute(async (trx) => {
      await this.ensureFree(trx, null, profile.email || null, u.id);
      await trx.updateTable('users').set({ ...profileColumns(profile), updated_at: nowIso() }).where('id', '=', u.id).where('role', '=', 'admin').execute();
    });
    this.forget(u.id);
    await this.audit.log(u, 'admin-profile', '', ip);
    return (await this.byId(u.id, true)) as UserRow;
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
      .executeTakeFirst()
      .catch(async () => {
        // MySQL has no RETURNING
        const back = await this.db.kysely.selectFrom('api_tokens').select('id').where('token_hash', '=', sha256(token)).executeTakeFirst();
        return back;
      });
    await this.audit.log(u, 'token-created', label, ip);
    return { token, info: { id: Number(r?.id ?? 0), name: label, prefix, createdAt: now, lastUsedAt: null, expiresAt: expires } };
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

  /* Password recovery by e-mail: services/passwordRecovery.ts (REQ_RECOVER_PASSWORD) */

  /* ───────── administration ───────── */

  /** Every user account and request (the administrator's own row is not listed) */
  async adminList(): Promise<AdminUser[]> {
    const rows = await this.db.kysely.selectFrom('users').selectAll().where('role', '=', 'user').orderBy('status').orderBy('username_key').execute();
    const storage = await this.db.kysely.selectFrom('attachments').select(['user_id', (eb) => eb.fn.sum<number>('size').as('bytes')]).groupBy('user_id').execute();
    const bytes = new Map(storage.map((s) => [Number(s.user_id), Number(s.bytes ?? 0)]));
    const plans = await this.db.kysely.selectFrom('plans').select(['user_id', 'document']).execute();
    const steps = new Map(plans.map((p) => [Number(p.user_id), parseJson<{ lines?: Array<{ steps?: unknown[] }> }>(p.document, {}).lines?.reduce((n, l) => n + (l.steps?.length ?? 0), 0) ?? 0]));
    const avatars = new Map((await this.db.kysely.selectFrom('user_avatars').select(['user_id', 'rev']).where('object_id', 'is not', null).execute()).map((a) => [Number(a.user_id), Number(a.rev)]));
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
        steps: steps.get(u.id) ?? 0,
        avatar: adminAvatarOf(u.id, avatars.get(u.id)),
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
    const mailLocale = isLocale(body['mailLocale']) ? body['mailLocale'] : null;
    await this.db.kysely.transaction().execute(async (trx) => {
      await this.ensureFree(trx, username, profile.email || null, null);
      const now = nowIso();
      const uid = newUid();
      await trx
        .insertInto('users')
        .values({ uid, username, username_key: usernameKey(username), password_hash: hash, role: 'user', status: 'active', ...profileColumns(profile), admin_notes: typeof body['notes'] === 'string' ? cleanNotes(body['notes']) || null : null, locale: null, prefs: JSON.stringify(FIRST_STEPS), api_access: body['apiAccess'] === true, created_at: now, updated_at: now, approved_at: now })
        .execute();
      const u = await this.byUsername(username, trx);
      if (u) await this.createPlan(trx, u.id, username);
      // «An account was made for you» — in the administrator's language (the person has not chosen one yet), committed with the account
      await this.mail?.created(trx, { uid, username, firstNames: profile.firstNames || null, email: profile.email || null, locale: null }, mailLocale);
    });
    this.outbox?.kick();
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
      profile = readProfile(({
	firstNames: u.first_names,
	lastNames: u.last_names,
	birthDate: u.birth_date,
	phone: u.phone,
	email: u.email,
	...body
}), { partial: true });
      Object.assign(set, profileColumns(profile));
    }
    if (typeof body['apiAccess'] === 'boolean') set.api_access = body['apiAccess'];
    if ('notes' in body) set.admin_notes = typeof body['notes'] === 'string' ? cleanNotes(body['notes']) || null : null;
    if (!Object.keys(set).length) return this.adminOne(u.username);
    await this.db.kysely.transaction().execute(async (trx) => {
      await this.ensureFree(trx, null, profile?.email ?? null, u.id);
      await trx.updateTable('users').set({ ...set, updated_at: nowIso() }).where('id', '=', u.id).execute();
    });
    this.forget(u.id);
    await this.audit.log(admin, 'admin-update', u.username, ip);
    return this.adminOne(u.username);
  }

  async adminPassword(admin: UserRow, id: number, password: unknown, ip: string): Promise<void> {
    const u = await this.target(id);
    if (typeof password !== 'string' || !adminPasswordOk(password)) throw unprocessable('password-policy', 'The password is not valid', { params: { rules: 'minLength' } });
    await this.db.kysely.updateTable('users').set({ password_hash: await hashPassword(password), token_version: u.token_version + 1, updated_at: nowIso() }).where('id', '=', u.id).execute();
    this.forget(u.id);
    await this.audit.log(admin, 'admin-password', u.username, ip);
  }

  async adminApprove(admin: UserRow, id: number, ip: string): Promise<AdminUser> {
    const u = await this.target(id);
    if (u.status !== 'pending') return this.adminOne(u.username);
    const approved = await this.db.kysely.transaction().execute(async (trx) => {
      // Only a pending request turns into an account (a second approval at the same time does nothing)
      const r = await trx.updateTable('users').set({ status: 'active', approved_at: nowIso(), updated_at: nowIso() }).where('id', '=', u.id).where('status', '=', 'pending').executeTakeFirst();
      if (!Number(r.numUpdatedRows ?? 0n)) return false;
      const has = await trx.selectFrom('plans').select('user_id').where('user_id', '=', u.id).executeTakeFirst();
      if (!has) await this.createPlan(trx, u.id, u.username);
      // The avatar of the request already belongs to this account (the request is the account): nothing to move.
      // «Your account is ready»: one e-mail for this transition, committed with it (REQ_MAIL_ACCOUNTS)
      await this.mail?.approved(trx, { uid: u.uid, username: u.username, firstNames: u.first_names, email: u.email, locale: isLocale(u.locale) ? u.locale : null });
      return true;
    });
    this.forget(u.id);
    if (approved) {
      this.outbox?.kick();
      await this.audit.log(admin, 'admin-approve', u.username, ip);
    }
    return this.adminOne(u.username);
  }

  async adminFreeze(admin: UserRow, id: number, frozen: boolean, ip: string): Promise<AdminUser> {
    const u = await this.target(id);
    if (u.status === 'pending') throw conflict('forbidden', 'Approve or reject the request first');
    await this.db.kysely
      .updateTable('users')
      .set(frozen ? { status: 'frozen', frozen_at: nowIso(), token_version: u.token_version + 1, updated_at: nowIso() } : { status: 'active', frozen_at: null, updated_at: nowIso() })
      .where('id', '=', u.id)
      .execute();
    this.forget(u.id);
    await this.audit.log(admin, frozen ? 'admin-freeze' : 'admin-unfreeze', u.username, ip);
    return this.adminOne(u.username);
  }

  /** Deletes an account and everything it owns (a rejected request too) */
  async adminDelete(admin: UserRow, id: number, ip: string, deleteData: (trx: Transaction<Database>, userId: number) => Promise<void>): Promise<string> {
    const u = await this.target(id);
    await this.db.kysely.transaction().execute(async (trx) => {
      await deleteData(trx, u.id);
      await trx.deleteFrom('users').where('id', '=', u.id).execute();
    });
    this.forget(u.id);
    await this.audit.log(admin, u.status === 'pending' ? 'admin-reject' : 'admin-delete', u.username, ip);
    return u.username;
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
