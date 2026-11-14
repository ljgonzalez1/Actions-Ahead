import { UI_TIMING, type AttachmentOwnerKind, type LocaleCode } from '@plan/config';
import type {
  ActivityResponse,
  AdminMailReceipt,
  AdminMailStatus,
  AdminUser,
  AdminUsersResponse,
  AssistantDraft,
  AssistantDraftWrite,
  AttachmentUploadResponse,
  CorrectionPreview,
  CorrectionRequest,
  CorrectionResponse,
  AuditEntry,
  DatabaseBackupStatus,
  EditRequest,
  EditResponse,
  Head,
  IntentRequest,
  IntentResponse,
  IpRow,
  PlanChangeResponse,
  PlanResponse,
  PublicConfig,
  PushDeviceStatus,
  PushKeyResponse,
  PushSubscribeRequest,
  SessionResponse,
  ShareCreateRequest,
  ShareHeadResponse,
  ShareInfo,
  SharesResponse,
  ShareViewResponse,
  StepAttempts,
  NoteResponse,
  NotesResponse,
  NoteSaveRequest,
  AssistantDraftResponse,
  OfflineWrite,
  OpResponse,
  StorageUsage,
  SyncResponse,
  TabsResponse,
  TokenCreated,
  TokenInfo,
  TrimPreview,
  TrimResult,
  UploadApplyRequest,
  UploadChangePage,
  UploadPreviewRequest,
  UploadPreviewResponse,
  UserPrefs,
  VersionedRecord,
} from '@plan/core';
import { fileNameFrom } from '../lib/files.ts';
import { ackTime, ApiError, errorFrom, GATEWAY_ERRORS, noteContact, offlineError, timeoutError, type AckSize } from './http.ts';
import { deviceId } from './offline.ts';
import { newOpId, outcomeOf, runOp, type Attempt, type Outcome } from './ops.ts';

export { ApiError, setAckTimes, setUnauthorizedHandler, type AckSize } from './http.ts';

/**
 * HTTP client of the API.
 *
 * Every change waits for the server's acknowledgement for a limited time (2 s for a minor change,
 * 30 s for a major one such as a whole plan; both come from the server's configuration). The
 * time travels in «X-Ack-Timeout»: the server never commits a change after it, so a change that
 * was not confirmed in time was not made, and the person is told so. Without a connection no
 * change is attempted.
 *
 * Changes of the plan, the files and the preferences also carry an identifier («X-Op-Id», see
 * ops.ts): a late, «in progress» or lost answer is asked about every second for 10 s more
 * before the change is given up, and a retry can never apply it twice.
 */

interface SendOptions {
  /** A change: it waits for the acknowledgement this long at most */
  ack?: AckSize;
  timeoutMs?: number;
  raw?: Blob;
  contentType?: string;
  headers?: Record<string, string>;
}

async function send(method: string, path: string, body?: unknown, opts: SendOptions = {}): Promise<Response> {
  if (opts.ack && typeof navigator !== 'undefined' && navigator.onLine === false) throw offlineError();
  const headers: Record<string, string> = { 'X-Requested-With': 'plan', ...accountHeaders(), ...(opts.headers ?? {}) };
  if (opts.raw) headers['Content-Type'] = opts.contentType || 'application/octet-stream';
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  const ctrl = new AbortController();
  let timer: number | null = null;
  if (opts.ack) {
    headers['X-Ack-Timeout'] = String(ackTime(opts.ack));
    timer = window.setTimeout(() => ctrl.abort(), ackTime(opts.ack));
  } else timer = window.setTimeout(() => ctrl.abort(), opts.timeoutMs ?? UI_TIMING.requestTimeoutMs);
  const generation = authRequestGeneration();
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { method, credentials: 'include', headers, body: opts.raw ?? (body !== undefined ? JSON.stringify(body) : undefined), cache: 'no-store', signal: ctrl.signal });
  } catch {
    if (ctrl.signal.aborted && !opts.ack) throw new ApiError(0, 'unavailable', 'The server took too long to answer', {}, true);
    throw ctrl.signal.aborted ? timeoutError() : opts.ack ? offlineError() : new ApiError(0, 'unavailable', 'The server cannot be reached', {}, true);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  requireCurrentAuthRequest(generation);
  if (res.ok) {
    noteContact();
    return res;
  }
  throw await errorFrom(res, path, generation);
}

