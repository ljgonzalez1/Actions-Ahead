import { ATTACHMENT_NAMES, NOTES, PRIVATE_LIMITS, SHARES, TAB_LIMITS, UID_PATTERN } from '@plan/config';
import { cleanNoteText } from '../policy.ts';
import type { ObjectSpec, Spec } from './spec.ts';

/**
 * Private sections of a full export (owner's request «Compartidos, notas, YAML y Word»): an
 * OPTIONAL root key `private:` of tasks.yaml, written only for the owner's own full download and
 * read back on re-import. It is separate from the plan data (lines, steps, tabs…): an assistant
 * never needs it, a plan without it is complete, and the plan validation ignores it.
 *
 *   private:
 *     shares:  history of share links: active, expired and revoked, with their tabs and instants
 *     notes:   independent notes, active and archived, with their identity and timestamps
 *     objects: authorised references to S3 objects (attachments, thumbnails, avatars) of the account
 *
 * Everything is sanitized when read (readPrivateSections): invisible and control characters are
 * removed, texts are NFC, every identifier, instant, hash, MIME type and storage key is checked;
 * an item with an invalid field is NOT imported (it is reported). Re-importing (mergePrivateSections)
 * upserts by share token / note uid / object uid, is idempotent, never deletes what the file omits
 * and never makes a revoked or expired link active again.
 */

export const PRIVATE_PROBLEM_CODES = [
  'private-invalid',
  'private-key-unknown',
  'private-limit',
  'private-duplicate',
  'private-required',
  'private-token-invalid',
  'private-uid-invalid',
  'private-instant-invalid',
  'private-text-empty',
  'private-text-too-long',
  'private-tabs-invalid',
  'private-position-invalid',
  'private-kind-invalid',
  'private-owner-invalid',
  'private-mime-invalid',
  'private-size-invalid',
  'private-sha256-invalid',
  'private-key-invalid',
  'private-object-unauthorised',
  'private-object-owner-unknown',
  'private-object-conflict',
] as const;
export type PrivateProblemCode = (typeof PRIVATE_PROBLEM_CODES)[number];

export interface PrivateProblem {
  code: PrivateProblemCode;
  path: Array<string | number>;
  params: Record<string, string | number>;
}

export interface ShareRecord {
  /** 16 characters [a-z0-9]: the identity of the link */
  token: string;
  label: string | null;
  /** Keys (or uids) of the tabs the link shows, or 'all' (the whole plan) */
  tabs: string[] | 'all';
  /** ISO instants (UTC, toISOString) */
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastSeenAt: string | null;
}

export interface NoteRecordDoc {
  uid: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  /** Archived notes are kept (and can be recovered): null = active */
  archivedAt: string | null;
  position: number | null;
}

export const OBJECT_OWNER_KINDS = ['step', 'line', 'plan', 'user'] as const;
export type ObjectOwnerKind = (typeof OBJECT_OWNER_KINDS)[number];
export const OBJECT_KINDS = ['document', 'image', 'thumbnail', 'avatar'] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export interface ObjectRef {
  uid: string;
  /** Uid of the element the object belongs to (step, line, plan, or the user for an avatar) */
  owner: string;
  ownerKind: ObjectOwnerKind;
  kind: ObjectKind;
  /** Display name */
  name: string;
  mime: string;
  sizeBytes: number;
  /** SHA-256 of the content, 64 lowercase hex characters */
  sha256: string;
  /** Storage key in the bucket (relative: «users/<uid>/documents/<sha256>-<timestamp>.pdf») */
  key: string;
  createdAt: string | null;
}

export interface PrivateSections {
  shares: ShareRecord[];
  notes: NoteRecordDoc[];
  objects: ObjectRef[];
}

export type ShareStatus = 'active' | 'expired' | 'revoked';

export type PrivateRef = { kind: 'share' | 'note' | 'object'; id: string };

export interface PrivateMergeReport {
  added: PrivateRef[];
  updated: PrivateRef[];
  unchanged: PrivateRef[];
  rejected: Array<PrivateRef & { code: PrivateProblemCode }>;
}

/** No private data */
export function createEmptyPrivateSections(): PrivateSections {
  return { shares: [], notes: [], objects: [] };
}

/* ───────────── Sanitizing ───────────── */

