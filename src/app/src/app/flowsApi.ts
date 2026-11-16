import { DOCX_GENERATION, UI_TIMING, type LocaleCode } from '@plan/config';
import type { DraftInfo, DraftResponse, DraftSaveRequest, NoteResponse, NotesResponse, PlanChangeResponse, ShareInfo, SharesResponse, UploadIntent, UploadPreviewResponse } from '@plan/core';
import type { DeletionReport } from '@plan/core/file';
import { fileNameFrom } from '../lib/files.ts';
import { ackTime, ApiError, apiFetch, ensureApi, errorFrom, isApiUnverified, noteContact, offlineError, openApiXhr, unverifiedError, type AckSize } from './http.ts';
import { newOpId, outcomeOf, runOp, type Attempt, type Outcome } from './ops.ts';

/**
 * HTTP client of the flows area (kept apart from api.ts so the areas do not collide): the whole
 * YAML of the plan (download and direct upload, multipart), the drafts of the assistant document,
 * the history of shared links and the archive of notes. Routes: docs//contracts/server-api.md.
 * Same conventions as api.ts: «X-Requested-With», the session cookie, «X-Ack-Timeout» and an
 * «X-Op-Id» for every change (a lost answer is asked about, never applied twice).
 */

/**
 * An element a delivery deletes explicitly (REQ_UPDATE_NO_DELETE): the core's DeletionReport,
 * with its consequences — steps of a deleted line, content moved out of a group, references detached.
 */
export type DeletionInfo = DeletionReport;

/** One element of the canonical manifest of a preview (server: proposals.ts), by uid */
export interface ManifestItem {
  uid: string;
  kind: 'plan' | 'tab' | 'group' | 'line' | 'step';
  /** Readable key (the YAML id) */
  id: string;
  title: string;
  op: 'create' | 'update' | 'move' | 'delete';
  /** Fields that change (sorted) */
  fields: string[];
}

export interface ManifestInfo {
  /** Sent back as `approve` to apply exactly what was shown (required for an assistant's proposal) */
  digest: string;
  total: number;
  /** The first items (the rest: GET /api/plan/upload/changes, paged) */
  items: ManifestItem[];
  source: 'upload' | 'assistant';
}

/**
 * The preview of an upload as answers it: the basic response plus the explicit deletions, the canonical
 * manifest of every change (by uid) and the revision it was made on. All optional, so an older answer
 * still works with the short summary.
 */
export type UploadPreview = UploadPreviewResponse & { deletions?: DeletionInfo[]; manifest?: ManifestInfo; rev?: number; expiresAt?: string };

/** What leaves the app for a preview: the files as they are (their exact bytes) or the pasted text */
export interface UploadPreviewInput {
  route: UploadIntent;
  files?: readonly File[];
  text?: string;
  textName?: string;
  /** «assistant»: the answer of an assistant (REQ_DOCX_VALIDATE_CHANGES: applying it needs the approved manifest) */
  source?: 'upload' | 'assistant';
}

/** What an apply carries: the token, both confirmations of a replacement, every deletion by uid, the approved manifest */
export interface UploadApplyBody {
  route: UploadIntent;
  token: string;
  confirmations: readonly string[];
  deletions?: readonly string[];
  approve?: string;
}

/** Items per page of the whole list of changes (the server allows up to 5,000) */
export const CHANGES_PAGE = 1000;

async function read(method: string, path: string, opts: { timeoutMs?: number } = {}): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? UI_TIMING.requestTimeoutMs);
  let res: Response;
  try {
    res = await apiFetch(path, { method, headers: { 'X-Requested-With': 'plan' }, cache: 'no-store', signal: ctrl.signal });
  } catch {
    throw new ApiError(0, 'unavailable', ctrl.signal.aborted ? 'The server took too long to answer' : 'The server cannot be reached', {}, true);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw await errorFrom(res, path);
  noteContact();
  return res;
}

async function readJson<T>(path: string): Promise<T> {
  const res = await read('GET', path);
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, 'server-error', 'The server answered something unexpected', {}, true);
  }
}