async function json<T>(method: string, path: string, body?: unknown, opts?: SendOptions): Promise<T> {
  const generation = authRequestGeneration();
  const res = await send(method, path, body, opts);
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => {
    // A proxy or an older server can return a page instead of data.
    throw new ApiError(res.status, 'server-error', 'The server answered something unexpected', {}, true);
  });
  requireCurrentAuthRequest(generation);
  return data as T;
}

/** One try of a change with fetch (small bodies: sent at once) */
function fetchAttempt(method: string, path: string, headers: Record<string, string>, payload: string | undefined): Attempt {
  const ctrl = new AbortController();
  const generation = authRequestGeneration();
  const outcome = fetch(apiUrl(path), { method, credentials: 'include', headers, body: payload, cache: 'no-store', signal: ctrl.signal }).then(
    (res) => outcomeOf(res, path, generation),
    (): Outcome => ({ kind: 'lost' }),
  );
  return { outcome, sent: Promise.resolve(Date.now()), abort: () => ctrl.abort() };
}

/**
 * One try of a change with a large body (files, whole plans): with progress, and its confirmation
 * time starts once the body was sent (a slow connection never turns into a false «not confirmed»).
 */
function xhrAttempt(path: string, headers: Record<string, string>, body: Blob | string, onProgress?: (fraction: number) => void): Attempt {
  const generation = authRequestGeneration();
  const xhr = new XMLHttpRequest();
  let markSent: (t: number) => void = () => undefined;
  const sent = new Promise<number>((r) => {
    markSent = r;
  });
  const outcome = new Promise<Outcome>((resolve) => {
    xhr.open('POST', apiUrl(path));
    xhr.withCredentials = true;
    xhr.responseType = 'text';
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.upload.onload = () => {
      onProgress?.(1);
      markSent(Date.now());
    };
    xhr.onload = () => {
      markSent(Date.now());
      if (xhr.status < 200 || xhr.status > 599) return resolve({ kind: 'lost' });
      const res = new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status, headers: { 'Content-Type': 'application/json' } });
      void outcomeOf(res, path, generation).then(resolve, () => resolve({ kind: 'lost' }));
    };
    xhr.onerror = () => resolve({ kind: 'lost' });
    xhr.onabort = () => resolve({ kind: 'lost' });
    xhr.send(body);
  });
  return { outcome, sent, abort: () => xhr.abort() };
}

/** A change that can be asked about (X-Op-Id): the routes of the API marked as such */
async function change<T>(method: string, path: string, body: unknown, size: AckSize, id = newOpId(), keepPending = false): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw offlineError();
  const headers: Record<string, string> = { 'X-Requested-With': 'plan', ...accountHeaders(), 'X-Ack-Timeout': String(ackTime(size)), 'X-Op-Id': id };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  return runOp<T>(id, size, () => fetchAttempt(method, path, headers, payload), true, keepPending);
}

/** A large change (a whole plan) sent with progress */
async function bigChange<T>(path: string, body: unknown, size: AckSize, onProgress?: (fraction: number) => void, id = newOpId()): Promise<T> {
  if (navigator.onLine === false) throw offlineError();
  const headers = { 'X-Requested-With': 'plan', ...accountHeaders(), 'X-Ack-Timeout': String(ackTime(size)), 'X-Op-Id': id, 'Content-Type': 'application/json' };
  const payload = JSON.stringify(body);
  return runOp<T>(id, size, () => xhrAttempt(path, headers, payload, onProgress), false);
}

