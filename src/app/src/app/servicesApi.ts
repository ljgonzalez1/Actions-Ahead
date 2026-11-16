import { MAIL_WAIT, UI_TIMING } from '@plan/config';
import type {
  AdminMessagePreview,
  AdminMessageRequest,
  AdminMessageSendRequest,
  AdminMessageSendResponse,
  AdminProfileRequest,
  AvatarCrop,
  ErrorMailLimitSave,
  ErrorMailLimitView,
  MailOutboxEntry,
  MailOutboxResponse,
  MailSettingsSaveRequest,
  MailSettingsView,
  MailTestRequest,
  MailTestResponse,
  MailVerifyRequest,
  PasswordResetCheckResponse,
  RegistrationAvatarResponse,
  SessionResponse,
  StorageDeletionEntry,
  StoragePurgePreview,
  StoragePurgeResult,
  StorageReconcileResult,
  StorageSummary,
  NetworkSettingsSaveRequest,
  NetworkSettingsView,
} from '@plan/core';
import { ackTime, ApiError, apiFetch, asApiError, ensureApi, errorFrom, noteContact, noteSessionGrant, offlineError, openApiXhr, timeoutError, type AckSize } from './http.ts';

/**
 * HTTP client of the services (kept apart from api.ts so the areas do not collide): avatars,
 * the password recovery, and the administration of mail, messages, storage and the own profile.
 * Same conventions as api.ts: «X-Requested-With», the session cookie, a confirmation time for
 * changes («X-Ack-Timeout») and an abort for reads that stall.
 */

interface Options {
  /** A change: waits for the confirmation this long at most */
  ack?: AckSize;
  /** Waits this long instead (the server waits for the mail server before answering) */
  timeoutMs?: number;
}

/** The administration waits for the mail server's answer: the API waits 25 s, the gateway 27 s, the browser 29 s (MAIL_WAIT) */
const MAIL_WAIT_MS = MAIL_WAIT.clientTimeoutMs;

async function send(method: string, path: string, body?: unknown, opts: Options = {}): Promise<Response> {
  if (opts.ack && typeof navigator !== 'undefined' && navigator.onLine === false) throw offlineError();
  const headers: Record<string, string> = { 'X-Requested-With': 'plan' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const timeout = opts.timeoutMs ?? (opts.ack ? ackTime(opts.ack) : UI_TIMING.requestTimeoutMs);
  if (opts.ack) headers['X-Ack-Timeout'] = String(timeout);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res: Response;
  try {
    res = await apiFetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store', signal: ctrl.signal });
  } catch {
    if (ctrl.signal.aborted) throw opts.ack ? timeoutError() : new ApiError(0, 'unavailable', 'The server took too long to answer', {}, true);
    throw opts.ack ? offlineError() : new ApiError(0, 'unavailable', 'The server cannot be reached', {}, true);
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) {
    noteContact();
    return res;
  }
  throw await errorFrom(res, path);
}

async function json<T>(method: string, path: string, body?: unknown, opts?: Options): Promise<T> {
  const res = await send(method, path, body, opts);
  if (res.status === 204) return undefined as T;
  try {
    const parsed = (await res.json()) as T;
    noteSessionGrant(parsed);
    return parsed;
  } catch {
    throw new ApiError(res.status, 'server-error', 'The server answered something unexpected', {}, true);
  }
}

/**
 * A picture sent as it is (raw body), with progress. Its confirmation time starts once the body
 * was sent, so a slow connection never turns into a false «not confirmed».
 */
function uploadPicture<T>(method: 'PUT' | 'POST', path: string, file: Blob, onProgress?: (fraction: number) => void): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.reject(offlineError());
  return ensureApi().then(() => new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      if (timer === null) timer = setTimeout(() => xhr.abort(), ackTime('major'));
    };
    openApiXhr(xhr, method, path);
    xhr.responseType = 'text';
    xhr.setRequestHeader('X-Requested-With', 'plan');
    xhr.setRequestHeader('X-Ack-Timeout', String(ackTime('major')));
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.upload.onload = () => {
      onProgress?.(1);
      arm();
    };
    xhr.onload = () => {
      if (timer !== null) clearTimeout(timer);
      const res = new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status || 500, headers: { 'Content-Type': 'application/json' } });
      if (res.ok) {
        noteContact();
        if (xhr.status === 204) return resolve(undefined as T);
        res.json().then(
          (v) => resolve(v as T),
          () => reject(new ApiError(res.status, 'server-error', 'The server answered something unexpected', {}, true)),
        );
      } else void errorFrom(res, path).then(reject, reject);
    };
    xhr.onerror = () => {
      if (timer !== null) clearTimeout(timer);
      reject(offlineError());
    };
    xhr.onabort = () => reject(timeoutError());
    xhr.send(file);
  })).catch((e: unknown) => {
    throw asApiError(e);
  });
}

const enc = encodeURIComponent;

