import { AVATAR } from '@plan/config';

/**
 * HTTP contract of the services (browser and server): the object catalog of the file storage
 * and its purge (REQ_S3_*), avatars (REQ_AVATAR_*), the mail settings, tests, outbox and messages
 * of the administration (REQ_MAIL_*), the administrator's own profile (REQ_ADMIN_PROFILE) and the
 * password recovery (REQ_RECOVER_PASSWORD).
 */

/* ───────────── Error codes of this area (spread into API_ERROR_CODES) ───────────── */

export const SERVICES_ERROR_CODES = [
  /** The store refused the keys of the app (403): an administrator must fix S3_ACCESS_KEY / its policy */
  'storage-denied',
  /** The store did not answer in time (it may be slow: trying again later can work) */
  'storage-timeout',
  /** No free key could be reserved for an upload (too many uploads of the same file at once) */
  'storage-busy',
  /** The object is being deleted: it cannot get a new reference */
  'storage-gone',
  /** The purge preview expired or does not match: preview again */
  'purge-token',
  'avatar-invalid',
  'avatar-too-large',
  'avatar-too-small',
  'avatar-missing',
  /** The avatar changed elsewhere since this screen read it */
  'avatar-conflict',
  /** The picture uploaded with the request expired or was already used */
  'avatar-token',
  /** A field of the mail settings is not valid (params.field) */
  'mail-invalid',
  /** The mail settings were saved elsewhere since this screen read them */
  'mail-conflict',
  /** No key to encrypt the SMTP password (SECRETS_KEY), or the stored one cannot be read with it */
  'mail-secrets',
  'mail-disabled',
  'mail-unverified',
  'mail-code-wrong',
  'mail-code-expired',
  /** The settings changed after the code was sent: test them again */
  'mail-code-stale',
  'mail-code-used',
  'mail-code-attempts',
  /** The mail server refused or failed (params.kind: transient · definitive · ambiguous; params.reason) */
  'mail-send-failed',
  /** The address already got the e-mails it may receive today */
  'mail-limit',
  /** The recipient's address changed after the preview */
  'mail-recipient-changed',
  /** The mail settings changed after the preview */
  'mail-config-changed',
  /** The account has no e-mail address */
  'mail-no-address',
  'mail-message-invalid',
  /** A password recovery link that was altered, already used or expired */
  'reset-invalid',
  /** The own profile cannot change the identity (id, username, role) of the account */
  'profile-identity',
] as const;
export type ServicesErrorCode = (typeof SERVICES_ERROR_CODES)[number];

/* ───────────── Storage: catalog, purge, recovery ───────────── */

export type StorageObjectKind = 'document' | 'thumbnail' | 'avatar' | 'stray';
/**
 * pending: key reserved, upload not confirmed yet · available: stored and referenced ·
 * review: stored without references (purge candidate) · deleting: its deletion is queued
 */
export type StorageObjectState = 'pending' | 'available' | 'review' | 'deleting';

/** What the startup self-check found out about the store (same client as the app) */
export interface StorageCapabilities {
  /** PUT with «If-None-Match: *» is refused (412) when the key exists */
  conditionalWrite: boolean;
  /** DELETE with «If-Match: <etag>» is refused (412) when the object changed */
  conditionalDelete: boolean;
}

export interface StorageSummary {
  store: { kind: 's3' | 'memory'; endpoint: string | null; bucket: string | null; prefix: string; pathStyle: boolean | null };
  capabilities: StorageCapabilities;
  /** Objects of the catalog by state */
  states: Record<StorageObjectState, { count: number; bytes: number }>;
  /** Deletions still to do (retried automatically) and the ones that keep failing */
  deletions: { pending: number; failed: number };
  /** When the catalog was last reconciled with the store (null: not yet since the start) */
  reconciledAt: string | null;
}

export type StoragePurgeReason = 'unreferenced' | 'incomplete' | 'stray';

export interface StoragePurgeCandidate {
  /** Stable reference of the candidate in this preview: «o<id>» (catalog) or «k<key>» (only in the store) */
  ref: string;
  key: string;
  kind: StorageObjectKind;
  sizeBytes: number;
  /** Username of the owner (null: unknown or deleted account) */
  owner: string | null;
  reason: StoragePurgeReason;
  /** Since when it is a candidate (ISO) */
  since: string;
}