const problem = (code: PrivateProblemCode, path: Array<string | number>, params: Record<string, string | number> = {}): PrivateProblem => ({ code, path, params });
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/** Controls, invisible characters and bidirectional overrides (could disguise a text) */
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
/** Characters never kept in a displayed file name */
const NAME_REMOVE = /[\u0000-\u001f\u007f-\u009f<>:"|?*\\/]/g;

function cleanLine(v: string): string {
  return v
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** An ISO instant with its zone («2026-11-01T10:00:00Z», «…-03:00») → canonical UTC text, or null */
function readInstant(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  const m = ISO_INSTANT.exec(t);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const s = Number(m[6] ?? 0);
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth || h > 23 || mi > 59 || s > 59) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const TOKEN = SHARES.tokenPattern;
const TAB_REF = (v: string): boolean => (TAB_LIMITS.keyPattern.test(v) && v.length <= TAB_LIMITS.keyMax) || UID_PATTERN.test(v);
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const STORAGE_KEY_MAX = 1024;
const STORAGE_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** A relative storage key: segments of [A-Za-z0-9._-], no «.» or «..», no leading or doubled «/» */
export function isSafeStorageKey(v: unknown): boolean {
  if (typeof v !== 'string' || !v || v.length > STORAGE_KEY_MAX) return false;
  return v.split('/').every((seg) => STORAGE_SEGMENT.test(seg) && !/^\.+$/.test(seg));
}

const SHARE_KEYS = new Set(['token', 'label', 'tabs', 'created_at', 'expires_at', 'revoked_at', 'last_seen_at']);
const NOTE_KEYS = new Set(['uid', 'body', 'created_at', 'updated_at', 'archived_at', 'position']);
const OBJECT_KEYS = new Set(['uid', 'owner', 'owner_kind', 'kind', 'name', 'mime', 'size_bytes', 'sha256', 'key', 'created_at']);
const ROOT_KEYS = new Set(['shares', 'notes', 'objects']);

function unknownKeys(o: Record<string, unknown>, allowed: ReadonlySet<string>, path: Array<string | number>, out: PrivateProblem[]): void {
  for (const k of Object.keys(o)) if (!allowed.has(k)) out.push(problem('private-key-unknown', [...path, k], { key: k.slice(0, 60) }));
}

/** An optional instant: undefined/null → null; anything else must be valid */
function optionalInstant(o: Record<string, unknown>, key: string, path: Array<string | number>, out: PrivateProblem[]): { ok: boolean; value: string | null } {
  const v = own(o, key);
  if (v === undefined || v === null) return { ok: true, value: null };
  const r = readInstant(v);
  if (r === null) {
    out.push(problem('private-instant-invalid', [...path, key], { field: key, value: String(v).slice(0, 60) }));
    return { ok: false, value: null };
  }
  return { ok: true, value: r };
}

function requiredInstant(o: Record<string, unknown>, key: string, path: Array<string | number>, out: PrivateProblem[]): string | null {
  const v = own(o, key);
  if (v === undefined || v === null) {
    out.push(problem('private-required', [...path, key], { field: key }));
    return null;
  }
  const r = readInstant(v);
  if (r === null) out.push(problem('private-instant-invalid', [...path, key], { field: key, value: String(v).slice(0, 60) }));
  return r;
}

function readShare(raw: unknown, path: Array<string | number>, out: PrivateProblem[]): ShareRecord | null {
  if (!isPlainObject(raw)) {
    out.push(problem('private-invalid', path, { section: 'shares' }));
    return null;
  }
  const before = out.length;
  unknownKeys(raw, SHARE_KEYS, path, out);
  const unknownCount = out.length - before;
  const token = typeof own(raw, 'token') === 'string' ? String(own(raw, 'token')).trim() : '';
  if (!TOKEN.test(token)) out.push(problem('private-token-invalid', [...path, 'token'], { value: String(own(raw, 'token') ?? '').slice(0, 40) }));
  let label: string | null = null;
  const rawLabel = own(raw, 'label');
  if (rawLabel !== undefined && rawLabel !== null) {
    const l = typeof rawLabel === 'string' ? cleanLine(rawLabel) : '';
    if ([...l].length > SHARES.labelMax) out.push(problem('private-text-too-long', [...path, 'label'], { field: 'label', max: SHARES.labelMax }));
    else label = l || null;
  }
  let tabs: string[] | 'all' | null = null;
  const rawTabs = own(raw, 'tabs');
  if (rawTabs === 'all') tabs = 'all';
  else if (Array.isArray(rawTabs) && rawTabs.length > 0 && rawTabs.length <= TAB_LIMITS.tabs && rawTabs.every((t) => typeof t === 'string' && TAB_REF(t.trim()))) {
    const list = [...new Set(rawTabs.map((t) => String(t).trim()))];
    tabs = list;
  } else out.push(problem('private-tabs-invalid', [...path, 'tabs'], { max: TAB_LIMITS.tabs }));
  const createdAt = requiredInstant(raw, 'created_at', path, out);
  const expires = optionalInstant(raw, 'expires_at', path, out);
  const revoked = optionalInstant(raw, 'revoked_at', path, out);
  const seen = optionalInstant(raw, 'last_seen_at', path, out);
  // Unknown keys are reported but do not reject the item; any other problem does
  if (out.length - before > unknownCount || tabs === null || createdAt === null || !expires.ok || !revoked.ok || !seen.ok) return null;
  return { token, label, tabs, createdAt, expiresAt: expires.value, revokedAt: revoked.value, lastSeenAt: seen.value };
}

function readNote(raw: unknown, path: Array<string | number>, out: PrivateProblem[]): NoteRecordDoc | null {
  if (!isPlainObject(raw)) {
    out.push(problem('private-invalid', path, { section: 'notes' }));
    return null;
  }
  const before = out.length;
  unknownKeys(raw, NOTE_KEYS, path, out);
  const unknownCount = out.length - before;
  const uid = typeof own(raw, 'uid') === 'string' ? String(own(raw, 'uid')).trim() : '';
  if (!UID_PATTERN.test(uid)) out.push(problem('private-uid-invalid', [...path, 'uid'], { value: String(own(raw, 'uid') ?? '').slice(0, 70) }));
  const rawBody = own(raw, 'body');
  let body = '';
  if (typeof rawBody !== 'string') out.push(problem('private-required', [...path, 'body'], { field: 'body' }));
  else {
    body = cleanNoteText(rawBody);
    if (!body.trim()) out.push(problem('private-text-empty', [...path, 'body'], { field: 'body' }));
    else if ([...body].length > NOTES.bodyMax) out.push(problem('private-text-too-long', [...path, 'body'], { field: 'body', max: NOTES.bodyMax }));
  }
  const createdAt = requiredInstant(raw, 'created_at', path, out);
  const updatedAt = requiredInstant(raw, 'updated_at', path, out);
  const archived = optionalInstant(raw, 'archived_at', path, out);
  let position: number | null = null;
  const rawPos = own(raw, 'position');
  if (rawPos !== undefined && rawPos !== null) {
    if (typeof rawPos === 'number' && Number.isSafeInteger(rawPos) && rawPos >= 0) position = rawPos;
    else out.push(problem('private-position-invalid', [...path, 'position'], { value: String(rawPos).slice(0, 20) }));
  }
  if (out.length - before > unknownCount || createdAt === null || updatedAt === null) return null;
  return { uid, body, createdAt, updatedAt, archivedAt: archived.value, position };
}

function readObject(raw: unknown, path: Array<string | number>, out: PrivateProblem[]): ObjectRef | null {
  if (!isPlainObject(raw)) {
    out.push(problem('private-invalid', path, { section: 'objects' }));
    return null;
  }
  const before = out.length;
  unknownKeys(raw, OBJECT_KEYS, path, out);
  const unknownCount = out.length - before;
  const str = (k: string): string => (typeof own(raw, k) === 'string' ? String(own(raw, k)).trim() : '');
  const uid = str('uid');
  if (!UID_PATTERN.test(uid)) out.push(problem('private-uid-invalid', [...path, 'uid'], { value: String(own(raw, 'uid') ?? '').slice(0, 70) }));
  const owner = str('owner');
  if (!UID_PATTERN.test(owner)) out.push(problem('private-owner-invalid', [...path, 'owner'], { value: String(own(raw, 'owner') ?? '').slice(0, 70) }));
  const ownerKind = str('owner_kind');
  if (!(OBJECT_OWNER_KINDS as readonly string[]).includes(ownerKind)) out.push(problem('private-kind-invalid', [...path, 'owner_kind'], { field: 'owner_kind', value: ownerKind.slice(0, 20), allowed: OBJECT_OWNER_KINDS.join(', ') }));
  const kind = str('kind');
  if (!(OBJECT_KINDS as readonly string[]).includes(kind)) out.push(problem('private-kind-invalid', [...path, 'kind'], { field: 'kind', value: kind.slice(0, 20), allowed: OBJECT_KINDS.join(', ') }));
  const rawName = own(raw, 'name');
  const name = typeof rawName === 'string' ? cleanLine(rawName.replace(NAME_REMOVE, '')) : '';
  if (!name) out.push(problem('private-text-empty', [...path, 'name'], { field: 'name' }));
  else if ([...name].length > ATTACHMENT_NAMES.displayMax) out.push(problem('private-text-too-long', [...path, 'name'], { field: 'name', max: ATTACHMENT_NAMES.displayMax }));
  const mime = str('mime').toLowerCase();
  if (!MIME.test(mime)) out.push(problem('private-mime-invalid', [...path, 'mime'], { value: mime.slice(0, 60) }));
  const size = own(raw, 'size_bytes');
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) out.push(problem('private-size-invalid', [...path, 'size_bytes'], { value: String(size).slice(0, 20) }));
  const sha256 = str('sha256').toLowerCase();
  if (!SHA256.test(sha256)) out.push(problem('private-sha256-invalid', [...path, 'sha256'], { value: sha256.slice(0, 70) }));
  const key = str('key');
  if (!isSafeStorageKey(key)) out.push(problem('private-key-invalid', [...path, 'key'], { value: key.slice(0, 80) }));
  const created = optionalInstant(raw, 'created_at', path, out);
  if (out.length - before > unknownCount) return null;
  return { uid, owner, ownerKind: ownerKind as ObjectOwnerKind, kind: kind as ObjectKind, name, mime, sizeBytes: size as number, sha256, key, createdAt: created.value };
}

/**
 * The `private:` key of a file → sanitized sections and the problems found. A missing key (undefined
 * or null) is no private data. Invalid items are left out; duplicated tokens or uids keep the first.
 */
export function readPrivateSections(raw: unknown, path: Array<string | number> = ['private']): { sections: PrivateSections; problems: PrivateProblem[] } {
  const problems: PrivateProblem[] = [];
  const sections: PrivateSections = { shares: [], notes: [], objects: [] };
  if (raw === undefined || raw === null) return { sections, problems };
  if (!isPlainObject(raw)) return { sections, problems: [problem('private-invalid', path, { section: 'private' })] };
  unknownKeys(raw, ROOT_KEYS, path, problems);

  const list = (key: 'shares' | 'notes' | 'objects', max: number): unknown[] => {
    const v = own(raw, key);
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      problems.push(problem('private-invalid', [...path, key], { section: key }));
      return [];
    }
    if (v.length > max) problems.push(problem('private-limit', [...path, key], { section: key, max }));
    return v.slice(0, max);
  };

  const tokens = new Set<string>();
  list('shares', PRIVATE_LIMITS.shares).forEach((item, i) => {
    const s = readShare(item, [...path, 'shares', i], problems);
    if (!s) return;
    if (tokens.has(s.token)) {
      problems.push(problem('private-duplicate', [...path, 'shares', i, 'token'], { section: 'shares', id: s.token }));
      return;
    }
    tokens.add(s.token);
    sections.shares.push(s);
  });
  const noteUids = new Set<string>();
  list('notes', PRIVATE_LIMITS.notes).forEach((item, i) => {
    const n = readNote(item, [...path, 'notes', i], problems);
    if (!n) return;
    if (noteUids.has(n.uid)) {
      problems.push(problem('private-duplicate', [...path, 'notes', i, 'uid'], { section: 'notes', id: n.uid }));
      return;
    }
    noteUids.add(n.uid);
    sections.notes.push(n);
  });
  const objectUids = new Set<string>();
  list('objects', PRIVATE_LIMITS.objects).forEach((item, i) => {
    const o = readObject(item, [...path, 'objects', i], problems);
    if (!o) return;
    if (objectUids.has(o.uid)) {
      problems.push(problem('private-duplicate', [...path, 'objects', i, 'uid'], { section: 'objects', id: o.uid }));
      return;
    }
    objectUids.add(o.uid);
    sections.objects.push(o);
  });
  return { sections, problems };
}

