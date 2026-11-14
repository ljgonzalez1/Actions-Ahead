import { LOGIN_PASSWORD_MAX, PASSWORD_DIGIT, PASSWORD_LOWER, PASSWORD_POLICY, PASSWORD_SYMBOL, PASSWORD_UPPER, PROFILE_POLICY, USERNAME_POLICY } from '@plan/config';

/**
 * Account rules shared by the browser (instant feedback) and the server (the one that decides).
 */

export type PasswordRule = 'minLength' | 'maxLength' | 'uppercase' | 'lowercase' | 'symbol' | 'digits' | 'edges' | 'forbidden';
export type UsernameRule = 'chars' | 'length' | 'dots';

const CONTROL = /[\u0000-\u001f\u007f]/;
/** Characters a username of the administrator may not have: controls, line breaks and invisible ones */
const USERNAME_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

/** Rules a password chosen by its own user breaks (empty = it is accepted) */
export function passwordProblems(pw: string, policy: typeof PASSWORD_POLICY = PASSWORD_POLICY): PasswordRule[] {
  const out: PasswordRule[] = [];
  const chars = [...pw];
  if (chars.length < policy.minLength) out.push('minLength');
  if (chars.length > policy.maxLength) out.push('maxLength');
  if (policy.requireUppercase && !PASSWORD_UPPER.test(pw)) out.push('uppercase');
  if (policy.requireLowercase && !PASSWORD_LOWER.test(pw)) out.push('lowercase');
  if (policy.requireSymbol && !chars.some((c) => PASSWORD_SYMBOL.test(c))) out.push('symbol');
  const digitAt = chars.flatMap((c, i) => (PASSWORD_DIGIT.test(c) ? [i] : []));
  const spread = digitAt.length >= 2 && digitAt.some((p, i) => i > 0 && p - (digitAt[i - 1] ?? p) > 1);
  if (digitAt.length < policy.minDigits || (policy.digitsNotAdjacent && !spread)) out.push('digits');
  const first = chars[0] ?? '';
  const last = chars[chars.length - 1] ?? '';
  if (policy.noSymbolAtEdges && chars.length && (PASSWORD_SYMBOL.test(first) || PASSWORD_SYMBOL.test(last))) out.push('edges');
  if (chars.some((c) => (policy.forbiddenChars as readonly string[]).includes(c)) || CONTROL.test(pw)) out.push('forbidden');
  return out;
}

/** A password the administrator sets for someone: only sanity limits (no policy) */
export function adminPasswordOk(pw: string): boolean {
  const n = [...pw].length;
  return n > 0 && n <= PASSWORD_POLICY.maxLength && !CONTROL.test(pw);
}

/** Any password typed at the login form */
export function loginPasswordOk(pw: unknown): pw is string {
  return typeof pw === 'string' && pw.length > 0 && pw.length <= LOGIN_PASSWORD_MAX;
}

/** Rules a username chosen by the person (account request) breaks (empty = it is accepted) */
export function usernameProblems(name: string): UsernameRule[] {
  const out: UsernameRule[] = [];
  if (!USERNAME_POLICY.pattern.test(name)) out.push('chars');
  if (name.length < USERNAME_POLICY.minLength || name.length > USERNAME_POLICY.maxLength) out.push('length');
  if (USERNAME_POLICY.rejectOnlyDots && /^\.+$/.test(name)) out.push('dots');
  return out;
}

/**
 * Usernames the administrator chooses (and the ones of .env): the rules people follow when they
 * ask for an account do not apply («Ana María», «ana@casa», «Ñ» are fine). Only what would make
 * the account impossible to sign in to is refused: an empty or too long name, line breaks,
 * control or invisible characters, spaces at the edges or several spaces together (the sign-in
 * form removes them). A username can never be changed: it identifies the account.
 */
export function adminUsernameProblems(name: string): UsernameRule[] {
  const out: UsernameRule[] = [];
  const n = [...name].length;
  if (n < 1 || n > USERNAME_POLICY.maxLength) out.push('length');
  if (USERNAME_UNSAFE.test(name) || name !== name.trim() || /\s\s/.test(name) || /\s/.test(name.replace(/ /g, '')) || name !== name.normalize('NFC')) out.push('chars');
  return out;
}

