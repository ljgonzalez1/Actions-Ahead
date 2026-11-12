import {
  CURRENCY_PATTERN,
  MONEY_LIMITS,
  PLAN_LIMITS,
  PROGRESS_LIMITS,
  PROGRESS_STATUSES,
  QUANTITY_LIMITS,
  UID_PATTERN,
  type AccountStatus,
  type AttachmentKind,
  type AttachmentOwnerKind,
  type CalendarGroup,
  type LocaleCode,
  type Role,
  type HourCyclePref,
  type SettingsFolder,
  type SetupStep,
  type TextSize,
  type UiSize,
} from '@plan/config';
import type { EditOp } from './edit/ops.ts';
import type { PlanDocument, TabDoc } from './file/document.ts';
import type { Issue, IssueParams } from './issues.ts';
import type { LineState, NodeRecord } from './model.ts';
import type { Intent, IntentMessage } from './engine/actions.ts';
import type { ProfileFields } from './policy.ts';
import { SERVICES_ERROR_CODES, type AvatarInfo } from './services.ts';
import { PLATFORM_ERROR_CODES } from './platform.ts';

/**
 * HTTP contract between the API and its clients (the site, the PWA and future native apps).
 * Steps, lines, tabs and files are identified by their uid (64 characters [A-Za-z0-9]).
 *
 * Every change waits for an acknowledgement: the client sends it with its deadline (header
 * «X-Ack-Timeout», ms) and the API never commits after it. Every answer to a change carries the
 * new head of the account's change log (`seq`, `hash`), and `GET /api/sync` returns what changed
 * since the head a client knows (other tabs and devices).
 */

/* ───────────── Errors ───────────── */

export const API_ERROR_CODES = [
  // v0.8.1 services (storage, avatars, mail, password recovery): shared/core/src/services.ts
  ...SERVICES_ERROR_CODES,
  // v0.8.1 API platform (identities, atomic rules, transitions, proposals, idempotency, drafts): shared/core/src/platform.ts
  ...PLATFORM_ERROR_CODES,
  'unauthorized',
  'forbidden',
  'not-found',
  'invalid-body',
  'login-failed',
  'account-pending',
  'account-frozen',
  'rate-limited',
  'password-wrong',
  'password-policy',
  'username-policy',
  'username-taken',
  'username-fixed',
  'email-taken',
  'profile-invalid',
  'registration-closed',
  'registration-full',
  'user-not-found',
  'api-access',
  'token-limit',
  'plan-conflict',
  'plan-invalid',
  'state-conflict',
  'ack-timeout',
  'upload-too-large',
  'upload-empty',
  'upload-token',
  'no-backup',
  'attachment-type',
  'attachment-too-large',
  'attachment-quota',
  'attachment-invalid',
  'attachment-limit',
  'step-not-found',
  'line-not-found',
  'file-missing',
  'storage-unavailable',
  'tab-not-found',
  'tab-limit',
  'tab-invalid',
  'host-not-allowed',
  'gateway',
  'push-disabled',
  'push-endpoint',
  'locale-invalid',
  'trim-token',
  'feature-disabled',
  'server-error',
  'unavailable',
  'op-abandoned',
  'op-unknown',
  /** (the app) a change was made but its answer was lost: the plan was brought up to date */
  'op-applied',
  'upload-intent',
  'replace-unconfirmed',
  'upload-names',
  'upload-extension',
  'upload-parts',
  'upload-name-collision',
  'note-not-found',
  'note-limit',
  'note-too-long',
  /** The note was saved from somewhere else since this copy was read (the copy is kept apart) */
  'note-changed',
  'share-not-found',
  'share-gone',
  'share-limit',
  'share-invalid',
  'checklist-pending',
  'checklist-invalid',
  // v0.8.1 · offline (AP2_OFFLINE_SINCRONIZAR, AP2_DISPOSITIVO_UUID, AP2_DISPOSITIVO_AUTH, AP2_VISTA_DISPOSITIVO)
  /** The write was prepared on another generation of the data (a restore or a new instance) */
  'epoch-mismatch',
  /** The device identifier belongs to another account */
  'device-forbidden',
  /** The device identifier is not registered (the client registers it and tries again) */
  'device-unknown',
  'device-limit',
  /** The view preferences were saved from another tab of the same device in the meantime */
  'device-prefs-conflict',
  // v0.8.1 · backup (AP2_BACKUP_*)
  /** Writes are paused while a restore replaces the database (503, Retry-After, params.retryMs): keep the change and try again */
  'maintenance',
  /** The backup is not configured, its database cannot be reached, or the action is not possible right now (params.reason) */
  'backup-unavailable',
  /** The action does not fit the state of the backup (params.reason: disabled, rebuilding, busy, point-changed…) */
  'backup-conflict',
  /** The confirmation does not match (the typed database name, the acknowledged loss) */
  'backup-confirm',
  // v0.8.1 · infra
  /** The gateway refused a body larger than GATEWAY_BODY_MAX (AP2_LIMITE_NGINX), before the API saw it; params.max in bytes */
  'request-too-large',
  /** A change signed in with the session cookie came from an origin that may not use it (CSRF, AP2_URL_SERVICIOS) */
  'origin-not-allowed',
  /** A list of the network settings is not valid (params.field, params.reason; AP2_RED_PANEL) */
  'network-invalid',
  /** The allowed hosts would leave out the address the administrator is using (params.host) */
  'network-locked',
  // v0.8.1 · docx
  /** The Word document for an assistant took longer than DOCX_GENERATION.timeoutMs and was stopped (503, params.timeoutMs): nothing changed, try again */
  'docs-timeout',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/* ───────────── Operations (changes that can be asked about) ───────────── */

/**
 * running: registered, nothing committed yet · applied: committed, its answer is not kept yet ·
 * done: committed, with its answer · failed: not applied (its error is kept) · abandoned: given up
 * by the app before it was applied (it never will be)
 */
export type OpStatus = 'running' | 'applied' | 'done' | 'failed' | 'abandoned';

/** A change sent with «X-Op-Id»: its state, and its answer once it ended */
export interface OpInfo {
  id: string;
  status: OpStatus;
  /** HTTP status of its answer (done or failed) */
  httpStatus: number | null;
  /** Its answer (the body it would have had), when it was kept (null: too large, or not ended) */
  result: unknown;
}

export interface OpResponse {
  op: OpInfo;
}

/**
 * Error body. The interface shows `errors.<code>` in the user's language (with `params`); `message`
 * is the same in English, for tools and logs. `detail` is for developers and `llm` is a compact
 * text to paste into an assistant that fixes the file. `issues` lists the problems of a rejected
 * upload or edit.
 */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    params?: IssueParams;
    message: string;
    detail?: string;
    llm?: string;
    issues?: Issue[];
  };
}

