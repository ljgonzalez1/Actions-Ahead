import { UID_ALPHABET, UID_LENGTH, UID_MAX_ATTEMPTS, UID_PATTERN } from '@plan/config';

/**
 * Internal identifiers of plans, lines, steps and attachments: UID_LENGTH random characters of
 * UID_ALPHABET ([A-Za-z0-9]). 62^64 ≈ 2^381 combinations; collisions are still checked.
 */

export { UID_LENGTH, UID_PATTERN };

export function isUid(value: unknown): value is string {
  return typeof value === 'string' && UID_PATTERN.test(value);
}

/** Largest multiple of the alphabet size that fits in a byte: values above it would bias the draw */
const UNBIASED_LIMIT = 256 - (256 % UID_ALPHABET.length);
/** Random bytes drawn per round (more than needed, to absorb the rejected values) */
const BYTES_PER_ROUND = UID_LENGTH * 2;

function draw(): string {
  const out: string[] = [];
  const buf = new Uint8Array(BYTES_PER_ROUND);
  while (out.length < UID_LENGTH) {
    globalThis.crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < UNBIASED_LIMIT) out.push(UID_ALPHABET[b % UID_ALPHABET.length] ?? 'A');
      if (out.length === UID_LENGTH) break;
    }
  }
  return out.join('');
}

/**
 * New random uid (cryptographically secure, unbiased). `taken` tells whether a candidate is
 * already used; on a collision another string is drawn.
 */
export function newUid(taken?: (uid: string) => boolean): string {
  for (let attempt = 0; attempt < UID_MAX_ATTEMPTS; attempt++) {
    const uid = draw();
    if (!taken?.(uid)) return uid;
  }
  throw new Error('Could not draw a unique uid');
}

/** 32-bit mixer (murmur3 fmix) */
function mix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Characters taken from each 32-bit hash (base 36 gives at most 7 digits for 32 bits) */
const HASH_CHARS = 7;
const BASE36 = 36;

/**
 * Deterministic uid derived from another one (e.g. the instances of a series: step uid + n).
 * Same input → same result in the browser and on the server. Uses [0-9a-z] (a subset of the alphabet).
 */
export function deriveUid(base: string, salt: string | number): string {
  const text = `${base}#${salt}`;
  let out = '';
  for (let round = 0; out.length < UID_LENGTH; round++) {
    let h = 0x9747b28c ^ Math.imul(round + 1, 0x01000193);
    for (let i = 0; i < text.length; i++) h = mix(h ^ Math.imul(text.charCodeAt(i), 0xcc9e2d51));
    h = mix(h ^ text.length ^ round);
    out += h.toString(BASE36).padStart(HASH_CHARS, '0').slice(-HASH_CHARS);
  }
  return out.slice(0, UID_LENGTH);
}

/** Short and stable hash of a text (0 … 2^32-1) */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return mix(h);
}

/** Non-cryptographic hash of a text as 16 hex characters (detects changes; works everywhere) */
export function hashText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
