import { ATTACHMENT_KINDS, CLIENT_FILES, IMAGE, type AttachmentKind, type AttachmentOwnerKind, type UploadConfirmation } from '@plan/config';
import type { AttachmentMeta, UploadFileBody } from '@plan/core';
import { orderParts } from '@plan/core/file';
import { kindOfFile } from '@plan/core/sanitize/text';
import { t } from '../i18n/index.ts';
import { fileToBase64, pickFiles, saveBlob } from '../lib/files.ts';
import { ImageError, toWebp } from '../lib/image.ts';
import { api, ApiError } from './api.ts';
import { getState, update } from './store.ts';
import type { PlanRoute } from './types.ts';
import { advanceHead, reloadSnapshot } from './sync.ts';
import { changeFailed, closeDialog, errorInfo, errorText, openDialog, setBusy, showError, showSnack, working } from './ui.ts';

/**
 * Files: the files of steps and lines, the plan as YAML, the document for assistants and the backup.
 *
 * A file belongs to a step or to a line (its «owner», by uid): both take the same kinds, with the
 * same limits. Photos are made smaller here before they are sent (they keep their proportions;
 * the server encodes them again as WebP), which saves the person's data on phones. Every other
 * file is sent as it is: the server checks it, stores it compressed and draws its thumbnail.
 */

export const filesOf = (owner: string): AttachmentMeta[] =>
  getState()
    .attachments.filter((a) => a.owner === owner)
    .sort((a, b) => a.position - b.position);

/** Files of a kind a step or a line can still take */
export function roomFor(owner: string, kind: AttachmentKind): number {
  return ATTACHMENT_KINDS[kind].maxPerOwner - filesOf(owner).filter((a) => a.kind === kind).length;
}

export function storageFull(): boolean {
  const st = getState().storage;
  return !!st && st.used >= st.quota;
}

/** Progress of the uploads in course (owner uid → 0…1), for the sheet and the editors */
const progress = new Map<string, number>();
const progressListeners = new Set<() => void>();
export const uploadProgress = (owner: string): number | null => progress.get(owner) ?? null;
export function onUploadProgress(l: () => void): () => void {
  progressListeners.add(l);
  return () => progressListeners.delete(l);
}
function setProgress(owner: string, v: number | null): void {
  if (v === null) progress.delete(owner);
  else progress.set(owner, v);
  for (const l of progressListeners) l();
}

/** Uploads files to a step or a line, one after another */
export async function addFiles(owner: string, ownerKind: AttachmentOwnerKind, files: File[]): Promise<void> {
  const m = t().attachments;
  if (storageFull()) {
    openDialog({ kind: 'storage' });
    return;
  }
  for (const file of files) {
    const kind = kindOfFile(file.name, file.type);
    if (!kind) {
      showSnack(m.unsupported, undefined, 'error');
      continue;
    }
    if (roomFor(owner, kind) <= 0) {
      showSnack(t().errors['attachment-limit']({ max: ATTACHMENT_KINDS[kind].maxPerOwner }), undefined, 'error');
      continue;
    }
    let blob: Blob = file;
    let name = file.name;
    if (kind === 'image') {
      try {
        setProgress(owner, 0);
        const r = await toWebp(file);
        blob = r.blob;
        name = `${file.name.replace(/\.[^.]+$/, '')}.${ATTACHMENT_KINDS.image.ext}`;
      } catch (e) {
        setProgress(owner, null);
        showSnack(e instanceof ImageError && e.reason === 'too-large' ? m.tooLarge({ max: IMAGE.maxInputBytes }) : m.unreadable, undefined, 'error');
        continue;
      }
    } else if (file.size > ATTACHMENT_KINDS[kind].maxBytes) {
      showSnack(t().errors['attachment-too-large']({ max: ATTACHMENT_KINDS[kind].maxBytes }), undefined, 'error');
      continue;
    }
    setBusy(owner, 'upload');
    setProgress(owner, 0);
    try {
      const r = await api.upload(ownerKind, owner, blob, name, (f) => setProgress(owner, f));
      update((s) => ({ attachments: [...s.attachments.filter((a) => a.uid !== r.attachment.uid), r.attachment], storage: r.storage }));
      advanceHead(r);
      showSnack(m.uploaded({ name: r.attachment.name }));
      warnStorage();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'attachment-quota') openDialog({ kind: 'storage' });
      else changeFailed(e, m.title);
    } finally {
      setBusy(owner, null);
      setProgress(owner, null);
    }
  }
}

/** Deletes a file (true when it is gone) */
export async function removeFile(uid: string): Promise<boolean> {
  const a = getState().attachments.find((x) => x.uid === uid);
  if (!a) return true;
  setBusy(uid, 'edit');
  try {
    const r = await api.removeAttachment(uid);
    update((s) => ({ attachments: s.attachments.filter((x) => x.uid !== uid), storage: r.storage }));
    advanceHead(r);
    showSnack(t().attachments.deleted);
    return true;
  } catch (e) {
    // Already gone (deleted on another device): the list simply forgets it
    if (e instanceof ApiError && e.status === 404) {
      update((s) => ({ attachments: s.attachments.filter((x) => x.uid !== uid) }));
      return true;
    }
    changeFailed(e, t().attachments.title);
    return false;
  } finally {
    setBusy(uid, null);
  }
}

/** Downloads a file with its stored name (photos as the WebP kept by the server) */
export async function downloadFile(uid: string): Promise<void> {
  const a = getState().attachments.find((x) => x.uid === uid);
  if (!a) return;
  try {
    const r = await api.downloadAttachment(uid, a.storedName);
    saveBlob(r.blob, r.fileName);
  } catch (e) {
    showError(e, t().attachments.download);
  }
}