/* ───────────── Status, rendering ───────────── */

const msOf = (now: Date | number): number => (typeof now === 'number' ? now : now.getTime());

/** A link is revoked once it has a revocation, expired once its expiry passed (inclusive), active otherwise */
export function describeShareStatus(share: Pick<ShareRecord, 'expiresAt' | 'revokedAt'>, now: Date | number): ShareStatus {
  if (share.revokedAt) return 'revoked';
  if (share.expiresAt && Date.parse(share.expiresAt) <= msOf(now)) return 'expired';
  return 'active';
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Sections → plain object for the YAML of a full export: snake_case keys in a fixed order, nulls
 * written explicitly, lists in a stable order (shares and objects by creation, notes by position).
 */
export function renderPrivateSections(sections: PrivateSections): Record<string, unknown> {
  const shares = [...sections.shares].sort((a, b) => byText(a.createdAt, b.createdAt) || byText(a.token, b.token));
  const notes = [...sections.notes].sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) || byText(a.createdAt, b.createdAt) || byText(a.uid, b.uid));
  const objects = [...sections.objects].sort((a, b) => byText(a.createdAt ?? '', b.createdAt ?? '') || byText(a.uid, b.uid));
  return {
    shares: shares.map((s) => ({ token: s.token, label: s.label, tabs: s.tabs === 'all' ? 'all' : [...s.tabs], created_at: s.createdAt, expires_at: s.expiresAt, revoked_at: s.revokedAt, last_seen_at: s.lastSeenAt })),
    notes: notes.map((n) => ({ uid: n.uid, body: n.body, created_at: n.createdAt, updated_at: n.updatedAt, archived_at: n.archivedAt, position: n.position })),
    objects: objects.map((o) => ({ uid: o.uid, owner: o.owner, owner_kind: o.ownerKind, kind: o.kind, name: o.name, mime: o.mime, size_bytes: o.sizeBytes, sha256: o.sha256, key: o.key, created_at: o.createdAt })),
  };
}