/** The crop and the expected revision as query values */
function avatarQuery(crop: AvatarCrop | null, rev?: number): string {
  const q = new URLSearchParams();
  if (crop) {
    q.set('x', crop.x.toFixed(6));
    q.set('y', crop.y.toFixed(6));
    q.set('size', crop.size.toFixed(6));
  }
  if (rev !== undefined) q.set('rev', String(rev));
  const s = q.toString();
  return s ? `?${s}` : '';
}

export const servicesApi = {
  /* Avatars (REQ_AVATAR_*) */
  registrationAvatar: (file: Blob, crop: AvatarCrop | null, onProgress?: (f: number) => void) => uploadPicture<RegistrationAvatarResponse>('POST', `/api/auth/register/avatar${avatarQuery(crop)}`, file, onProgress),
  replaceAvatar: (file: Blob, crop: AvatarCrop | null, rev: number, onProgress?: (f: number) => void) => uploadPicture<SessionResponse>('PUT', `/api/me/avatar${avatarQuery(crop, rev)}`, file, onProgress),
  removeAvatar: (rev: number) => json<SessionResponse>('DELETE', `/api/me/avatar?rev=${rev}`, undefined, { ack: 'minor' }),

  /* Password recovery (REQ_RECOVER_PASSWORD) */
  requestReset: (email: string) => json<{ status: 'sent' }>('POST', '/api/auth/password-reset', { email }, { ack: 'minor', timeoutMs: ackTime('major') }),
  checkReset: (token: string) => json<PasswordResetCheckResponse>('POST', '/api/auth/password-reset/check', { token }),
  confirmReset: (token: string, password: string) => json<void>('POST', '/api/auth/password-reset/confirm', { token, password }, { ack: 'minor', timeoutMs: ackTime('major') }),

  /* The administrator's own profile (REQ_ADMIN_PROFILE) */
  adminProfile: (body: AdminProfileRequest) => json<SessionResponse>('PUT', '/api/admin/profile', body, { ack: 'minor' }),

  /* Mail (REQ_MAIL_PANEL, REQ_MAIL_VERIFY, REQ_MAIL_MESSAGES) */
  mailSettings: () => json<MailSettingsView>('GET', '/api/admin/mail'),
  saveMail: (body: MailSettingsSaveRequest) => json<MailSettingsView>('PUT', '/api/admin/mail', body, { ack: 'minor' }),
  testMail: (body: MailTestRequest) => json<MailTestResponse>('POST', '/api/admin/mail/test', body, { ack: 'minor', timeoutMs: MAIL_WAIT_MS }),
  verifyMail: (body: MailVerifyRequest) => json<MailSettingsView>('POST', '/api/admin/mail/verify', body, { ack: 'minor' }),
  outbox: () => json<MailOutboxResponse>('GET', '/api/admin/mail/outbox'),
  // The daily limit of error e-mails to the administrator (ERROR_REPORTS)
  errorMailLimit: () => json<ErrorMailLimitView>('GET', '/api/admin/error-reports'),
  saveErrorMailLimit: (body: ErrorMailLimitSave) => json<ErrorMailLimitView>('PUT', '/api/admin/error-reports', body, { ack: 'minor' }),
  retryOutbox: (id: number) => json<{ entry: MailOutboxEntry }>('POST', `/api/admin/mail/outbox/${enc(String(id))}/retry`, {}, { ack: 'minor', timeoutMs: MAIL_WAIT_MS }),
  previewMessage: (body: AdminMessageRequest) => json<AdminMessagePreview>('POST', '/api/admin/mail/messages/preview', body),
  sendMessage: (body: AdminMessageSendRequest) => json<AdminMessageSendResponse>('POST', '/api/admin/mail/messages', body, { ack: 'minor', timeoutMs: MAIL_WAIT_MS }),

  /* Storage (REQ_S3_REFERENCES, REQ_S3_TRIM) */
  // Network settings of the administration (REQ_NETWORK_PANEL)
  network: () => json<NetworkSettingsView>('GET', '/api/admin/network'),
  saveNetwork: (body: NetworkSettingsSaveRequest) => json<NetworkSettingsView>('PUT', '/api/admin/network', body, { ack: 'minor' }),
  storage: () => json<StorageSummary>('GET', '/api/admin/storage'),
  purgePreview: () => json<StoragePurgePreview>('POST', '/api/admin/storage/preview', {}, { timeoutMs: ackTime('major') }),
  purge: (token: string) => json<StoragePurgeResult>('POST', '/api/admin/storage/purge', { token }, { ack: 'major' }),
  reconcile: () => json<StorageReconcileResult>('POST', '/api/admin/storage/reconcile', {}, { ack: 'major' }),
  deletions: () => json<{ entries: StorageDeletionEntry[] }>('GET', '/api/admin/storage/deletions'),
  retryDeletions: () => json<StoragePurgeResult>('POST', '/api/admin/storage/deletions/retry', {}, { ack: 'major' }),
};
