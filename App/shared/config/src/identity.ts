/**
 * Identifiers, accounts and sessions.
 */

/* ───────────── Internal identifiers (uid) ───────────── */

/** Every plan, line, step and attachment gets a random uid of this length */
export const UID_LENGTH = 64;
/** Characters a uid is made of: [A-Za-z0-9] */
export const UID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const UID_PATTERN = /^[A-Za-z0-9]{64}$/;
/** How many times a new uid is drawn again when it collides with an existing one */
export const UID_MAX_ATTEMPTS = 32;

/* ───────────── Readable keys (ids used in references) ───────────── */

/** Step key: starts with a letter; uppercase letters, digits and «_» */
export const STEP_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
export const STEP_KEY_MAX = 48;
/** Line key: uppercase letters and digits */
export const LINE_KEY_PATTERN = /^[A-Z][A-Z0-9]*$/;
export const LINE_KEY_MIN = 2;
export const LINE_KEY_MAX = 6;
/** Length of a key suggested from a one-word line name («Travel» → TRA) */
export const LINE_KEY_SUGGESTED = 3;

/* ───────────── Usernames ───────────── */

export const USERNAME_POLICY = {
  /**
   * Allowed characters of the usernames people choose (account requests). The administrator (and
   * .env) may use any name without control or invisible characters (adminUsernameProblems), up to
   * maxLength. Usernames never change: they identify the account.
   */
  pattern: /^[A-Za-z0-9._-]+$/,
  /** Human-readable version of the allowed characters (shown in messages) */
  allowed: 'A-Z a-z 0-9 . _ -',
  minLength: 2,
  maxLength: 64,
  /** A name made only of dots («.», «..») would be confusing in file names */
  rejectOnlyDots: true,
} as const;

/* ───────────── Passwords ───────────── */

/**
 * Policy for the passwords users choose themselves (Settings → Change password).
 * It does NOT apply to the administrator (whose password lives in .env) nor to passwords the
 * administrator sets for an account.
 */
export const PASSWORD_POLICY = {
  minLength: 8,
  /** Upper bound to keep hashing cheap (passwords are pre-hashed, so bcrypt's 72-byte limit does not apply) */
  maxLength: 256,
  requireUppercase: true,
  requireLowercase: true,
  requireSymbol: true,
  /** At least this many digits… */
  minDigits: 2,
  /** …and at least two of them must not be next to each other («a1b2» passes, «ab12» does not) */
  digitsNotAdjacent: true,
  /** Characters that are never accepted */
  forbiddenChars: ['\\', '(', ')', '/', '`'],
  /** The first and the last character cannot be symbols */
  noSymbolAtEdges: true,
} as const;

/** What counts as a symbol in a password: anything that is not a letter, a digit or a space */
export const PASSWORD_SYMBOL = /[^\p{L}\p{N}\s]/u;
export const PASSWORD_UPPER = /\p{Lu}/u;
export const PASSWORD_LOWER = /\p{Ll}/u;
export const PASSWORD_DIGIT = /[0-9]/;

/** Upper bound for any password accepted at login (including the administrator's) */
export const LOGIN_PASSWORD_MAX = 1000;

/* ───────────── Sessions ───────────── */

export const SESSION_DAYS_DEFAULT = 30;
export const SESSION_DAYS_MIN = 1;
export const SESSION_DAYS_MAX = 365;
export const SESSION_COOKIE = 'ap_session';
/** Minimum length of JWT_SECRET when it is set in .env */
export const JWT_SECRET_MIN = 32;

export type Role = 'admin' | 'user';

/* ───────────── Accounts (v5) ───────────── */

/**
 * pending: asked for with the registration form, waiting for the administrator.
 * active: can sign in. frozen: cannot sign in (its data is kept).
 */
export type AccountStatus = 'pending' | 'active' | 'frozen';
export const ACCOUNT_STATUSES: readonly AccountStatus[] = ['pending', 'active', 'frozen'];

/**
 * Fields of an account. The administrator (from .env) has none of them: only a username and a
 * password. Every other account has them all (the notes are optional).
 */
export const PROFILE_POLICY = {
  /** Given names and family names: letters (any script), spaces, apostrophes, hyphens and dots */
  namePattern: /^[\p{L}\p{M}][\p{L}\p{M} '’.-]*$/u,
  nameMax: 80,
  /** Phone numbers: an optional «+», then digits, spaces, hyphens, dots and parentheses */
  phonePattern: /^\+?[0-9 ().-]+$/,
  phoneDigitsMin: 6,
  phoneDigitsMax: 15,
  /** E-mail addresses (a pragmatic subset of RFC 5322) */
  emailPattern: /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/,
  emailMax: 254,
  /** Birth dates are accepted from this day until today */
  birthMin: '1900-01-01',
  /** Notes for the administrator written when asking for an account */
  notesMax: 1000,
} as const;

/* ───────────── Access tokens for apps (v5) ───────────── */

/**
 * Native apps (phones, tablets, computers) sign in with «Authorization: Bearer <token>». Tokens
 * are random, shown once, stored hashed, and can be revoked from the site. An account needs the
 * «apps» permission (granted by the administrator) to create them.
 */
export const API_TOKENS = {
  /** Visible prefix of the tokens (helps secret scanners) */
  prefix: 'apt_',
  /** Random bytes of a token (encoded in base64url) */
  bytes: 32,
  maxPerUser: 20,
  /** Default lifetime in days (0 = no expiry) */
  defaultDays: 365,
  maxDays: 3650,
  nameMax: 60,
  /** A verified token is trusted this long before the database is checked again */
  cacheMs: 30_000,
} as const;

/** Profile photo upload limits and the format stored by the API. */
export const AVATAR = {
  maxBytes: 3 * 1024 * 1024,
  maxPixels: 20_000_000,
  maxSide: 256,
  mime: 'image/webp',
} as const;

/* ───────────── Password reset ───────────── */

export const PASSWORD_RESET = {
  /** A reset link is valid this long */
  ttlMinutes: 60,
  /** Random bytes of a reset token */
  bytes: 32,
  /** Requests per account and hour */
  maxPerHour: 3,
} as const;