/* ───────────── Re-import ───────────── */

const earlier = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : Date.parse(a) <= Date.parse(b) ? a : b);
const later = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : Date.parse(a) >= Date.parse(b) ? a : b);

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The tabs of a link after a re-import: never wider than what it already shows (narrowing is allowed) */
function narrowTabs(current: string[] | 'all', incoming: string[] | 'all'): string[] | 'all' {
  if (current === 'all') return incoming === 'all' ? 'all' : [...incoming];
  if (incoming === 'all') return [...current];
  const kept = current.filter((t) => incoming.includes(t));
  return kept.length ? kept : [...current];
}

function mergeShare(current: ShareRecord, incoming: ShareRecord, now: number): ShareRecord {
  if (describeShareStatus(current, now) !== 'active') {
    // History stays history: only a revocation the stored link lacks is added (it narrows)
    return current.revokedAt || !incoming.revokedAt ? current : { ...current, revokedAt: incoming.revokedAt };
  }
  return {
    token: current.token,
    label: incoming.label,
    tabs: narrowTabs(current.tabs, incoming.tabs),
    createdAt: earlier(current.createdAt, incoming.createdAt) ?? current.createdAt,
    expiresAt: earlier(current.expiresAt, incoming.expiresAt),
    revokedAt: incoming.revokedAt,
    lastSeenAt: later(current.lastSeenAt, incoming.lastSeenAt),
  };
}