/** Warns on every load and every refresh once the files use most of the space */
export function warnStorage(): void {
  const st = getState().storage;
  if (!st) return;
  if (st.used >= st.quota) showSnack(t().storage.full, { label: t().storage.manage, run: () => openDialog({ kind: 'storage' }) }, 'error');
  else if (st.used >= st.warn) showSnack(t().storage.near({ used: st.used, quota: st.quota }), { label: t().storage.manage, run: () => openDialog({ kind: 'storage' }) }, 'warn');
}

/* ───────────── The plan as a file ───────────── */

export async function downloadYaml(): Promise<void> {
  try {
    const r = await api.downloadYaml();
    saveBlob(r.blob, r.fileName);
  } catch (e) {
    showError(e, t().settings.downloadYaml);
  }
}

/**
 * The two routes of a whole plan (APP_RUTAS_REEMPLAZAR_MODIFICAR): «replace» loads a new plan in
 * place of the current one (an empty plan or a new account needs no confirmation; one with content
 * needs two); «modify» updates the current plan. Both take an assistant's document or YAML files.
 */
export type { PlanRoute } from './types.ts';

/** The current plan has something to lose (a replacement asks for both confirmations) */
export function planHasContent(): boolean {
  const s = getState();
  return (s.data?.document.lines.length ?? 0) > 0 || s.attachments.length > 0;
}

/**
 * Picks one YAML file or the parts of one plan (APP_YAML_MULTIPLES): only .yaml and .yml, the
 * names of a split plan checked here as the API checks them, and the files shown before they are sent.
 */
export async function chooseYaml(route: PlanRoute): Promise<void> {
  const picked = await pickFiles('.yaml,.yml,.yaml.txt,.yml.txt,.txt', { multiple: true });
  if (!picked.length) return;
  const m = t().upload;
  const order = orderParts(picked);
  if (!order.ok) {
    showError(new ApiError(400, order.problem.code, 'The files were not accepted', { params: order.problem.params }), m.rejected);
    return;
  }
  const max = getState().config?.yamlMaxBytes ?? CLIENT_FILES.yamlMaxBytes;
  const bytes = order.files.reduce((n, f) => n + f.size, 0);
  if (bytes > max) {
    showSnack(m.tooLarge({ max }), undefined, 'error');
    return;
  }
  openDialog({ kind: 'yamlFiles', route, files: order.files });
}

/** Sends the files (their exact bytes): the API reads them as one plan and tells what would change */
export async function previewYaml(route: PlanRoute, files: readonly File[], showFileProblem = true): Promise<void> {
  try {
    const parts: UploadFileBody[] = await Promise.all(files.map(async (file) => ({ name: file.name, base64: await fileToBase64(file) })));
    await previewYamlParts(route, parts);
  } catch (error) {
    if (!showFileProblem) throw error;
    openDialog({ kind: 'yamlFiles', route, files: [...files], problem: errorInfo(error) });
  }
}

export async function previewYamlParts(route: PlanRoute, files: UploadFileBody[]): Promise<void> {
  const preview = await working(t().upload.checking, () => api.uploadPreview({ files, intent: route }));
  openDialog({ kind: 'upload', route, files, preview });
}

/** Applies a previewed upload (with both confirmations when it replaces a plan with content) */
export async function applyYaml(route: PlanRoute, files: UploadFileBody[], token: string, confirmations: UploadConfirmation[], opId: string): Promise<'done' | 'failed' | 'unknown'> {
  const m = t().upload;
  try {
    await working(m.applying, async () => {
      await api.uploadApply({ files, intent: route, token, confirmations }, undefined, opId);
    });
    closeDialog();
    showSnack(route === 'replace' ? m.replaced : m.applied);
    await reloadSnapshot().catch(() => undefined);
    update((s) => ({ fitSeq: s.fitSeq + 1 }));
    return 'done';
  } catch (e) {
    if (e instanceof ApiError && e.code === 'op-applied') {
      await reloadSnapshot().catch(() => undefined);
      closeDialog();
      return 'done';
    }
    const dialog = getState().dialog;
    if (dialog?.kind === 'upload' && dialog.preview.token === token) update({ dialog: { ...dialog, problem: errorInfo(e) } });
    const receipt = await api.operation(opId).catch(() => undefined);
    if (receipt?.status === 'done' || receipt?.status === 'applied') {
      await reloadSnapshot().catch(() => undefined);
      closeDialog();
      return 'done';
    }
    return receipt?.status === 'failed' || receipt?.status === 'abandoned' || (e instanceof ApiError && !e.network) ? 'failed' : 'unknown';
  }
}

export async function restoreBackup(): Promise<void> {
  try {
    await working(t().settings.rollback, async () => {
      await api.restore();
      await reloadSnapshot();
    });
    showSnack(t().settings.rolledBack);
  } catch (e) {
    changeFailed(e, t().settings.rollback);
  }
}

/** The document for an assistant, in the language the person works in */
export async function assistantDoc(mode: 'create' | 'update', request: string, structure = ''): Promise<boolean> {
  try {
    const r = await working(t().docs.preparing, () => api.assistantDoc(mode, request, structure));
    saveBlob(r.blob, r.fileName);
    return true;
  } catch (e) {
    showSnack(errorText(e), undefined, 'error');
    return false;
  }
}

/** The biggest picture accepted before it is made smaller (to warn early) */
export const MAX_PICTURE_BYTES = IMAGE.maxInputBytes;
