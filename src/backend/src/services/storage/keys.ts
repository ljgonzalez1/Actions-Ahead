import { STORAGE_KEYS } from '@plan/config';
import type { StorageObjectKind } from '@plan/core';
import { userPrefix } from './objectStore.ts';

/**
 * Keys of stored objects (AP2_S3_CLAVES_USUARIO):
 *
 *   users/{userUid}/documents/{sha256}-{timestamp}.{ext}    the file attached to a step or a line
 *   users/{userUid}/thumbnails/{sha256}-{timestamp}.{ext}   its square thumbnail
 *   users/{userUid}/avatars/{sha256}-{timestamp}.{ext}      a profile picture
 *
 * `sha256` is the hash of the bytes of that very object (the thumbnail has its own) and `timestamp`
 * the UTC creation time with millisecond precision («YYYYMMDDTHHmmssSSSZ»). A key is reserved in
 * PostgreSQL (unique per store) before the object is written; a collision takes the next millisecond.
 */

export type KeyedKind = Exclude<StorageObjectKind, 'stray'>;

const TIMESTAMP = /^\d{8}T\d{9}Z$/;
const UID = /^[A-Za-z0-9]{64}$/;
const HASH = /^[0-9a-f]{64}$/;
const EXT = /^[a-z0-9]{1,8}$/;

/** «20261109T214531123Z» for 2026-11-09T21:45:31.123Z */
export function formatKeyTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace('.', '');
}

/** The time of a key timestamp (NaN when it is not one) */
export function parseKeyTimestamp(stamp: string): number {
  if (!TIMESTAMP.test(stamp)) return Number.NaN;
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}.${stamp.slice(15, 18)}Z`;
  return Date.parse(iso);
}

export function buildObjectKey(userUid: string, kind: KeyedKind, sha256: string, createdMs: number, ext: string): string {
  if (!UID.test(userUid)) throw new Error('Invalid user uid for an object key');
  if (!HASH.test(sha256)) throw new Error('Invalid hash for an object key');
  const cleanExt = ext.toLowerCase().replace(/^\./, '');
  if (!EXT.test(cleanExt)) throw new Error('Invalid extension for an object key');
  return `${userPrefix(userUid)}${STORAGE_KEYS.folders[kind]}/${sha256}-${formatKeyTimestamp(createdMs)}.${cleanExt}`;
}

export interface ParsedKey {
  userUid: string;
  kind: KeyedKind;
  sha256: string;
  createdMs: number;
  ext: string;
}

/** The parts of a key written by this version (null for anything else: an older layout, a stray object) */
export function parseObjectKey(key: string): ParsedKey | null {
  const m = /^users\/([A-Za-z0-9]{64})\/([a-z]+)\/([0-9a-f]{64})-(\d{8}T\d{9}Z)\.([a-z0-9]{1,8})$/.exec(key);
  if (!m) return null;
  const [, userUid, folder, sha256, stamp, ext] = m;
  const kind = (Object.entries(STORAGE_KEYS.folders) as Array<[KeyedKind, string]>).find(([, f]) => f === folder)?.[0];
  const createdMs = parseKeyTimestamp(stamp ?? '');
  if (!kind || !userUid || !sha256 || !ext || !Number.isFinite(createdMs)) return null;
  return { userUid, kind, sha256, createdMs, ext };
}

/** The account uid of any key under «users/{uid}/» (null when it is not under it) */
export function ownerUidOfKey(key: string): string | null {
  const m = /^users\/([A-Za-z0-9]{64})\//.exec(key);
  return m?.[1] ?? null;
}