export interface PrivateMergeOptions {
  now: Date | number;
  /** Uid of the account: object keys must be under «users/<userUid>/» */
  userUid?: string;
  /** Uids of the elements that exist in the account (steps, lines, plan, user): an object must belong to one */
  knownOwnerUids: ReadonlySet<string>;
}

/**
 * Re-import of the private sections into what the account already has. Upsert by share token,
 * note uid and object uid; what the file omits is kept; the same export imported twice changes
 * nothing the second time.
 *  · Shares never come back to life: a stored revoked or expired link keeps its state (a file can
 *    only add a revocation); a link that arrives revoked or expired is imported as history; an active
 *    link keeps the EARLIER expiry, its label is taken from the file and its tabs are never widened.
 *  · Notes: the version with the newer `updated_at` wins (identity and creation are kept).
 *  · Objects: only authorised references are imported (key under the account's prefix, owner that
 *    exists); a stored object is never repointed to another key, hash or owner (conflict), only its
 *    display name can change.
 */
export function mergePrivateSections(current: PrivateSections, incoming: PrivateSections, opts: PrivateMergeOptions): { sections: PrivateSections; report: PrivateMergeReport } {
  const now = msOf(opts.now);
  const report: PrivateMergeReport = { added: [], updated: [], unchanged: [], rejected: [] };

  const shares = current.shares.map((s) => ({ ...s, tabs: s.tabs === 'all' ? ('all' as const) : [...s.tabs] }));
  const shareAt = new Map(shares.map((s, i) => [s.token, i]));
  for (const inc of incoming.shares) {
    const ref: PrivateRef = { kind: 'share', id: inc.token };
    const i = shareAt.get(inc.token);
    if (i === undefined) {
      if (shares.length >= PRIVATE_LIMITS.shares) {
        report.rejected.push({ ...ref, code: 'private-limit' });
        continue;
      }
      shareAt.set(inc.token, shares.length);
      shares.push({ ...inc, tabs: inc.tabs === 'all' ? 'all' : [...inc.tabs] });
      report.added.push(ref);
      continue;
    }
    const before = shares[i] as ShareRecord;
    const next = mergeShare(before, inc, now);
    if (sameValue(before, next)) report.unchanged.push(ref);
    else {
      shares[i] = next;
      report.updated.push(ref);
    }
  }

  const notes = current.notes.map((n) => ({ ...n }));
  const noteAt = new Map(notes.map((n, i) => [n.uid, i]));
  for (const inc of incoming.notes) {
    const ref: PrivateRef = { kind: 'note', id: inc.uid };
    const i = noteAt.get(inc.uid);
    if (i === undefined) {
      if (notes.length >= PRIVATE_LIMITS.notes) {
        report.rejected.push({ ...ref, code: 'private-limit' });
        continue;
      }
      noteAt.set(inc.uid, notes.length);
      notes.push({ ...inc });
      report.added.push(ref);
      continue;
    }
    const before = notes[i] as NoteRecordDoc;
    if (Date.parse(inc.updatedAt) > Date.parse(before.updatedAt)) {
      const next: NoteRecordDoc = { uid: before.uid, body: inc.body, createdAt: earlier(before.createdAt, inc.createdAt) ?? before.createdAt, updatedAt: inc.updatedAt, archivedAt: inc.archivedAt, position: inc.position ?? before.position };
      if (sameValue(before, next)) report.unchanged.push(ref);
      else {
        notes[i] = next;
        report.updated.push(ref);
      }
    } else report.unchanged.push(ref);
  }

  const objects = current.objects.map((o) => ({ ...o }));
  const objectAt = new Map(objects.map((o, i) => [o.uid, i]));
  const prefix = opts.userUid ? `users/${opts.userUid}/` : null;
  for (const inc of incoming.objects) {
    const ref: PrivateRef = { kind: 'object', id: inc.uid };
    if (prefix !== null && !inc.key.startsWith(prefix)) {
      report.rejected.push({ ...ref, code: 'private-object-unauthorised' });
      continue;
    }
    const ownerKnown = opts.knownOwnerUids.has(inc.owner) || (inc.ownerKind === 'user' && opts.userUid !== undefined && inc.owner === opts.userUid);
    if (!ownerKnown) {
      report.rejected.push({ ...ref, code: 'private-object-owner-unknown' });
      continue;
    }
    const i = objectAt.get(inc.uid);
    if (i === undefined) {
      if (objects.length >= PRIVATE_LIMITS.objects) {
        report.rejected.push({ ...ref, code: 'private-limit' });
        continue;
      }
      objectAt.set(inc.uid, objects.length);
      objects.push({ ...inc });
      report.added.push(ref);
      continue;
    }
    const before = objects[i] as ObjectRef;
    const identityChanged = before.key !== inc.key || before.sha256 !== inc.sha256 || before.owner !== inc.owner || before.ownerKind !== inc.ownerKind || before.kind !== inc.kind || before.sizeBytes !== inc.sizeBytes || before.mime !== inc.mime;
    if (identityChanged) {
      report.rejected.push({ ...ref, code: 'private-object-conflict' });
      continue;
    }
    if (before.name === inc.name) report.unchanged.push(ref);
    else {
      objects[i] = { ...before, name: inc.name };
      report.updated.push(ref);
    }
  }

  return { sections: { shares, notes, objects }, report };
}