/* ───────────── Public configuration ───────────── */

export interface AttachmentLimit {
  kind: AttachmentKind;
  /** Files of this kind that one step or one line can have */
  maxPerOwner: number;
  maxBytes: number;
  extensions: readonly string[];
  accept: string;
}

/** GET /api/config: what a client needs to know before signing in */
export interface PublicConfig {
  version: string;
  ackMinorMs: number;
  ackMajorMs: number;
  syncIntervalMs: number;
  registration: boolean;
  passwordReset: boolean;
  quotaBytes: number;
  quotaWarnBytes: number;
  attachments: AttachmentLimit[];
  /** Largest plan accepted on upload, in bytes (the sum of every file of a split plan) */
  yamlMaxBytes: number;
  /** Steps a plan may have, «repeat» instances included */
  stepsMax: number;
  /** Changes that can be asked about (OPS of the configuration, with the values of .env) */
  ops: { pollMs: number; pollWindowMs: number; flexMs: number };
  /** Connection checks (CONNECTION) */
  connection: { pingMs: number; lostAfterMs: number };
  /**
   * Shared links (AP2_COMPARTIR_RUTA): the base of the links, «{PUBLIC_APP_URL}/shr» (null: the
   * site uses the address it is opened on, «{origin}{base path}shr»)
   */
  share: { baseUrl: string | null };
}

/* ───────────── Session and accounts ───────────── */

export interface LoginRequest {
  username: string;
  password: string;
}

/** Every account but the administrator has these fields (null until completed) */
export interface Profile {
  firstNames: string | null;
  lastNames: string | null;
  birthDate: string | null;
  phone: string | null;
  email: string | null;
}

export interface UserPrefs {
  theme?: 'system' | 'light' | 'dark';
  celebrate?: boolean;
  calendarMode?: 'month' | 'week' | 'list';
  /** Groups of events the calendar hides (none by default: everything is shown) */
  calendarHide?: CalendarGroup[];
  localReminders?: boolean;
  /** Settings folders that are collapsed */
  folders?: Partial<Record<SettingsFolder, boolean>>;
  /** Main view on phones */
  phoneView?: 'diagram' | 'board' | 'calendar';
  /** Last tab open */
  tab?: string | null;
  /** Text size on phones and on computers/tablets (each its own: TEXT_SIZES) */
  textPhone?: TextSize;
  textDesktop?: TextSize;
  /** Interface size on phones and on computers/tablets (each its own: UI_SIZES) */
  uiPhone?: UiSize;
  uiDesktop?: UiSize;
  /** 12 or 24 hours («auto»: the device's own format) */
  hourCycle?: HourCyclePref;
  /** First steps of the account still to do (SETUP_STEPS); absent = nothing to ask */
  setup?: SetupStep;
}

export interface SessionUser {
  id: number;
  uid: string;
  username: string;
  role: Role;
  locale: LocaleCode | null;
  profile: Profile;
  /** Fields of the profile are empty (they may stay so: the app only reminds now and then) */
  profileIncomplete: boolean;
  apiAccess: boolean;
  prefs: UserPrefs;
  /** v0.8.1 (AP2_AVATAR_AJUSTES): the profile picture (absent or null: none) */
  avatar?: AvatarInfo | null;
}

/**
 * v0.8.1 (AP2_API_CADENA): the session handed to the app in the answer when the API is on another
 * origin than the page (it asked with «X-Session-Transport: bearer»): no third-party cookie is
 * involved; the app sends «Authorization: Bearer <token>» to every address of the API.
 */
export interface SessionGrant {
  /** The session (absent when only the keys are renewed, as /api/auth/me does) */
  token?: string;
  /** Seconds the session lasts */
  maxAgeS?: number;
  /** Key of the addresses of pictures and files («?media=…»), renewed with every /api/auth/me */
  media: string;
  /** Key with which the app checks that another address of the API is this same API (/api/instance) */
  proofKey: string;
}

export interface SessionResponse {
  user: SessionUser;
  /** Only with «X-Session-Transport: bearer» (AP2_API_CADENA) */
  session?: SessionGrant;
}

/**
 * v0.8.1 (AP2_API_CADENA): GET /api/instance?nonce&user — who this API is. Public, never cached.
 * The app asks each address of PUBLIC_API_URL in order and uses the first one that answers as the
 * same API: the same `instance` (the site writes it in the page) and, for a signed-in account, a
 * `proof` of the challenge made with the key of its session.
 */
