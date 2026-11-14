import { badRequest, unprocessable } from './errors.ts';

/** Avatars are private, normalized WebP objects; the client never controls the object key. */
export const AVATAR_MAX_INPUT = 2 * 1024 * 1024;
const DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/** Enforce a bounded, canonical data URL, not arbitrary binary in JSON requests. */
export function registrationAvatar(input: unknown): Buffer | null {
  if (input === undefined || input === null || input === '') return null;
  if (typeof input !== 'string' || input.length > Math.ceil(AVATAR_MAX_INPUT * 4 / 3) + 64) throw unprocessable('avatar-invalid', 'Invalid avatar data');
  const match = DATA_URL.exec(input);
  if (!match?.[1]) throw unprocessable('avatar-invalid', 'The avatar must be PNG, JPEG or WebP');
  const encoded = match[1];
  const data = Buffer.from(encoded, 'base64');
  if (!data.length || data.length > AVATAR_MAX_INPUT || data.toString('base64') !== encoded) throw unprocessable('avatar-invalid', 'Invalid or oversized avatar');
  return data;
}

/** Ensure revision checks are mandatory rather than silently permitting last-write-wins. */
export function avatarRevision(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0) throw badRequest('avatar-revision', 'A valid avatar revision is required');
  return input;
}