export interface StoragePurgePreview {
  token: string;
  expiresAt: string;
  candidates: StoragePurgeCandidate[];
  total: number;
  bytes: number;
  /** Candidates left out because a restorable backup still needs them */
  retained: number;
  /** More candidates than listed */
  truncated: boolean;
}

export type StorageDeletionStatus = 'pending' | 'deleted' | 'skipped' | 'failed';

/** One entry of the deletion log (purges, replaced avatars, removed files) */
export interface StorageDeletionEntry {
  id: number;
  key: string;
  reason: string;
  status: StorageDeletionStatus;
  /** Why it was skipped or failed (no credentials, no personal data) */
  detail: string | null;
  attempts: number;
  runId: string | null;
  createdAt: string;
  doneAt: string | null;
}

export interface StoragePurgeResult {
  runId: string;
  deleted: number;
  skipped: number;
  failed: number;
  entries: StorageDeletionEntry[];
}

export interface StorageReconcileResult {
  /** Reservations whose upload never arrived (removed from the catalog) */
  incompleteRemoved: number;
  /** Uploads that arrived but were never confirmed (now purge candidates) */
  incompleteKept: number;
  /** Objects without references marked as candidates */
  orphansMarked: number;
  /** Candidates that had references again (back to available) */
  repaired: number;
}

/** How a failed transfer of a stored file is shown (REQ_S3_RECOVER) */
export type StorageFailure = 'missing' | 'denied' | 'temporary';

/** The failure of a stored file from the HTTP status and error code of its answer */
export function classifyStorageFailure(status: number, code?: string | null): StorageFailure {
  if (code === 'file-missing' || code === 'avatar-missing' || status === 404 || status === 410) return 'missing';
  if (code === 'storage-denied' || status === 401 || status === 403) return 'denied';
  return 'temporary';
}

/* ───────────── Avatars ───────────── */

/** The square chosen in the preview, as fractions of the (oriented) picture: left, top and side */
export interface AvatarCrop {
  /** Left edge / width */
  x: number;
  /** Top edge / height */
  y: number;
  /** Side / the shorter side */
  size: number;
}

export interface AvatarInfo {
  /** Increases with every change (the URL changes with it, so no cache shows an old picture) */
  rev: number;
  url: string;
}

