import { ATTACHMENT_KINDS, IMAGE, type AttachmentKind, type AttachmentOwnerKind } from '@plan/config';
import type { AttachmentMeta } from '@plan/core';
import { kindOfFile } from '@plan/core/sanitize/text';
import { t } from '../i18n/index.ts';
import { saveBlob } from '../lib/files.ts';
import { ImageError, toWebp } from '../lib/image.ts';
import { api, ApiError } from './api.ts';
import { currentDevice } from './device.ts';
import { flowsApi } from './flowsApi.ts';
import { knownOffline } from './offline/commands.ts';
import { activeScope, enqueue, pendingUploads, QueueError } from './offline/queue.ts';
import { getState, update } from './store.ts';
import { advanceHead, reloadSnapshot } from './sync.ts';
import { changeFailed, openDialog, setBusy, showError, showSnack, working } from './ui.ts';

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

/** Files of a kind a step or a line can still take (the ones waiting on this device to be uploaded count too) */
export function roomFor(owner: string, kind: AttachmentKind): number {
  return ATTACHMENT_KINDS[kind].maxPerOwner - filesOf(owner).filter((a) => a.kind === kind).length - pendingUploads(owner).filter((u) => u.fileKind === kind).length;
}

/**
 * Offline (REQ_OFFLINE_QUEUE): the file is kept on this device and uploaded in order with the other
 * changes when the connection is back (the server checks it then as any upload). False when there is
 * no copy of the plan to queue it on: it needs the connection.
 */
async function queueUpload(owner: string, ownerKind: AttachmentOwnerKind, fileKind: AttachmentKind, file: Blob, name: string): Promise<boolean> {
  if (!activeScope() || !getState().data) return false;
  try {
    await enqueue({ kind: 'upload', ownerKind, owner, name, fileKind, size: file.size, file }, { epoch: currentDevice()?.epoch ?? null });
  } catch (e) {
    if (!(e instanceof QueueError)) throw e;
    const o = t().areas.offline;
    showSnack(e.reason === 'quota' || e.reason === 'full' || e.reason === 'storage' ? o.queueFull : o.needsConnection, undefined, 'error');
    return true;
  }
  showSnack(t().attachments.queued({ name }));
  return true;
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
    if (knownOffline()) {
      setProgress(owner, null);
      if (await queueUpload(owner, ownerKind, kind, blob, name)) continue;
      showSnack(t().areas.offline.needsConnection, undefined, 'warn');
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

/**
 * Options: the whole plan in ONE YAML file, whatever its size (also beyond the threshold of the
 * deliveries in parts). `privateCopy` adds the owner-only sections (shared links, notes, S3 references).
 * Returns whether the file was saved (the caller keeps its own message on failure).
 */
export async function downloadYaml(opts: { privateCopy?: boolean } = {}): Promise<boolean> {
  const m = t().areas.flows.options;
  try {
    const r = await working(m.downloading, () => flowsApi.downloadYaml(opts));
    saveBlob(r.blob, r.fileName);
    showSnack(m.downloaded({ name: r.fileName }));
    return true;
  } catch (e) {
    showError(e, opts.privateCopy ? m.downloadPrivate : m.downloadYaml);
    return false;
  }
}

/**
 * The two routes of a whole plan (REQ_ROUTES_REPLACE_MODIFY): «replace» loads a new plan in
 * place of the current one; «modify» updates the current plan. both live in the AI flow (robot
 * button) and in the direct YAML upload of Options (dialogs/AiFlowDialog.tsx, YamlImportDialog.tsx).
 */
export type { PlanRoute } from './types.ts';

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

