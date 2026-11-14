import type { OfflineAnchor } from './offline.ts';
import {
  PLAN_LIMITS,
  PROGRESS_LIMITS,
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
import type { LineState, NodeRecord, StateExceptionRule } from './model.ts';
import type { Intent, IntentMessage } from './engine/actions.ts';
import type { BlockerAnalysis } from './engine/blockers.ts';
import type { CorrectionEffect, CorrectionTarget } from './engine/correction.ts';
import type { ProfileFields } from './policy.ts';
import { parseLocal } from './dates.ts';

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
  'avatar-invalid',
  'avatar-revision',
  'avatar-conflict',
  'avatar-unavailable',
  'account-status',
  'user-not-found',
  'api-access',
  'token-limit',
  'plan-conflict',
  'plan-invalid',
  'state-conflict',
  'option-selected',
  'selection-too-complex',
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
  // v7
  'op-abandoned',
  'op-unknown',
  /** (the app) a change was made but its answer was lost: the plan was brought up to date */
  'op-applied',
  'upload-intent',
  'replace-unconfirmed',
  'upload-names',
  'upload-extension',
  'upload-parts',
  'note-not-found',
  'note-limit',
  'note-too-long',
  /** The note was saved from somewhere else since this copy was read (the copy is kept apart) */
  'note-changed',
  'draft-changed',
  'share-not-found',
  'share-gone',
  'share-limit',
  'share-invalid',
  'checklist-pending',
  'checklist-invalid',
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
  /** Age of the receipt on the server, unaffected by the device clock. */
  ageMs?: number;
  /** The plan checkpoint written atomically with a completed mutation. */
  committedHead?: Head & { rev: number };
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
  /** Changes when the owner publishes a new photo. The bytes have a separate authenticated route. */
  avatarVersion?: string;
}

export interface AdminMailSettings {
  enabled: boolean;
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  authenticate: boolean;
  from: string;
  fromName: string | null;
}

export interface AdminMailStatus {
  /** Whether the application has a key for the SMTP credentials. */
  canConfigure: boolean;
  revision: string | null;
  settings: AdminMailSettings | null;
  verifiedAt: string | null;
}

export type MailDeliveryState = 'pending' | 'sending' | 'accepted' | 'failed' | 'uncertain' | 'disabled';

export interface AdminMailReceipt {
  state: MailDeliveryState;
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
  hasAvatar: boolean;
  avatarRevision: number;
  apiAccess: boolean;
  prefs: UserPrefs;
}

export interface SessionResponse {
  user: SessionUser;
}

export interface RegisterRequest extends ProfileFields {
  username: string;
  password: string;
  notes?: string;
  locale?: string;
  avatarData?: string;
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
  hasAvatar: boolean;
  avatarRevision: number;
}

export interface AdminUsersResponse {
  users: AdminUser[];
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
  offlineAnchor?: OfflineAnchor;
  serverNow?: number;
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
  needsCorrection?: 'done' | 'pending';
  loopRestarted?: { head: string; iteration: number };
}

export interface CorrectionRequest {
  uid: string;
  version: number;
  target: CorrectionTarget;
}

export interface CorrectionPreview {
  token: string | null;
  diagnosis: BlockerAnalysis;
  effects: CorrectionEffect[];
  affected: number;
  timer?: string | null;
  rules: StateExceptionRule[];
}

export interface CorrectionResponse extends Head {
  records: Record<string, VersionedRecord>;
}

export interface StepAttempts {
  entries: Array<{ attempt: number; startedAt: string | null; endedAt: string; outcome: 'retry' | 'done' }>;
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
  | 'decision-mode-changed'
  | 'decision-options-changed'
  | 'group-changed'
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
 * the current one; «modify» updates the current plan (the same plan, or «mode: lines»).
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
  mode: 'full' | 'lines';
  intent: UploadIntent;
  /** The files, in the order they were combined (by their part number) */
  files: string[];
  /** Bytes of all the files together (what counts against the largest plan) */
  bytes: number;
  issues: Issue[];
  summary: ChangeSummary;
  /** Number of items available in the paged field-level comparison. */
  detailCount: number;
  /** Whole lines explicitly removed by a modification. */
  removedLines: number;
  stats: { lines: number; steps: number; tabs: number };
  /** Files of steps that disappear (they are deleted when applied) */
  filesLost: number;
  /**
   * Replacing the current plan: what it has now. `confirm`: it has content, so both confirmations
   * of REPLACE_CONFIRMATIONS are needed (not for an empty plan or a new account).
   */
  replace: { confirm: boolean; lines: number; steps: number; files: number } | null;
}