/* ───────────── Format spec ───────────── */

const instant = (desc: string, required = false): Spec =>
  required
    ? { kind: 'string', desc: `${desc} (ISO instant with its zone)`, examples: ['2026-11-01T10:00:00Z'] }
    : {
        kind: 'union',
        desc: `${desc} (ISO instant with its zone, or null)`,
        of: [
          { kind: 'string', desc: 'ISO instant', examples: ['2026-11-01T10:00:00Z'] },
          { kind: 'any', desc: 'null' },
        ],
      };

const SHARE_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Share link',
  desc: 'A share link of the account (active, expired or revoked): re-importing never makes a revoked or expired link active again',
  required: ['token', 'tabs', 'created_at'],
  fields: {
    token: { kind: 'string', desc: 'Identity of the link: 16 characters [a-z0-9]' },
    label: {
      kind: 'union',
      desc: `Name of the link (up to ${SHARES.labelMax} characters), or null`,
      of: [
        { kind: 'string', desc: 'Name' },
        { kind: 'any', desc: 'null' },
      ],
    },
    tabs: {
      kind: 'union',
      desc: 'Tabs the link shows: a list of tab keys, or all',
      of: [
        { kind: 'string', desc: 'all = the whole plan', enum: ['all'] },
        { kind: 'list', desc: 'Tab keys', of: { kind: 'string', desc: 'Tab key' } },
      ],
    },
    created_at: instant('Creation', true),
    expires_at: instant('Expiry'),
    revoked_at: instant('Revocation'),
    last_seen_at: instant('Last visit'),
  },
};