/** Usernames are unique without regard to case («Ana» and «ana» are the same account) */
export const usernameKey = (name: string): string => name.normalize('NFC').trim().toLowerCase();

/* ───────────── Account fields ───────────── */

/** Fields every account has (the administrator from .env has none of them) */
export interface ProfileFields {
  firstNames: string;
  lastNames: string;
  /** YYYY-MM-DD */
  birthDate: string;
  phone: string;
  email: string;
}

export type ProfileField = keyof ProfileFields;
export type ProfileRule = 'required' | 'chars' | 'length' | 'format' | 'range';
export type ProfileProblems = Partial<Record<ProfileField, ProfileRule>>;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Today as YYYY-MM-DD (local) */
export function todayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** Spaces collapsed, ends trimmed (what is stored) */
/**
 * Text of a profile field: NFC, without control characters nor invisible format characters
 * (zero-width spaces and joiners, direction marks and overrides, byte order marks), with spaces
 * collapsed.
 */
export function cleanProfileText(v: string): string {
  return v
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|\udb40[\udc00-\udc7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Free text of several lines (the notes of a request for an account, the administrator's notes):
 * NFC, line breaks as «\n», without control characters (tabs become spaces) nor invisible format
 * characters, without trailing spaces, at most three line breaks in a row, cut at `max` characters.
 */
export function cleanNotes(v: string, max: number = PROFILE_POLICY.notesMax): string {
  const text = v
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|\udb40[\udc00-\udc7f]/g, '')
    .replace(/[ \u00a0]+$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  return [...text].slice(0, max).join('').trim();
}

/**
 * The text of a note (APP_NOTAS): plain text as written — line breaks as «\n», tabs and blank
 * lines kept — without control characters nor invisible format characters (bidirectional
 * overrides could disguise it), in NFC, without trailing spaces at the end. Not cut: the length is
 * checked apart (a note too long is refused, never shortened in silence).
 */
export function cleanNoteText(v: string): string {
  return v
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|\udb40[\udc00-\udc7f]/g, '')
    .trimEnd();
}

/** Phone numbers are stored with the user's spacing, but compared by their digits */
export const phoneDigits = (v: string): string => v.replace(/\D/g, '');

/** E-mail addresses are unique without regard to case */
export const emailKey = (v: string): string => v.trim().toLowerCase();

function nameRule(v: string): ProfileRule | null {
  if (!v) return 'required';
  if ([...v].length > PROFILE_POLICY.nameMax) return 'length';
  return PROFILE_POLICY.namePattern.test(v) ? null : 'chars';
}

/** Problems of each field (empty object = everything is valid). Texts must be cleaned first */
export function profileProblems(f: ProfileFields, now: Date = new Date()): ProfileProblems {
  const out: ProfileProblems = {};
  const first = nameRule(f.firstNames);
  if (first) out.firstNames = first;
  const last = nameRule(f.lastNames);
  if (last) out.lastNames = last;
  if (!f.birthDate) out.birthDate = 'required';
  else {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f.birthDate);
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
    if (!m || !d || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) out.birthDate = 'format';
    else if (f.birthDate < PROFILE_POLICY.birthMin || f.birthDate > todayIso(now)) out.birthDate = 'range';
  }
  if (!f.phone) out.phone = 'required';
  else {
    const digits = phoneDigits(f.phone).length;
    if (!PROFILE_POLICY.phonePattern.test(f.phone)) out.phone = 'chars';
    else if (digits < PROFILE_POLICY.phoneDigitsMin || digits > PROFILE_POLICY.phoneDigitsMax) out.phone = 'length';
  }
  if (!f.email) out.email = 'required';
  else if (f.email.length > PROFILE_POLICY.emailMax) out.email = 'length';
  else if (!PROFILE_POLICY.emailPattern.test(f.email)) out.email = 'format';
  return out;
}

/** Sanitize an assistant request without changing meaningful spaces, line breaks or wording. */
export function cleanAssistantRequest(value: string): string {
  return value.normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '');
}

/** Check the cleaned text in code points, including characters represented by surrogate pairs. */
export function assistantTextFits(cleaned: string, limit: number): boolean {
  return cleaned.length <= limit || [...cleaned].length <= limit;
}