function fetchAttempt(method: string, path: string, headers: Record<string, string>, payload: string | undefined): Attempt {
  const ctrl = new AbortController();
  const outcome = apiFetch(path, { method, headers, body: payload, cache: 'no-store', signal: ctrl.signal }).then(
    (res) => outcomeOf(res, path),
    (e: unknown): Outcome => notSentOr(e, { kind: 'lost', network: true }),
  );
  return { outcome, sent: Promise.resolve(Date.now()), abort: () => ctrl.abort() };
}

/** A request the chain refused never left (it was not made); any other failure is what the caller says */
const notSentOr = (e: unknown, otherwise: Outcome): Outcome => (isApiUnverified(e) ? { kind: 'error', error: unverifiedError() } : otherwise);

/** A change with a JSON body (X-Op-Id, sent again with the same id when the API never got it) */
function change<T>(method: string, path: string, body: unknown, size: AckSize): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.reject(offlineError());
  const id = newOpId();
  const headers: Record<string, string> = { 'X-Requested-With': 'plan', 'X-Ack-Timeout': String(ackTime(size)), 'X-Op-Id': id, 'Content-Type': 'application/json' };
  const payload = JSON.stringify(body ?? {});
  return runOp<T>(id, size, () => fetchAttempt(method, path, headers, payload), true);
}

/**
 * One try of a multipart upload with progress: the confirmation time starts once the body was sent
 * (a slow connection never turns into a false «not confirmed»). The browser writes the boundary.
 */
function formAttempt(path: string, headers: Record<string, string>, form: FormData, onProgress?: (fraction: number) => void): Attempt {
  const xhr = new XMLHttpRequest();
  let aborted = false;
  let markSent: (t: number) => void = () => undefined;
  const sent = new Promise<number>((r) => {
    markSent = r;
  });
  const outcome = ensureApi().then(() => new Promise<Outcome>((resolve) => {
    if (aborted) return resolve({ kind: 'lost' });
    openApiXhr(xhr, 'POST', path);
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
      void outcomeOf(res, path).then(resolve, () => resolve({ kind: 'lost' }));
    };
    xhr.onerror = () => resolve({ kind: 'lost', network: true });
    xhr.onabort = () => resolve({ kind: 'lost' });
    xhr.send(form);
  })).catch((e: unknown): Outcome => notSentOr(e, { kind: 'lost' }));
  return {
    outcome,
    sent,
    abort: () => {
      aborted = true;
      xhr.abort();
    },
  };
}

/** The multipart body of a preview: each file as it is (its bytes), or the pasted text as one file */
export function buildPreviewForm(input: UploadPreviewInput): FormData {
  const form = new FormData();
  // `route` is the name of the contract; `intent` the one of the shared type (both, same value)
  form.append('route', input.route);
  form.append('intent', input.route);
  if (input.source) form.append('source', input.source);
  if (input.text !== undefined) form.append('text', input.text);
  for (const f of input.files ?? []) form.append('file', f, f.name);
  return form;
}