const NOTE_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Note',
  desc: 'An independent note of the account (active, or archived when archived_at is set)',
  required: ['uid', 'body', 'created_at', 'updated_at'],
  fields: {
    uid: { kind: 'uid', desc: 'Identity of the note (64 characters [A-Za-z0-9])' },
    body: { kind: 'string', desc: `Text of the note (up to ${NOTES.bodyMax} characters)` },
    created_at: instant('Creation', true),
    updated_at: instant('Last change', true),
    archived_at: instant('Archived'),
    position: {
      kind: 'union',
      desc: 'Position in the list (0 or more), or null',
      of: [
        { kind: 'number', desc: 'Position', integer: true, min: 0 },
        { kind: 'any', desc: 'null' },
      ],
    },
  },
};

const OBJECT_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Stored object',
  desc: 'An authorised reference to an S3 object of the account (attachment, thumbnail or avatar)',
  required: ['uid', 'owner', 'owner_kind', 'kind', 'name', 'mime', 'size_bytes', 'sha256', 'key'],
  fields: {
    uid: { kind: 'uid', desc: 'Identity of the object (64 characters [A-Za-z0-9])' },
    owner: { kind: 'uid', desc: 'Uid of the step, line, plan or user the object belongs to' },
    owner_kind: { kind: 'string', desc: 'What the owner is', enum: OBJECT_OWNER_KINDS },
    kind: { kind: 'string', desc: 'Kind of object', enum: OBJECT_KINDS },
    name: { kind: 'string', desc: `Display name (up to ${ATTACHMENT_NAMES.displayMax} characters)` },
    mime: { kind: 'string', desc: 'MIME type', examples: ['application/pdf', 'image/webp'] },
    size_bytes: { kind: 'number', desc: 'Size in bytes', integer: true, min: 0 },
    sha256: { kind: 'string', desc: 'SHA-256 of the content (64 lowercase hex characters)' },
    key: { kind: 'string', desc: 'Storage key, relative to the bucket (users/<uid>/…)', examples: ['users/<uid>/documents/<sha256>-<timestamp>.pdf'] },
    created_at: instant('Creation'),
  },
};

export const PRIVATE_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Private sections',
  desc: 'Owner-only data of a full export, separate from the plan: share-link history, notes and authorised object references. Optional; assistants never write it',
  fields: {
    shares: { kind: 'list', desc: `Share links (at most ${PRIVATE_LIMITS.shares})`, of: SHARE_SPEC },
    notes: { kind: 'list', desc: `Notes, active and archived (at most ${PRIVATE_LIMITS.notes})`, of: NOTE_SPEC },
    objects: { kind: 'list', desc: `Object references (at most ${PRIVATE_LIMITS.objects})`, of: OBJECT_SPEC },
  },
  aliases: { links: 'shares', enlaces: 'shares', compartidos: 'shares', notas: 'notes', archivos: 'objects', files: 'objects', attachments: 'objects', adjuntos: 'objects' },
};