export interface UploadChangeDetail {
  kind: 'create' | 'change' | 'delete';
  target: 'plan' | 'line' | 'step' | 'tab' | 'timeline';
  uid?: string;
  label: string;
  fields: Array<{ name: string; before?: unknown; after?: unknown }>;
}

export interface UploadChangePage {
  offset: number;
  previous: number | null;
  next: number | null;
  items: UploadChangeDetail[];
}

export interface UploadApplyRequest extends UploadPreviewRequest {
  token: string;
  /** Both, when replacing a plan with content (REPLACE_CONFIRMATIONS) */
  confirmations?: string[];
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

/** GET /api/sync?seq=&hash= */
export type SyncResponse = { offlineAnchor?: OfflineAnchor } & (Head & ({ reset: false; changes: Change[] } | { reset: true }));

/* ───────────── Files ───────────── */

export interface AttachmentUploadResponse extends Head {
  attachment: AttachmentMeta;
  storage: StorageUsage;
}

/* ───────────── Activity, push, documents ───────────── */

export interface AssistantDraft {
  revision: string | null;
  request: string;
  structure: string;
}

export interface AssistantDraftWrite extends AssistantDraft {
  mode: 'create' | 'update';
  planUid?: string;
  offline?: OfflineWrite;
}

export interface ActivityResponse {
  entries: AuditEntry[];
}

export interface PushKeyResponse {
  publicKey: string;
}

export interface PushDeviceStatus {
  endpointHash: string | null;
  /** An earlier installation saved the endpoint before attaching it to a device. */
  needsBinding?: boolean;
  /** The account opted in and this device needs a replacement endpoint. */
  needsRenewal?: boolean;
}

export interface PushSubscribeRequest {
  device: string;
  endpoint: string;
  expirationTime?: number | null;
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

/** Checks a progress intent (check, uncheck, choose, value, accept a failure) */
export function validateIntent(input: unknown): Checked<IntentRequest> {
  if (!isRecordLike(input)) return bad('body');
  const { intent, version } = input;
  if (!isRecordLike(intent)) return bad('intent');
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) return bad('version');
  const nodeId = intent['nodeId'];
  if (!isUidLike(nodeId)) return bad('nodeId');
  const type = intent['type'];
  const confirmLate = intent['confirmLate'] === true;
  const eventId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_-]{3,80}$/.test(v);
  const key = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(v);
  const decimal = (v: unknown): v is string => typeof v === 'string' && /^(?:0|[1-9]\d{0,29})(?:\.\d{1,12})?$/.test(v);
  const reason = intent['reason'];
  if (reason !== undefined && (typeof reason !== 'string' || reason.length > 512 || CONTROL_CHARS.test(reason))) return bad('reason');
  switch (type) {
    case 'quota.result':
      if (!eventId(intent['id']) || !key(intent['period']) || !key(intent['opportunity']) || !['success', 'failure', 'pending'].includes(String(intent['outcome']))) return bad('quota');
      return { ok: true, value: { version, intent: { type, nodeId, id: intent['id'], period: intent['period'], opportunity: intent['opportunity'], outcome: intent['outcome'] as 'success' | 'failure' | 'pending', ...(typeof reason === 'string' ? { reason } : {}) } } };
    case 'quota.close':
      if (!key(intent['period'])) return bad('period');
      return { ok: true, value: { version, intent: { type, nodeId, period: intent['period'] } } };
    case 'partial.update':
      if (!eventId(intent['id']) || !key(intent['contribution']) || (intent['amount'] !== null && !decimal(intent['amount']))) return bad('partial');
      return { ok: true, value: { version, intent: { type, nodeId, id: intent['id'], contribution: intent['contribution'], amount: intent['amount'] as string | null, ...(typeof reason === 'string' ? { reason } : {}) } } };
    case 'money.set':
    case 'money.pay':
    case 'money.refund':
      if (!eventId(intent['id']) || !decimal(intent['amount']) || typeof intent['confirm'] !== 'boolean') return bad('money');
      if (type === 'money.refund' && (typeof reason !== 'string' || !reason.trim())) return bad('reason');
      return { ok: true, value: { version, intent: { type, nodeId, id: intent['id'], amount: intent['amount'], confirm: intent['confirm'], ...(type === 'money.pay' ? {} : { reason: typeof reason === 'string' ? reason : '' }) } as Intent } };
    case 'phase': {
      const phase = intent['phase'];
      if (phase !== 'doing' && phase !== 'cancelled' && phase !== null) return bad('phase');
      return { ok: true, value: { version, intent: { type, nodeId, phase } } };
    }
    case 'toggle':
    case 'uncheck':
    case 'retry':
      return { ok: true, value: { version, intent: type === 'toggle' ? { type, nodeId, confirmLate } : { type, nodeId } } };
    case 'check': {
      const v = intent['value'];
      if (v !== undefined && (typeof v !== 'string' || v.length > PROGRESS_LIMITS.value || !VALUE_DATE.test(v) || !parseLocal(v, 'UTC'))) return bad('value');
      return { ok: true, value: { version, intent: v === undefined ? { type, nodeId, confirmLate } : { type, nodeId, value: v, confirmLate } } };
    }
    case 'choose': {
      const option = intent['option'];
      if (option !== null && (typeof option !== 'string' || option.length > PLAN_LIMITS.option || CONTROL_CHARS.test(option))) return bad('option');
      return { ok: true, value: { version, intent: { type, nodeId, option } } };
    }
    case 'discard':
    case 'restore': {
      const option = intent['option'];
      if (typeof option !== 'string' || !option || option.length > PLAN_LIMITS.option || CONTROL_CHARS.test(option)) return bad('option');
      return { ok: true, value: { version, intent: { type, nodeId, option } } };
    }
    case 'decide': {
      const options = intent['options'];
      if (!Array.isArray(options) || options.length > PLAN_LIMITS.options || new Set(options).size !== options.length
        || !options.every((option): option is string => typeof option === 'string' && !!option && option.length <= PLAN_LIMITS.option && !CONTROL_CHARS.test(option))) return bad('options');
      return { ok: true, value: { version, intent: { type, nodeId, options } } };
    }
    case 'discard-option':
    case 'restore-option': {
      const option = intent['option'];
      if (typeof option !== 'string' || !option || option.length > PLAN_LIMITS.option || CONTROL_CHARS.test(option)) return bad('option');
      return { ok: true, value: { version, intent: { type, nodeId, option } } };
    }
    case 'value': {
      const v = intent['value'];
      if (v !== null && (typeof v !== 'string' || v.length > PROGRESS_LIMITS.value || !VALUE_DATE.test(v) || !parseLocal(v, 'UTC'))) return bad('value');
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

/* ───────────── Assistant request drafts (AP2_DOC_BORRADORES) ───────────── */

export interface AssistantDraft {
  mode: 'create' | 'update';
  /** Empty for creation; the immutable plan UID for modification. */
  planUid: string;
  request: string;
  structure: string;
  revision: number;
  updatedAt: string | null;
}

export interface AssistantDraftResponse {
  draft: AssistantDraft;
}

/* ───────────── Notes (APP_NOTAS) ───────────── */

/** A plain-text note of the account (it belongs to no plan) */
export interface NoteInfo {
  archivedAt: string | null;
  uid: string;
  body: string;
  position: number;
  createdAt: string;
  updatedAt: string;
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
}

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

export type DatabaseBackupStatus =
  | { state: 'unconfigured' }
  | {
      state: 'disabled' | 'rebuilding' | 'ready' | 'blocked';
      target: string;
      generation: number;
      checkpoint: string;
      pending: number;
      lastSuccess: string | null;
      failure: { since: string | null; batch: string | null; reason: string } | null;
    };