function stampOf(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}.${pad(d.getMinutes())}`;
}

/** The name the download gets when the server did not name it: plan.YYYY-MM-DD_HH.MM.yaml (local time of this device) */
export const yamlFileName = (d = new Date()): string => `plan.${stampOf(d)}.yaml`;

/** A POST answered with a file (the document for an assistant), bounded by the DOCX budget */
async function postForFile(path: string, body: unknown, fallback: string, timeoutMs: number): Promise<{ blob: Blob; fileName: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await apiFetch(path, { method: 'POST', headers: { 'X-Requested-With': 'plan', 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw await errorFrom(res, path);
    noteContact();
    return { blob: await res.blob(), fileName: fileNameFrom(res.headers.get('Content-Disposition'), fallback) };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, 'unavailable', ctrl.signal.aborted ? 'The server took too long to answer' : 'The server cannot be reached', {}, true);
  } finally {
    clearTimeout(timer);
  }
}

export const flowsApi = {
  /**
   * ONE Word document per operation (replace or edit), whatever the size of the plan: the
   * instructions, the literal request and, for an edit, the whole current plan with its uids.
   */
  assistantDocument(body: { mode: 'create' | 'update'; request: string; structure?: string; locale: LocaleCode }): Promise<{ blob: Blob; fileName: string }> {
    return postForFile('/api/docs/assistant', { ...body, stamp: stampOf() }, `assistant-${body.mode}.docx`, DOCX_GENERATION.clientTimeoutMs);
  },

  /**
   * The whole plan in ONE YAML file, whatever its size (never parts); `privateCopy` adds the
   * owner-only sections (shared links, notes active and archived, S3 references).
   */
  async downloadYaml(opts: { privateCopy?: boolean } = {}): Promise<{ blob: Blob; fileName: string }> {
    const q = new URLSearchParams({ stamp: stampOf() });
    if (opts.privateCopy) q.set('private', '1');
    // A whole plan is written like a document: the same budget as the DOCX
    const res = await read('GET', `/api/plan/yaml?${q.toString()}`, { timeoutMs: DOCX_GENERATION.clientTimeoutMs });
    return { blob: await res.blob(), fileName: fileNameFrom(res.headers.get('Content-Disposition'), yamlFileName()) };
  },

  previewUpload(input: UploadPreviewInput, onProgress?: (fraction: number) => void): Promise<UploadPreview> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.reject(offlineError());
    const id = newOpId();
    const headers = { 'X-Requested-With': 'plan', 'X-Ack-Timeout': String(ackTime('major')), 'X-Op-Id': id };
    const form = buildPreviewForm(input);
    // The same body can be sent again (the API never applies one identifier twice; a preview changes nothing)
    return runOp<UploadPreview>(id, 'major', () => formAttempt('/api/plan/upload/preview', headers, form, onProgress), true);
  },

  /** Applies what was previewed: the token binds it to the account, the plan, its revision and the files' digest */
  applyUpload(body: UploadApplyBody): Promise<PlanChangeResponse> {
    return change<PlanChangeResponse>(
      'POST',
      '/api/plan/upload/apply',
      { token: body.token, confirmations: [...body.confirmations], route: body.route, ...(body.deletions?.length ? { deletions: [...body.deletions] } : {}), ...(body.approve ? { approve: body.approve } : {}) },
      'major',
    );
  },

  /** A page of the whole manifest of a staged preview (REQ_CHANGES_EXTEND: every change reachable) */
  uploadChanges: (token: string, offset: number, limit = CHANGES_PAGE) =>
    readJson<{ total: number; offset: number; items: ManifestItem[] }>(`/api/plan/upload/changes?${new URLSearchParams({ token, offset: String(offset), limit: String(limit) }).toString()}`),

  /* Drafts of the assistant document (REQ_DOC_DRAFTS) */
  draft: (flow: DraftInfo['flow']) => readJson<DraftResponse>(`/api/drafts/${flow}`),
  saveDraft: (flow: DraftInfo['flow'], body: DraftSaveRequest) => change<DraftResponse>('PUT', `/api/drafts/${flow}`, body, 'minor'),

  /* Shared links: every one of the account, newest first (active, expired and revoked) */
  shares: () => readJson<SharesResponse>('/api/shares'),
  revokeShare: (id: number) => change<{ share: ShareInfo }>('POST', `/api/shares/${id}/revoke`, {}, 'minor'),

  /* Notes: active or archived; archiving keeps the text and the uid */
  notes: (archived: boolean) => readJson<NotesResponse>(archived ? '/api/notes?archived=1' : '/api/notes'),
  archiveNote: (uid: string) => change<NoteResponse>('POST', `/api/notes/${encodeURIComponent(uid)}/archive`, {}, 'minor'),
  restoreNote: (uid: string) => change<NoteResponse>('POST', `/api/notes/${encodeURIComponent(uid)}/restore`, {}, 'minor'),
};