export interface ApiInstanceResponse {
  /** Identifier of this installation (the session secret and the database), the same on every replica */
  instance: string;
  version: string;
  /** API_BASE_PATH: the public path of the API on every address */
  path: string;
  /** The addresses of the API in force (PUBLIC_API_URL or the administration), «self» included */
  addresses: string[];
  /** HMAC of «proof:» + nonce with the proofKey of the account `user` (only when both were given) */
  proof?: string;
}

export interface RegisterRequest extends ProfileFields {
  username: string;
  password: string;
  notes?: string;
  locale?: string;
}

export interface RegisterResponse {
  status: 'pending';
}

export interface ProfileRequest extends ProfileFields {}

export interface PasswordChangeRequest {
  current: string;
  next: string;
}

export interface LocaleRequest {
  locale: string;
}

export interface LocaleHintResponse {
  country: string | null;
}

/** Access tokens for apps */
export interface TokenRequest {
  username: string;
  password: string;
  /** Name of the device or app (shown in the list of tokens) */
  name: string;
  days?: number;
}

export interface TokenInfo {
  id: number;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface TokenCreated {
  token: string;
  info: TokenInfo;
}

/* ───────────── Administration ───────────── */

export interface AdminUser {
  id: number;
  uid: string;
  username: string;
  role: Role;
  status: AccountStatus;
  profile: Profile;
  notes: string | null;
  locale: LocaleCode | null;
  apiAccess: boolean;
  createdAt: string;
  approvedAt: string | null;
  frozenAt: string | null;
  lastLoginAt: string | null;
  lastSeenAt: string | null;
  storageBytes: number;
  steps: number;
  /** v0.8.1 (AP2_AVATAR_ALTA): the profile picture of the account or request (absent or null: none) */
  avatar?: AvatarInfo | null;
}

export interface AdminUsersResponse {
  users: AdminUser[];
}

/** v0.8.1 (AP2_RED_PANEL): one list of the network settings */
export interface NetworkListView {
  /** As .env has it */
  env: string[];
  /** As the administration saved it (null: the one of .env is in force) */
  custom: string[] | null;
  /** In force */
  effective: string[];
}

/** v0.8.1 (AP2_RED_PANEL): GET/PUT /api/admin/network */
export interface NetworkSettingsView {
  /** ALLOWED_HOSTS: domains and IP addresses the site and the API answer to («*.» for subdomains) */
  allowedHosts: NetworkListView;
  /** PUBLIC_API_URL: the addresses of the API, tried in order («self»: the address of the site) */
  apiAddresses: NetworkListView;
  /** CORS_ORIGINS: «*» or origins */
  corsOrigins: NetworkListView;
  /** API_BASE_PATH: only in .env */
  apiBasePath: string;
  /** PUBLIC_APP_URL: only in .env */
  publicUrl: string | null;
  /** The host of the request: the allowed hosts must keep it */
  currentHost: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** A list left out keeps its value; null restores the one of .env */
export interface NetworkSettingsSaveRequest {
  allowedHosts?: string[] | null;
  apiAddresses?: string[] | null;
  corsOrigins?: string[] | null;
}

export interface AdminCreateUserRequest extends ProfileFields {
  username: string;
  password: string;
  apiAccess?: boolean;
}

export interface AdminUpdateUserRequest extends Partial<ProfileFields> {
  username?: string;
  apiAccess?: boolean;
  notes?: string | null;
}

export interface AdminPasswordRequest {
  password: string;
}

export interface AuditEntry {
  id: number;
  at: string;
  username: string | null;
  action: string;
  detail: string;
  ip: string | null;
}

export interface IpRow {
  ip: string;
  requests: number;
  firstSeen: string;
  lastSeen: string;
  users: string[];
}

export interface TrimCategory {
  key: 'orphan-files' | 'orphan-objects' | 'missing-objects' | 'orphan-states' | 'orphan-lines' | 'orphan-tabs' | 'old-changes' | 'expired-tokens' | 'old-resets' | 'dead-push' | 'old-notifications' | 'old-ips';
  count: number;
  bytes: number;
  sample: string[];
}

export interface TrimPreview {
  token: string;
  categories: TrimCategory[];
}

export interface TrimResult {
  removed: Record<string, number>;
  bytes: number;
}

/* ───────────── Plan ───────────── */

export type BackupReason = 'upload' | 'restore';

export interface BackupInfo {
  reason: BackupReason;
  title: string;
  createdAt: string;
}

export interface TabInfo {
  uid: string;
  /** Key used in tasks.yaml */
  key: string;
  name: string;
  icon: string | null;
  color: string | null;
  position: number;
}

export interface AttachmentMeta {
  uid: string;
  /** Uid of the step or line the file is attached to */
  owner: string;
  ownerKind: AttachmentOwnerKind;
  kind: AttachmentKind;
  mime: string;
  /** Name as uploaded (cleaned) */
  name: string;
  /** Name of the downloaded file ([A-Za-z0-9., _-]) */
  storedName: string;
  size: number;
  width: number | null;
  height: number | null;
  pages: number | null;
  position: number;
  createdAt: string;
  /** Thumbnail size (null when it has none yet) */
  thumb: { w: number; h: number } | null;
}

export interface StorageUsage {
  used: number;
  quota: number;
  warn: number;
}

/** Stored progress of a step with its version (sent back with the next change, to detect conflicts) */
export type VersionedRecord = NodeRecord & { version: number };
export type VersionedLineState = LineState & { version: number };

/** GET /api/plan: everything the account has (files as metadata) */
export interface PlanResponse {
  document: PlanDocument;
  rev: number;
  hash: string;
  updatedAt: string;
  nodes: Record<string, VersionedRecord>;
  lines: Record<string, VersionedLineState>;
  tabs: TabInfo[];
  /** Tabs of every line (line uid → tab uids) */
  lineTabs: Record<string, string[]>;
  attachments: AttachmentMeta[];
  storage: StorageUsage;
  backup: BackupInfo | null;
  issues: Issue[];
  seq: number;
  seqHash: string;
}

/** Head of the change log after a change */
export interface Head {
  seq: number;
  hash: string;
}

export interface EditRequest {
  /** Revision of the plan the operations were made on */
  rev: number;
  ops: EditOp[];
  /** Tabs of lines created in this batch (line uid → tab uids) */
  lineTabs?: Record<string, string[]>;
}

export interface EditResponse extends Head {
  rev: number;
  /** Uids generated for elements created without a valid one */
  uidMap: Record<string, string>;
  issues: Issue[];
  /** The edit was merged with changes made elsewhere (the client reloads the plan) */
  merged: boolean;
}

export interface IntentRequest {
  intent: Intent;
  /** Version of the record the client saw (a different one is a conflict) */
  version: number;
}

export interface IntentResponse extends Head {
  records: Record<string, VersionedRecord>;
  msg: IntentMessage;
  needsInput?: boolean;
  needsLateConfirm?: boolean;
  loopRestarted?: { head: string; iteration: number };
}

export interface LineStateRequest {
  collapsed: boolean;
}

export interface TabRequest {
  name: string;
  icon?: string | null;
  color?: string | null;
}

export interface TabOrderRequest {
  order: string[];
}

export interface LineTabsRequest {
  tabs: string[];
}

export interface TabsResponse extends Head {
  tabs: TabInfo[];
  lineTabs: Record<string, string[]>;
}

export type ChangeKind = 'create' | 'delete' | 'change' | 'connect' | 'disconnect' | 'state' | 'info';

export type ChangeCode =
  | 'plan-new'
  | 'plan-different'
  | 'plan-renamed'
  | 'plan-start'
  | 'line-new'
  | 'line-renamed'
  | 'line-goal'
  | 'line-cancelled'
  | 'line-uncancelled'
  | 'line-archived'
  | 'line-unarchived'
  | 'line-deleted'
  | 'line-priority'
  | 'step-new'
  | 'step-renamed'
  | 'step-moved'
  | 'step-type'
  | 'step-date'
  | 'step-shared'
  | 'step-unshared'
  | 'option-added'
  | 'option-removed'
  | 'choice-lost'
  | 'series-changed'
  | 'now-automatic'
  | 'step-requires'
  | 'step-unrequires'
  | 'step-deleted'
  | 'step-deleted-progress'
  | 'step-done'
  | 'step-undone'
  | 'tab-new'
  | 'tab-deleted'
  | 'tab-renamed'
  | 'line-tabs'
  | 'files-lost'
  | 'more'
  | 'nothing';

export interface ChangeItem {
  kind: ChangeKind;
  target: 'plan' | 'line' | 'step' | 'tab';
  code: ChangeCode;
  params: Readonly<Record<string, string | number>>;
}

export interface ChangeSummary {
  items: ChangeItem[];
  counts: Record<ChangeKind, number>;
  /** Same plan uid (the same plan, edited) */
  samePlan: boolean;
  /** Steps with saved progress that stop existing */
  lostProgress: number;
}

export interface UploadRequest {
  text: string;
  fileName?: string;
}

/**
 * What an upload does (APP_RUTAS_REEMPLAZAR_MODIFICAR): «replace» loads a whole new plan in place of
 * the current one; «modify» updates the current plan (the same plan, or «mode: update»).
 */
export type UploadIntent = 'replace' | 'modify';

/** One YAML file of an upload (several: the parts of one plan, «<name>.part1.yaml»…): its text, or its exact bytes */
export interface UploadFileBody {
  name: string;
  text?: string;
  base64?: string;
}

export interface UploadPreviewRequest {
  files: UploadFileBody[];
  intent: UploadIntent;
}

export interface UploadPreviewResponse {
  token: string;
  mode: 'full' | 'update';
  intent: UploadIntent;
  /** The files, in the order they were combined (by their part number) */
  files: string[];
  /** Bytes of all the files together (what counts against the largest plan) */
  bytes: number;
  issues: Issue[];
  summary: ChangeSummary;
  stats: { lines: number; steps: number; tabs: number };
  /** Files of steps that disappear (they are deleted when applied) */
  filesLost: number;
  /**
   * Replacing the current plan: what it has now. `confirm`: it has content, so both confirmations
   * of REPLACE_CONFIRMATIONS are needed (not for an empty plan or a new account).
   */
  replace: { confirm: boolean; lines: number; steps: number; files: number } | null;
  /**
   * v0.8.1 (AP2_ACTUALIZAR_SIN_BORRAR): every element the delivery deletes, with its consequences (steps of
   * a line, content moved out of a group, references detached). Applying needs `deletions` with all of
   * their uids. Empty for a replacement (covered by REPLACE_CONFIRMATIONS).
   */
  deletions?: import('./file/update.ts').DeletionReport[];
  /** v0.8.1 (AP2_DOCX_VALIDAR_CAMBIOS): the canonical manifest of the changes (by uid, operation, field) */
  manifest?: UploadManifest;
  /** v0.8.1: what the private sections of a full export would do (null: the file has none) */
  private?: import('./file/private.ts').PrivateMergeReport | null;
  /** v0.8.1: the revision the preview was made on and until when its token can be applied */
  rev?: number;
  expiresAt?: string;
}

/** One element a delivery changes */
export interface UploadManifestItem {
  uid: string;
  kind: 'plan' | 'tab' | 'group' | 'line' | 'step';
  /** Readable key (the YAML id) */
  id: string;
  /** Title of the step, name of the line, tab or group, title of the plan (the old one for a deletion) */
  title: string;
  op: 'create' | 'update' | 'move' | 'delete';
  /** Fields that change (sorted) */
  fields: string[];
}

/** GET /api/plan/upload/changes?token=&offset=&limit= — every item of the manifest of a staged preview, paged */
export interface UploadChangesResponse {
  total: number;
  offset: number;
  items: UploadManifestItem[];
}

export interface UploadManifest {
  /** Send it back as `approve` to apply exactly what was shown */
  digest: string;
  total: number;
  items: UploadManifestItem[];
  /** upload (a file of the person) · assistant (an assistant's proposal: `approve` is required) */
  source: 'upload' | 'assistant';
}

/**
 * POST /api/plan/upload/apply. v0.8.1: the token is enough (the server keeps the previewed files); older
 * clients may send the same files again (they must be byte for byte the previewed ones).
 */
export interface UploadApplyRequest extends Partial<UploadPreviewRequest> {
  token: string;
  /** Both, when replacing a plan with content (REPLACE_CONFIRMATIONS) */
  confirmations?: string[];
  /** v0.8.1: the uids of every element of `deletions` of the preview (explicit, one by one) */
  deletions?: string[];
  /** v0.8.1: the manifest digest the person approved (required for an assistant's proposal) */
  approve?: string;
}

export interface PlanChangeResponse extends Head {
  rev: number;
}

/* ───────────── Synchronization ───────────── */

export type Change =
  | { seq: number; kind: 'plan'; rev: number; ops: EditOp[] | null; reason: 'edit' | 'upload' | 'restore' }
  | { seq: number; kind: 'state'; records: Record<string, VersionedRecord> }
  | { seq: number; kind: 'lines'; records: Record<string, VersionedLineState> }
  | { seq: number; kind: 'tabs'; tabs: TabInfo[]; lineTabs: Record<string, string[]> }
  | { seq: number; kind: 'files'; added: AttachmentMeta[]; removed: string[]; storage: StorageUsage }
  | { seq: number; kind: 'account'; user: SessionUser };

export type ChangeBody = Change extends infer C ? (C extends { seq: number } ? Omit<C, 'seq'> : never) : never;

/**
 * GET /api/sync?seq=&hash= — `seq` is the monotonic number of the change channel; `reset: true` means a
 * gap (pruned, foreign or unknown head): read the snapshot again (GET /api/plan). v0.8.1: `rev` is the
 * content revision of the plan at that head (AP2_SYNC_CONTENIDO). View preferences never travel here.
 */
export type SyncResponse = (Head & { reset: false; changes: Change[]; rev?: number }) | (Head & { reset: true; rev?: number });

/* ───────────── Files ───────────── */

export interface AttachmentUploadResponse extends Head {
  attachment: AttachmentMeta;
  storage: StorageUsage;
}

/* ───────────── Activity, push, documents ───────────── */

export interface ActivityResponse {
  entries: AuditEntry[];
}

/** v0.8.1 (AP2_LOG_RODANTE): what the rolling activity log keeps */
export interface ActivityKeep {
  /** Actions of each account (its own history) */
  userKeep: number;
  /** Actions of the administration */
  adminKeep: number;
  /** Of each account, those the administrator sees with the administration's */
  adminPerUser: number;
}

/** GET /api/admin/audit: the administration and the latest actions of every account, together, newest first */
export interface AuditResponse {
  entries: AuditEntry[];
  keep: ActivityKeep;
}

export interface PushKeyResponse {
  publicKey: string;
}

export interface PushSubscribeRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface AssistantDocRequest {
  /** «create»: a new plan from scratch, replacing everything; «update»: changes to the current one */
  mode: 'create' | 'update';
  /** What the person wants, in their own words */
  request: string;
}

export interface HealthResponse {
  /** The database answers (the API can work; files need the storage too) */
  ok: boolean;
  version: string;
  db: 'up' | 'down';
  /** The file storage: «memory» in development without S3 settings */
  storage: 'up' | 'down' | 'memory';
}

/* ───────────── Validation of what arrives from the network ───────────── */

const VALUE_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const FIELD_ECHO_MAX = 30;

function isRecordLike(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isUidLike(v: unknown): v is string {
  return typeof v === 'string' && UID_PATTERN.test(v);
}

/** Result of a check: the clean value, or the field that is wrong */
export type Checked<T> = { ok: true; value: T } | { ok: false; field: string };

const bad = <T>(field: string): Checked<T> => ({ ok: false, field: field.slice(0, FIELD_ECHO_MAX) });

const ENTRY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MONEY_KINDS = ['available', 'reserved', 'paid', 'expected'] as const;

/** Checks a progress intent (check, uncheck, choose, value, accept a failure, and the v0.8.1 intents) */
export function validateIntent(input: unknown): Checked<IntentRequest> {
  if (!isRecordLike(input)) return bad('body');
  const { intent, version } = input;
  if (!isRecordLike(intent)) return bad('intent');
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) return bad('version');
  const nodeId = intent['nodeId'];
  if (!isUidLike(nodeId)) return bad('nodeId');
  const type = intent['type'];
  const confirmLate = intent['confirmLate'] === true;
  switch (type) {
    case 'toggle':
    case 'uncheck':
      return { ok: true, value: { version, intent: type === 'toggle' ? { type, nodeId, confirmLate } : { type, nodeId } } };
    case 'check': {
      const v = intent['value'];
      if (v !== undefined && (typeof v !== 'string' || v.length > PROGRESS_LIMITS.value || !VALUE_DATE.test(v))) return bad('value');
      return { ok: true, value: { version, intent: v === undefined ? { type, nodeId, confirmLate } : { type, nodeId, value: v, confirmLate } } };
    }
    case 'choose': {
      const o = intent['option'];
      if (o !== null && (typeof o !== 'string' || o.length > PLAN_LIMITS.option || CONTROL_CHARS.test(o))) return bad('option');
      return { ok: true, value: { version, intent: { type, nodeId, option: o } } };
    }
    case 'value': {
      const v = intent['value'];
      if (v !== null && (typeof v !== 'string' || v.length > PROGRESS_LIMITS.value || !VALUE_DATE.test(v))) return bad('value');
      return { ok: true, value: { version, intent: { type, nodeId, value: v } } };
    }
    case 'ack': {
      if (typeof intent['value'] !== 'boolean') return bad('value');
      return { ok: true, value: { version, intent: { type, nodeId, value: intent['value'] } } };
    }
    case 'checklist': {
      const item = intent['item'];
      if (typeof item !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/.test(item)) return bad('item');
      if (typeof intent['done'] !== 'boolean') return bad('done');
      return { ok: true, value: { version, intent: { type, nodeId, item, done: intent['done'] } } };
    }
    /* ── v0.8.1 intents: every value is checked (and sanitized) before it is interpreted ── */
    case 'start':
    case 'pause':
    case 'cancel':
    case 'uncancel':
    case 'fail':
    case 'attempt-failed':
      return { ok: true, value: { version, intent: { type, nodeId } } };
    case 'choose-many': {
      const list = intent['options'];
      if (!Array.isArray(list) || list.length > PLAN_LIMITS.options || !list.every((o) => typeof o === 'string' && o.length <= PLAN_LIMITS.option && !CONTROL_CHARS.test(o))) return bad('options');
      if (intent['close'] !== undefined && typeof intent['close'] !== 'boolean') return bad('close');
      return { ok: true, value: { version, intent: { type, nodeId, options: [...new Set(list as string[])], close: intent['close'] === true } } };
    }
    case 'discard':
    case 'restore': {
      const o = intent['option'];
      if (typeof o !== 'string' || !o || o.length > PLAN_LIMITS.option || CONTROL_CHARS.test(o)) return bad('option');
      return { ok: true, value: { version, intent: { type, nodeId, option: o } } };
    }
    case 'contribute': {
      const c = intent['contribution'];
      if (!isRecordLike(c) || typeof c['id'] !== 'string' || !ENTRY_ID.test(c['id'])) return bad('contribution.id');
      if (typeof c['amount'] !== 'number' || !Number.isFinite(c['amount']) || c['amount'] < 0 || c['amount'] > QUANTITY_LIMITS.max) return bad('contribution.amount');
      const at = c['at'];
      if (at !== undefined && at !== null && (typeof at !== 'string' || Number.isNaN(Date.parse(at)))) return bad('contribution.at');
      const note = cleanField(c['note'], PLAN_LIMITS.label);
      return { ok: true, value: { version, intent: { type, nodeId, contribution: { id: c['id'], amount: c['amount'], at: typeof at === 'string' ? new Date(at).toISOString() : null, note } } } };
    }
    case 'uncontribute':
    case 'unmoney': {
      const id = intent['id'];
      if (typeof id !== 'string' || !ENTRY_ID.test(id)) return bad('id');
      return { ok: true, value: { version, intent: { type, nodeId, id } } };
    }
    case 'money': {
      const e = intent['entry'];
      if (!isRecordLike(e) || typeof e['id'] !== 'string' || !ENTRY_ID.test(e['id'])) return bad('entry.id');
      if (!MONEY_KINDS.includes(e['kind'] as (typeof MONEY_KINDS)[number])) return bad('entry.kind');
      if (typeof e['amountMinor'] !== 'number' || !Number.isSafeInteger(e['amountMinor']) || e['amountMinor'] < 0 || e['amountMinor'] > MONEY_LIMITS.maxMinor) return bad('entry.amountMinor');
      if (typeof e['currency'] !== 'string' || !CURRENCY_PATTERN.test(e['currency'])) return bad('entry.currency');
      const at = e['at'];
      if (at !== undefined && at !== null && (typeof at !== 'string' || Number.isNaN(Date.parse(at)))) return bad('entry.at');
      const entry = {
        id: e['id'],
        kind: e['kind'] as (typeof MONEY_KINDS)[number],
        amountMinor: e['amountMinor'],
        currency: e['currency'],
        original: null,
        at: typeof at === 'string' ? new Date(at).toISOString() : null,
        note: cleanField(e['note'], PLAN_LIMITS.label),
      };
      return { ok: true, value: { version, intent: { type, nodeId, entry } } };
    }
    case 'occurrence': {
      const key = intent['key'];
      if (key !== undefined && (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/.test(key))) return bad('key');
      const status = intent['status'];
      if (typeof status !== 'string' || !(PROGRESS_STATUSES as readonly string[]).includes(status)) return bad('status');
      const at = intent['at'];
      if (at !== undefined && (typeof at !== 'string' || Number.isNaN(Date.parse(at)))) return bad('at');
      return { ok: true, value: { version, intent: { type, nodeId, status: status as (typeof PROGRESS_STATUSES)[number], ...(key !== undefined ? { key } : {}), ...(typeof at === 'string' ? { at: new Date(at).toISOString() } : {}) } } };
    }
    default:
      return bad('type');
  }
}

/** Checks a list of uids (tabs of a line, order of tabs) */
export function validateUidList(input: unknown, key: string, max: number): Checked<string[]> {
  if (!isRecordLike(input)) return bad('body');
  const list = input[key];
  if (!Array.isArray(list) || list.length > max) return bad(key);
  if (!list.every(isUidLike)) return bad(key);
  return { ok: true, value: [...new Set(list as string[])] };
}

/* ───────────── Notes (APP_NOTAS) ───────────── */

/** A plain-text note of the account (it belongs to no plan) */
export interface NoteInfo {
  uid: string;
  body: string;
  position: number;
  createdAt: string;
  updatedAt: string;
  /** v0.8.1: archived standalone notes keep their text and identity (null or absent: active) */
  archivedAt?: string | null;
}

export interface NotesResponse {
  notes: NoteInfo[];
}

export interface NoteResponse {
  note: NoteInfo;
}

/** Saving a note: its text, and the «updatedAt» it was read with (another save meanwhile → note-changed) */
export interface NoteSaveRequest {
  body: string;
  base?: string | null;
}

/* ───────────── Shared links (APP_COMPARTIR, APP_LECTURA, APP_REVOCAR) ───────────── */

export interface ShareInfo {
  id: number;
  token: string;
  label: string | null;
  /** Uids of the tabs it shows («*»: the whole plan) */
  tabs: string[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastSeenAt: string | null;
  /** The link to give, «{PUBLIC_APP_URL}/shr/{token}» (AP2_COMPARTIR_RUTA); null when PUBLIC_APP_URL is not set (the site builds it) */
  url?: string | null;
  /** v0.8.1: computed by the server from revokedAt / expiresAt (the history keeps every link) */
  status?: ShareStatus;
}

/** v0.8.1 · the state of a shared link in the list (active, expired or revoked: never deleted from the history) */
export type ShareStatus = 'active' | 'expired' | 'revoked';

export interface ShareCreateRequest {
  tabs: string[];
  label?: string | null;
  /** ISO instant; null or missing: it does not expire */
  expiresAt?: string | null;
}

export interface SharesResponse {
  shares: ShareInfo[];
}

/** What a shared link shows: a plan like the owner's, reduced to the tabs chosen (read only) */
export interface ShareViewResponse extends PlanResponse {
  share: {
    label: string | null;
    expiresAt: string | null;
    /** The whole plan (the main tab) or some tabs */
    all: boolean;
    /** Line of the anonymous steps that stand for what is outside (hidden in the view) */
    hiddenLine: string | null;
  };
}

/** Whether a shared link changed (asked every SYNC interval) */
export interface ShareHeadResponse {
  seq: number;
  hash: string;
  expiresAt: string | null;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Checks the creation of a shared link: some tabs (or «*»), a short label, a future expiry */
export function validateShareCreate(input: unknown, opts: { now: number; maxTabs: number; labelMax: number; all: string }): Checked<ShareCreateRequest> {
  if (!isRecordLike(input)) return bad('body');
  const tabs = input['tabs'];
  if (!Array.isArray(tabs) || tabs.length === 0 || tabs.length > opts.maxTabs + 1) return bad('tabs');
  if (!tabs.every((t) => t === opts.all || isUidLike(t))) return bad('tabs');
  const unique = [...new Set(tabs as string[])];
  const labelRaw = input['label'];
  const label = labelRaw === undefined || labelRaw === null || labelRaw === '' ? null : cleanField(labelRaw, opts.labelMax);
  if (labelRaw && !label) return bad('label');
  const exp = input['expiresAt'];
  if (exp !== undefined && exp !== null) {
    if (typeof exp !== 'string' || !ISO_INSTANT.test(exp)) return bad('expiresAt');
    const t = Date.parse(exp);
    if (!Number.isFinite(t) || t <= opts.now) return bad('expiresAt');
  }
  return { ok: true, value: { tabs: unique.includes(opts.all) ? [opts.all] : unique, label, expiresAt: typeof exp === 'string' ? new Date(Date.parse(exp)).toISOString() : null } };
}

/** Text field limited in length, without control characters (null when missing or wrong) */
export function cleanField(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t && t.length <= max ? t : null;
}

export type { TabDoc };

/* ───────────── v0.8.1 · server API contract of wave 2 (docs/v0.8.1/contracts/server-api.md) ───────────── */

/** GET /api/search: one node that matched, with where it is and the field that matched (AP2_BUSCADOR_UI) */
export interface SearchResult {
  uid: string;
  title: string;
  lineUid: string;
  lineName: string;
  /** Uids of the tabs that show its line (empty: only the main tab) */
  tabUids: string[];
  matched: { field: 'title' | 'description' | 'tags' | 'line' | 'tab' | 'attachment' | 'type'; text: string; attachmentName?: string };
}

export interface SearchResponse {
  results: SearchResult[];
  /** Cursor of the next page (null: no more) */
  next: string | null;
}

/** The text a person is writing for the assistant document, per account + flow (+ plan for an edit) (AP2_DOC_BORRADORES) */
export interface DraftInfo {
  flow: 'create' | 'update';
  /** The plan an «update» draft belongs to (null for «create») */
  planUid: string | null;
  text: string;
  /** Raised by every save: a save based on an older revision is refused with 409 «draft-conflict» */
  revision: number;
  updatedAt: string;
}

export interface DraftResponse {
  draft: DraftInfo | null;
}

/** PUT /api/drafts/:flow */
export interface DraftSaveRequest {
  text: string;
  /** The revision the client started from (null: none yet) */
  baseRevision: number | null;
  /**
   * «update» drafts: the plan the text was written for. When the account's plan is another one now
   * (it was replaced meanwhile), the save is refused with 409 «draft-plan-changed» instead of filing
   * the text under the new plan. Absent: the current plan (older clients).
   */
  planUid?: string | null;
}

/* ───────────── v0.8.1 · forced states and timer actions (AP2_FORZAR_ESTADO, AP2_TIMERS_FORZAR) ───────────── */

/** What a forced transition does, keyed by step uids (the API's identities) */
export interface TransitionPreviewInfo {
  /** Step uid */
  nodeId: string;
  from: (typeof PROGRESS_STATUSES)[number];
  to: (typeof PROGRESS_STATUSES)[number];
  allowed: boolean;
  /** Nothing is broken: a normal transition */
  normal: boolean;
  brokenRules: string[];
  /** Rules the person may confirm as an exception */
  exceptionsNeeded: string[];
  /** Rules that are never forced (resolve them at their origin: see `explanation`) */
  forbidden: string[];
  /** Uids of the steps each effect touches */
  effects: { nowAvailable: string[]; nowWaiting: string[]; nowExcluded: string[]; nowFailed: string[]; stillOpen: string[]; datesChanged: string[] };
  /** How to resolve the impediments upstream (core BlockExplanation), when there are */
  explanation: unknown;
  /** Send it back with the confirmation: a different one means the situation changed */
  digest: string;
}

export const TIMER_ACTIONS = ['complete-early', 'cancel', 'undo'] as const;
export type TimerActionName = (typeof TIMER_ACTIONS)[number];

/** POST /api/state/transition/preview */
export interface TransitionPreviewRequest {
  /** Step uid */
  nodeId: string;
  /** The state to force (or `timer`, an action on a timer) */
  to?: (typeof PROGRESS_STATUSES)[number];
  timer?: TimerActionName;
  /** Effective instant of a «done» (ISO), when it is not now */
  at?: string;
  reason?: string | null;
}

export interface TransitionPreviewResponse {
  preview: TransitionPreviewInfo;
  /** Revision of the plan and version of the record the preview was made on */
  rev: number;
  version: number;
}

/** POST /api/state/transition (X-Op-Id): the preview the person confirmed */
export interface TransitionCommitRequest extends TransitionPreviewRequest {
  /** Rules confirmed as exceptions (every one of `exceptionsNeeded`) */
  confirmed: string[];
  digest: string;
  /** Version of the record the preview showed (optional: another one is a 409 state-conflict) */
  version?: number;
}

export interface TransitionAuditInfo {
  id: number;
  nodeId: string;
  actor: string;
  from: string;
  to: string;
  rules: string[];
  reason: string | null;
  effectiveAt: string;
  createdAt: string;
  kind: 'transition' | 'timer' | 'timer-action';
}

export interface TransitionCommitResponse extends Head {
  records: Record<string, VersionedRecord>;
  preview: TransitionPreviewInfo;
  audit: TransitionAuditInfo;
}

/** GET /api/state/:uid/audit */
export interface TransitionAuditResponse {
  entries: TransitionAuditInfo[];
}

const TRANSITION_REASON_MAX = 500;

/** Checks a transition preview or commit from the network (the UI runs the same check before sending) */
export function validateTransitionRequest(input: unknown, commit: boolean): Checked<TransitionCommitRequest> {
  if (!isRecordLike(input)) return bad('body');
  const nodeId = input['nodeId'];
  if (!isUidLike(nodeId)) return bad('nodeId');
  const to = input['to'];
  const timer = input['timer'];
  if (to !== undefined && (typeof to !== 'string' || !(PROGRESS_STATUSES as readonly string[]).includes(to))) return bad('to');
  if (timer !== undefined && (typeof timer !== 'string' || !(TIMER_ACTIONS as readonly string[]).includes(timer))) return bad('timer');
  if ((to === undefined) === (timer === undefined)) return bad('to');
  const at = input['at'];
  if (at !== undefined && (typeof at !== 'string' || Number.isNaN(Date.parse(at)))) return bad('at');
  const reasonRaw = input['reason'];
  if (reasonRaw !== undefined && reasonRaw !== null && typeof reasonRaw !== 'string') return bad('reason');
  const reason = typeof reasonRaw === 'string' ? cleanField(reasonRaw, TRANSITION_REASON_MAX) : null;
  const value: TransitionCommitRequest = {
    nodeId,
    ...(to !== undefined ? { to: to as (typeof PROGRESS_STATUSES)[number] } : {}),
    ...(timer !== undefined ? { timer: timer as TimerActionName } : {}),
    ...(typeof at === 'string' ? { at: new Date(at).toISOString() } : {}),
    reason,
    confirmed: [],
    digest: '',
  };
  if (!commit) return { ok: true, value };
  const confirmed = input['confirmed'];
  if (!Array.isArray(confirmed) || confirmed.length > 32 || !confirmed.every((r) => typeof r === 'string' && /^[a-z][a-z-]{1,31}$/.test(r))) return bad('confirmed');
  const digest = input['digest'];
  if (typeof digest !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(digest)) return bad('digest');
  const version = input['version'];
  if (version !== undefined && (typeof version !== 'number' || !Number.isInteger(version) || version < 0)) return bad('version');
  return { ok: true, value: { ...value, confirmed: [...new Set(confirmed as string[])], digest, ...(typeof version === 'number' ? { version } : {}) } };
}