/** POST /api/auth/register/avatar: a picture for a request for an account, used once by the request */
export interface RegistrationAvatarResponse {
  token: string;
  expiresAt: string;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/**
 * The square crop in pixels of a picture of width × height (after its orientation is applied). The
 * same function draws the preview and cuts the stored picture, so both always agree. Without a
 * crop: the largest centred square.
 */
export function resolveAvatarCrop(width: number, height: number, crop?: AvatarCrop | null): { left: number; top: number; side: number } {
  const short = Math.max(1, Math.min(width, height));
  if (!crop) {
    return { left: Math.floor((width - short) / 2), top: Math.floor((height - short) / 2), side: short };
  }
  const fraction = Math.max(AVATAR.minCropFraction, clamp01(crop.size));
  const side = Math.max(1, Math.min(short, Math.round(fraction * short)));
  const left = Math.min(width - side, Math.max(0, Math.round(clamp01(crop.x) * width)));
  const top = Math.min(height - side, Math.max(0, Math.round(clamp01(crop.y) * height)));
  return { left, top, side };
}

/** A crop read from text («x,y,size» or query values): null when it is not one */
export function parseAvatarCrop(x: unknown, y: unknown, size: unknown): AvatarCrop | null {
  const n = (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v !== 'string' || !/^\s*\d*(\.\d+)?\s*$/.test(v) || v.trim() === '') return null;
    const parsed = Number(v);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const cx = n(x);
  const cy = n(y);
  const cs = n(size);
  if (cx === null || cy === null || cs === null) return null;
  if (cx < 0 || cx > 1 || cy < 0 || cy > 1 || cs <= 0 || cs > 1) return null;
  return { x: cx, y: cy, size: cs };
}

/* ───────────── Mail: settings, verification, outbox, messages ───────────── */

export type MailSecurity = 'none' | 'starttls' | 'tls';

/**
 * disabled: sending is off · unverified: the saved settings were not verified with a code ·
 * locked: the stored password cannot be read with the key of this server (SECRETS_KEY) · ready
 */
export type MailStatus = 'disabled' | 'unverified' | 'locked' | 'ready';

export interface MailSettingsView {
  enabled: boolean;
  host: string;
  port: number;
  security: MailSecurity;
  authUser: string;
  /** The password is never sent back: only whether one is stored */
  passwordSet: boolean;
  fromAddress: string;
  fromName: string;
  /** Revision of the SMTP and sender data (a verification belongs to one revision) */
  revision: number;
  /** Version of the row (any save): sent back when saving, to detect a save made elsewhere */
  version: number;
  updatedAt: string | null;
  status: MailStatus;
  verified: boolean;
  verifiedAt: string | null;
  /** The address the verification code was sent to */
  verifiedTo: string | null;
  /** A key to encrypt the password is available on this server */
  secretsKey: boolean;
  /** The sender does not look like a no-reply address (a hint, not an error) */
  senderHint: 'ok' | 'not-no-reply' | 'missing';
  /** A test sent and not confirmed yet (for this revision) */
  pendingTest: { attemptId: string; to: string; expiresAt: string; attemptsLeft: number } | null;
}

export interface MailSettingsSaveRequest {
  version: number;
  enabled: boolean;
  host: string;
  port: number;
  security: MailSecurity;
  authUser: string;
  /** Absent: keep the stored one · '': remove it · text: the new password */
  password?: string;
  fromAddress: string;
  fromName: string;
}

export interface MailTestRequest {
  to: string;
  /** The revision the panel shows (the test uses the saved settings of that revision) */
  revision: number;
}

export type MailOutboxStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'ambiguous' | 'blocked' | 'limited';
export type MailFailureKind = 'transient' | 'definitive' | 'ambiguous';

export interface MailDeliveryView {
  status: MailOutboxStatus;
  errorKind: MailFailureKind | null;
  /** What the mail server said (no credentials) */
  error: string | null;
}

export interface MailTestResponse {
  attempt: { attemptId: string; to: string; expiresAt: string; attemptsLeft: number };
  delivery: MailDeliveryView;
}

export interface MailVerifyRequest {
  attemptId: string;
  code: string;
}

export interface MailOutboxEntry {
  id: number;
  kind: string;
  to: string;
  status: MailOutboxStatus;
  attempts: number;
  errorKind: MailFailureKind | null;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  nextAttemptAt: string | null;
}

export interface MailOutboxResponse {
  entries: MailOutboxEntry[];
}

/**
 * The daily limit of error e-mails to the administrator (GET/PUT /api/admin/error-reports): from
 * ERROR_MAIL_DAILY_MAX of .env (or its default) until the administration saves another one
 */
export interface ErrorMailLimitView {
  /** E-mails allowed per UTC day (0: none; errors are still logged) */
  dailyMax: number;
  source: 'env' | 'admin';
  envDailyMax: number;
  sentToday: number;
  /** The UTC day counted (YYYY-MM-DD) */
  day: string;
}

export interface ErrorMailLimitSave {
  /** null: back to the value of .env */
  dailyMax: number | null;
}

export interface AdminMessageRequest {
  userId: number;
  subject: string;
  body: string;
}

export interface AdminMessagePreview {
  recipient: { id: number; username: string; name: string | null; email: string | null };
  /** Revision of the mail settings the preview was made with */
  mailRevision: number;
  /** E-mails to users can be sent now (enabled and verified) */
  ready: boolean;
  subject: string;
  text: string;
}

export interface AdminMessageSendRequest extends AdminMessageRequest {
  /** Identifier of this sending (a double click or a retry never sends twice) */
  opId: string;
  /** What the preview showed: the sending stops when either changed */
  expectedEmail: string;
  expectedRevision: number;
}

export interface AdminMessageSendResponse {
  entryId: number;
  delivery: MailDeliveryView;
}

/* ───────────── Administrator profile, password recovery ───────────── */

export interface AdminProfileRequest {
  firstNames?: string;
  lastNames?: string;
  phone?: string;
  email?: string;
}

export interface PasswordResetCheckResponse {
  valid: boolean;
}

/** The token of a recovery link in the address of the app («#reset=<token>»): null when there is none */
export function resetTokenFromHash(hash: string): string | null {
  const m = /^#?reset=([A-Za-z0-9_-]{20,200})$/.exec(hash.trim());
  return m ? (m[1] ?? null) : null;
}