async function download(path: string, fallback: string, init?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<{ blob: Blob; fileName: string }> {
  const res = await send(init?.method ?? 'GET', path, init?.body, { timeoutMs: init?.timeoutMs });
  return { blob: await res.blob(), fileName: fileNameFrom(res.headers.get('Content-Disposition'), fallback) };
}

/** Upload of a file with progress (a change that can be asked about; it is never sent twice by itself) */
function uploadFile(path: string, file: Blob, name: string, onProgress?: (fraction: number) => void): Promise<AttachmentUploadResponse> {
  if (navigator.onLine === false) return Promise.reject(offlineError());
  const id = newOpId();
  const headers = { 'X-Requested-With': 'plan', ...accountHeaders(), 'X-File-Name': encodeURIComponent(name), 'X-Ack-Timeout': String(ackTime('major')), 'X-Op-Id': id, 'Content-Type': file.type || 'application/octet-stream' };
  return runOp<AttachmentUploadResponse>(id, 'major', () => xhrAttempt(path, headers, file, onProgress), false);
}

/** Answers of the gateway when the API is down (kept for the screens that tell it apart) */
export const isGatewayError = (status: number): boolean => GATEWAY_ERRORS.includes(status);

const enc = encodeURIComponent;

/** The local date and time of this device, «YYYY-MM-DD_HH.MM» (the name suggested for the YAML: plan.<stamp>.yaml) */
function localStamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}.${pad(d.getMinutes())}`;
}

export const api = {
  config: () => json<PublicConfig>('GET', '/api/config'),

  /* Session */
  requestReset: (email: string) => json<void>('POST', '/api/auth/password-reset', { email }),
  confirmReset: (token: string, password: string) => json<void>('POST', '/api/auth/password-reset/confirm', { token, password }),
  login: (username: string, password: string) => json<SessionResponse>('POST', '/api/auth/login', { username, password }),
  logout: () => send('POST', '/api/auth/logout', { device: deviceId() }),
  register: (body: Record<string, string>) => json<{ status: 'pending' }>('POST', '/api/auth/register', body, { timeoutMs: UI_TIMING.longRequestTimeoutMs }),
  me: (boot = false) => json<SessionResponse>('GET', '/api/auth/me', undefined, boot ? { timeoutMs: UI_TIMING.sessionProbeTimeoutMs } : undefined),
  setLocale: (locale: LocaleCode) => json<SessionResponse>('PUT', '/api/me/locale', { locale }, { ack: 'minor' }),
  setPrefs: (prefs: UserPrefs) => change<SessionResponse & Partial<Head>>('PUT', '/api/me/prefs', prefs, 'minor'),
  setProfile: (profile: Record<string, string | null>) => json<SessionResponse>('PUT', '/api/me/profile', profile, profile.avatar ? { timeoutMs: UI_TIMING.longRequestTimeoutMs } : undefined),
  avatar: async (version: string, userId?: number) =>
    (await send('GET', `${userId === undefined ? '/api/me/avatar' : `/api/admin/users/${userId}/avatar`}?v=${enc(version)}`, undefined, { timeoutMs: UI_TIMING.longRequestTimeoutMs })).blob(),
  uploadAvatar: (file: File, revision: number) => json<SessionResponse>('PUT', '/api/me/avatar', undefined, {
    raw: file, contentType: file.type, ack: 'major', headers: { 'X-Avatar-Revision': String(revision) },
  }),
  removeAvatar: (revision: number) => json<SessionResponse>('DELETE', '/api/me/avatar', undefined, {
    ack: 'minor', headers: { 'X-Avatar-Revision': String(revision) },
  }),
  changePassword: (current: string, next: string) => json<void>('POST', '/api/me/password', { current, next }, { ack: 'minor' }),
  tokens: () => json<{ tokens: TokenInfo[] }>('GET', '/api/me/tokens'),
  createToken: (name: string, days: number) => json<TokenCreated>('POST', '/api/me/tokens', { name, days }, { ack: 'minor' }),
  revokeToken: (id: number) => json<void>('DELETE', `/api/me/tokens/${id}`, undefined, { ack: 'minor' }),
  activity: () => json<ActivityResponse>('GET', '/api/me/activity'),

  /* The plan */
  plan: () => json<PlanResponse>('GET', `/api/plan?device=${enc(deviceId())}`),
  sync: (seq: number, hash: string) => json<SyncResponse>('GET', `/api/sync?seq=${seq}&hash=${enc(hash)}&device=${enc(deviceId())}`),
  edit: (req: EditRequest, size: AckSize = 'minor') => change<EditResponse>('POST', '/api/plan/edit', req, size),
  intent: (req: IntentRequest) => change<IntentResponse>('POST', '/api/state/intent', req, 'minor'),
  completeSelection: (steps: { uid: string; version: number }[]) => change<Head & { records: Record<string, VersionedRecord> }>('POST', '/api/state/complete-selection', { steps }, 'major'),
  operation: (id: string) => json<OpResponse>('GET', `/api/ops/${enc(id)}`).then((r) => r.op),
  /** Atomic with the operation's commit: either it was applied or can never be applied later. */
  abandonOperation: (id: string) => json<OpResponse>('POST', `/api/ops/${enc(id)}/abandon`, {}).then((r) => r.op),
  replayIntent: (req: IntentRequest, offline: OfflineWrite, id: string) => change<IntentResponse>('POST', '/api/state/intent', { ...req, offline }, 'minor', id, true),
  lineState: (uid: string, collapsed: boolean) => change<Head>('PUT', `/api/lines/${enc(uid)}/state`, { collapsed }, 'minor'),
  lineTabs: (uid: string, tabs: string[]) => change<TabsResponse>('PUT', `/api/lines/${enc(uid)}/tabs`, { tabs }, 'minor'),
  createTab: (name: string, icon: string | null, color: string | null) => change<TabsResponse>('POST', '/api/tabs', { name, icon, color }, 'minor'),
  updateTab: (uid: string, patch: { name?: string; icon?: string | null; color?: string | null }) => change<TabsResponse>('PATCH', `/api/tabs/${enc(uid)}`, patch, 'minor'),
  deleteTab: (uid: string) => change<TabsResponse>('DELETE', `/api/tabs/${enc(uid)}`, undefined, 'minor'),
  orderTabs: (order: string[]) => change<TabsResponse>('PUT', '/api/tabs/order', { order }, 'minor'),
  tabLines: (uid: string, lines: string[]) => change<TabsResponse>('PUT', `/api/tabs/${enc(uid)}/lines`, { lines }, 'minor'),
  uploadPreview: (body: UploadPreviewRequest, onProgress?: (f: number) => void) => bigChange<UploadPreviewResponse>('/api/plan/upload/preview', body, 'major', onProgress),
  uploadDetails: (token: string, offset: number) => json<UploadChangePage>('POST', '/api/plan/upload/details', { token, offset }),
  uploadApply: (body: UploadApplyRequest, onProgress?: (f: number) => void, id?: string) => bigChange<PlanChangeResponse>('/api/plan/upload/apply', body, 'major', onProgress, id),
  restore: () => change<PlanChangeResponse>('POST', '/api/plan/restore', {}, 'major'),
  // Shared links (the owner) and what they show (anyone with the token)
  shares: () => json<SharesResponse>('GET', '/api/shares'),
  createShare: (body: ShareCreateRequest) => change<{ share: ShareInfo }>('POST', '/api/shares', body, 'minor'),
  revokeShare: (id: number) => change<{ share: ShareInfo }>('POST', `/api/shares/${id}/revoke`, {}, 'minor'),
  deleteShare: (id: number) => change<void>('DELETE', `/api/shares/${id}`, undefined, 'minor'),
  shareView: (token: string) => json<ShareViewResponse>('GET', `/api/share/${enc(token)}`),
  shareHead: (token: string) => json<ShareHeadResponse>('GET', `/api/share/${enc(token)}/head`),
  notes: () => json<NotesResponse>('GET', '/api/notes'),
  assistantDraft: (mode: 'create' | 'update', planUid: string) => json<AssistantDraftResponse>('GET', `/api/docs/draft?mode=${mode}&planUid=${enc(planUid)}`).then((r) => r.draft),
  saveAssistantDraft: (mode: 'create' | 'update', planUid: string, request: string, structure: string, baseVersion: number) => change<AssistantDraftResponse>('POST', '/api/docs/draft', { mode, planUid, request, structure, baseVersion }, 'minor').then((r) => r.draft),
  createNote: (body: string) => change<NoteResponse>('POST', '/api/notes', { body }, 'minor'),
  /** The floppy-disk button: the text, and the version it was read from */
  saveNote: (uid: string, body: string, base: string | null) => change<NoteResponse>('POST', `/api/notes/${enc(uid)}`, { body, base } satisfies NoteSaveRequest, 'minor'),
  archiveNote: (uid: string, archived: boolean) => change<NoteResponse>('PUT', `/api/notes/${enc(uid)}/archive`, { archived }, 'minor'),
  deleteNote: (uid: string) => change<void>('DELETE', `/api/notes/${enc(uid)}`, undefined, 'minor'),
  downloadYaml: () => download('/api/plan/yaml', 'tasks.yaml'),
  assistantDoc: (mode: 'create' | 'update', request: string, structure = '') => download('/api/docs/assistant', `assistant-${mode}.docx`, { method: 'POST', body: { mode, request, structure, stamp: localStamp() }, timeoutMs: UI_TIMING.assistantDocTimeoutMs }),

  /* Files of the steps */
  /** A file for a step or a line (same kinds and limits) */
  upload: (ownerKind: AttachmentOwnerKind, owner: string, file: Blob, name: string, onProgress?: (f: number) => void) => uploadFile(`/api/${ownerKind === 'line' ? 'lines' : 'steps'}/${enc(owner)}/attachments`, file, name, onProgress),
  removeAttachment: (uid: string) => change<Head & { storage: StorageUsage }>('DELETE', `/api/attachments/${enc(uid)}`, undefined, 'minor'),
  attachmentUrl: (uid: string, inline = false) => apiUrl(`/api/attachments/${enc(uid)}${inline ? '?inline=1' : ''}`),
  thumbUrl: (uid: string) => apiUrl(`/api/attachments/${enc(uid)}/thumb`),
  downloadAttachment: (uid: string, fallback: string) => download(`/api/attachments/${enc(uid)}`, fallback),

  /* Notifications */
  pushKey: () => json<PushKeyResponse>('GET', '/api/push/key'),
  pushStatus: (endpointHash?: string) => json<PushDeviceStatus>('GET', `/api/push/status?device=${enc(deviceId())}${endpointHash ? `&endpointHash=${enc(endpointHash)}` : ''}`),
  pushSubscribe: (sub: Omit<PushSubscribeRequest, 'device'>) => json<void>('POST', '/api/push/subscribe', { ...sub, device: deviceId() }, { ack: 'minor' }),
  pushUnsubscribe: (endpointHash?: string) => json<void>('POST', '/api/push/unsubscribe', { device: deviceId(), endpointHash }, { ack: 'minor' }),
  pushTest: () => json<{ sent: number }>('POST', '/api/push/test', { device: deviceId() }),

  /* SMTP configuration, verification and administrative messaging (administrator only) */
  smtpStatus: () => json<{ smtp: import('./smtpTypes.ts').SmtpStatus }>('GET', '/api/admin/smtp'),
  smtpSave: (settings: import('./smtpTypes.ts').SmtpDraft) => json<{ smtp: import('./smtpTypes.ts').SmtpStatus }>('PUT', '/api/admin/smtp', settings),
  smtpRequestTest: (recipient: string) => json<{ requested: boolean; expiresAt: string }>('POST', '/api/admin/smtp/test', { recipient }),
  smtpVerify: (code: string, version: number) => json<{ smtp: import('./smtpTypes.ts').SmtpStatus }>('POST', '/api/admin/smtp/verify', { code, version }),
  smtpSend: (message: { requestId: string; userId: number; recipientEmail: string; subject: string; text: string }) => json<{ status: string; requestId: string }>('POST', '/api/admin/smtp/messages', message, { timeoutMs: 90000 }),

  /* Administration */
  backupStatus: () => json<{ emailVerified: boolean; backup: { configured: boolean; enabled: boolean; state: string; generation: number; lastSuccessAt: string | null; stalledSince: string | null; errorCode: string | null; pendingBytes: number | null } }>('GET', '/api/admin/backup'),
  backupToggle: (enabled: boolean, generation: number) => json<{ backup: { configured: boolean; enabled: boolean; state: string; generation: number; lastSuccessAt: string | null; stalledSince: string | null; errorCode: string | null; pendingBytes: number | null } }>('PUT', '/api/admin/backup', { enabled, generation }, { ack: 'minor' }),
  backupMailRequest: () => json<{ requested: boolean }>('POST', '/api/admin/backup/mail/request', {}),
  backupMailConfirm: (code: string) => json<{ verified: boolean }>('POST', '/api/admin/backup/mail/confirm', { code }),
  users: () => json<AdminUsersResponse>('GET', '/api/admin/users'),
  mailSettings: () => json<AdminMailStatus>('GET', '/api/admin/mail'),
  saveMailSettings: (settings: Record<string, unknown>) => json<AdminMailStatus>('PUT', '/api/admin/mail', settings),
  sendMailCode: (revision: string, to: string) => json<{ attempt: string }>('POST', '/api/admin/mail/test', { revision, to }, { timeoutMs: UI_TIMING.longRequestTimeoutMs }),
  verifyMailCode: (revision: string, attempt: string, code: string) => json<AdminMailStatus>('POST', '/api/admin/mail/verify', { revision, attempt, code }),
  sendAdminMessage: (body: { id: string; revision: string; userId: number; to: string; subject: string; message: string }) =>
    json<AdminMailReceipt>('POST', '/api/admin/mail/messages', body),
  adminMessageReceipt: (id: string) => json<AdminMailReceipt>('GET', `/api/admin/mail/messages/${enc(id)}`),
  createUser: (body: Record<string, unknown>) => json<{ user: AdminUser }>('POST', '/api/admin/users', body, { ack: 'minor' }),
  updateUser: (id: number, body: Record<string, unknown>) => json<{ user: AdminUser }>('PATCH', `/api/admin/users/${id}`, body, { ack: 'minor' }),
  setUserPassword: (id: number, password: string) => json<void>('PUT', `/api/admin/users/${id}/password`, { password }, { ack: 'minor' }),
  approveUser: (id: number) => json<{ user: AdminUser }>('POST', `/api/admin/users/${id}/approve`, {}, { ack: 'minor' }),
  freezeUser: (id: number, frozen: boolean) => json<{ user: AdminUser }>('POST', `/api/admin/users/${id}/${frozen ? 'freeze' : 'unfreeze'}`, {}, { ack: 'minor' }),
  deleteUser: (id: number) => json<void>('DELETE', `/api/admin/users/${id}`, undefined, { ack: 'major' }),
  audit: () => json<{ entries: AuditEntry[] }>('GET', '/api/admin/audit'),
  ips: () => json<{ rows: IpRow[] }>('GET', '/api/admin/ips'),
  backupStatus: () => json<DatabaseBackupStatus>('GET', '/api/admin/backup'),
  changeBackup: (action: 'enable' | 'disable' | 'reclone', target: string, generation: number) =>
    json<DatabaseBackupStatus>('POST', '/api/admin/backup', { action, target, generation }),
  trimPreview: () => json<TrimPreview>('POST', '/api/admin/trim/preview', {}),
  trimApply: (token: string) => json<TrimResult>('POST', '/api/admin/trim/apply', { token }, { ack: 'major' }),
};
