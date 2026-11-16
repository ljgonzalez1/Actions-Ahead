import { ATTACHMENT_KIND_ORDER, ATTACHMENT_KINDS, ATTACHMENT_NAMES, DOCUMENT_ACCEPT, type AttachmentKind, type AttachmentOwnerKind } from '@plan/config';
import type { AttachmentMeta } from '@plan/core';
import { shortName, splitName } from '@plan/core/sanitize/text';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { api } from '../../app/api.ts';
import { addFiles, downloadFile, onUploadProgress, removeFile, storageFull, uploadProgress } from '../../app/files.ts';
import { onQueueChange, pendingUploads } from '../../app/offline/queue.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { pickFiles } from '../../lib/files.ts';
import type { IconName } from '../../lib/icons.ts';
import { detectPlatform } from '../../lib/platform.ts';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { ThumbImg } from './ThumbImg.tsx';
import { FileAvailability } from '../offline/FileAvailability.tsx';

export function kindIcon(kind: AttachmentKind): IconName {
  return { image: 'image', pdf: 'pdf', markdown: 'article', text: 'description' }[kind] as IconName;
}

/** A file name cut in the middle so it fits («name….pdf»): the extension always shows */
function FileName({ name }: { name: string }) {
  const short = shortName(name, ATTACHMENT_NAMES.listMax);
  const { base, ext } = splitName(short);
  return (
    <span className="file-name" title={name}>
      <span className="file-name-base">{ext ? short.slice(0, short.length - ext.length - 1) || base : short}</span>
      {ext && <span className="file-name-ext">.{ext}</span>}
    </span>
  );
}

function useProgress(owner: string): number | null {
  return useSyncExternalStore(onUploadProgress, () => uploadProgress(owner));
}

/** The files waiting on this device to be uploaded to a step or a line (REQ_OFFLINE_QUEUE) */
function usePendingUploads(owner: string): ReturnType<typeof pendingUploads> {
  const [list, setList] = useState(() => pendingUploads(owner));
  useEffect(() => {
    setList(pendingUploads(owner));
    return onQueueChange(() => setList(pendingUploads(owner)));
  }, [owner]);
  return list;
}

/** A file kept on this device until the connection is back: its name, its kind and that it waits */
function PendingUploads({ owner }: { owner: string }) {
  const { m } = useI18n();
  const waiting = usePendingUploads(owner);
  if (!waiting.length) return null;
  const status = m.areas.offline.panel.status;
  return (
    <ul className="files-docs files-pending" aria-label={m.areas.offline.panel.title}>
      {waiting.map((u) => (
        <li key={u.opId} className={`file-row kind-${u.fileKind} is-pending`}>
          <span className="file-row-main">
            <span className="file-row-thumb" aria-hidden="true">
              <Icon name={kindIcon(u.fileKind)} />
            </span>
            <span className="file-row-text">
              <FileName name={u.name} />
              <span className="muted small">
                {m.attachments.kinds[u.fileKind]} · {m.attachments.size({ bytes: u.size })}
              </span>
              <span className="file-availability is-missing">{u.status === 'pending' || u.status === 'sending' ? m.attachments.waiting : status[u.status]}</span>
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The files of a step or a line, by kind: photos as a grid of square thumbnails, then PDFs,
 * Markdown and text documents as rows (thumbnail + name). Tapping opens the viewer (read-only);
 * every file can be downloaded and deleted. Files are added from the camera (phones), the photo
 * library or as documents, or dropped on the list.
 */
export function AttachmentList({ owner, ownerKind, title }: { owner: string; ownerKind: AttachmentOwnerKind; title: string }) {
  const { m } = useI18n();
  const all = useStore((s) => s.attachments);
  const busy = useStore((s) => s.busy[owner] === 'upload');
  const storage = useStore((s) => s.storage);
  const progress = useProgress(owner);
  const [drag, setDrag] = useState(false);
  const files = useMemo(
    () => all.filter((a) => a.owner === owner).sort((a, b) => ATTACHMENT_KIND_ORDER.indexOf(a.kind) - ATTACHMENT_KIND_ORDER.indexOf(b.kind) || a.position - b.position),
    [all, owner],
  );
  const images = files.filter((a) => a.kind === 'image');
  const docs = files.filter((a) => a.kind !== 'image');
  const order = files.map((a) => a.uid);
  const p = detectPlatform();
  const full = storageFull();
  const countOf = (kind: AttachmentKind) => files.filter((a) => a.kind === kind).length;
  const canAdd = (kind: AttachmentKind) => countOf(kind) < ATTACHMENT_KINDS[kind].maxPerOwner;
  const docsFull = countOf('pdf') >= ATTACHMENT_KINDS.pdf.maxPerOwner && countOf('markdown') >= ATTACHMENT_KINDS.markdown.maxPerOwner && countOf('text') >= ATTACHMENT_KINDS.text.maxPerOwner;

  useEffect(() => setDrag(false), [files.length]);

  const add = async (accept: string, opts: { multiple?: boolean; capture?: 'environment' } = {}) => {
    if (full) {
      openDialog({ kind: 'storage' });
      return;
    }
    const picked = await pickFiles(accept, opts);
    if (picked.length) await addFiles(owner, ownerKind, picked);
  };

  const askDelete = (a: AttachmentMeta) =>
    confirmAction({ title: m.attachments.confirmDelete({ name: a.name }), message: title, confirm: m.common.delete, danger: true, onConfirm: async () => void (await removeFile(a.uid)) });

  return (
    <div
      className={`files ${drag ? 'files-drag' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        const list = [...e.dataTransfer.files];
        if (list.length) void addFiles(owner, ownerKind, list);
      }}
    >
      {images.length > 0 && (
        <ul className="files-grid" aria-label={m.attachments.kinds.image}>
          {images.map((a) => (
            <li key={a.uid} className="file-tile">
              <button type="button" className="file-thumb-btn" onClick={() => openDialog({ kind: 'viewer', uid: a.uid, list: order })} aria-label={`${m.attachments.view}: ${a.name}`}>
                {a.thumb ? <ThumbImg src={api.thumbUrl(a.uid)} width={a.thumb.w} height={a.thumb.h} icon="image" iconSize="2rem" /> : <Icon name="image" size="2rem" />}
              </button>
              <FileAvailability uid={a.uid} />
              <div className="file-tile-actions">
                <IconButton icon="download" label={`${m.attachments.download}: ${a.storedName}`} onClick={() => void downloadFile(a.uid)} />
                <IconButton icon="del" label={`${m.common.delete}: ${a.name}`} onClick={() => askDelete(a)} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {docs.length > 0 && (
        <ul className="files-docs">
          {docs.map((a) => (
            <li key={a.uid} className={`file-row kind-${a.kind}`}>
              <button type="button" className="file-row-main" onClick={() => openDialog({ kind: 'viewer', uid: a.uid, list: order })}>
                <span className="file-row-thumb" aria-hidden="true">
                  {a.thumb ? <ThumbImg src={api.thumbUrl(a.uid)} icon={kindIcon(a.kind)} /> : <Icon name={kindIcon(a.kind)} />}
                </span>
                <span className="file-row-text">
                  <FileName name={a.name} />
                  <span className="muted small">
                    {m.attachments.kinds[a.kind]} · {m.attachments.size({ bytes: a.size })}
                    {a.pages ? ` · ${m.attachments.pages({ n: a.pages })}` : ''}
                  </span>
                  <FileAvailability uid={a.uid} />
                </span>
              </button>
              <IconButton icon="download" label={`${m.attachments.download}: ${a.storedName}`} onClick={() => void downloadFile(a.uid)} />
              <IconButton icon="del" label={`${m.common.delete}: ${a.name}`} onClick={() => askDelete(a)} />
            </li>
          ))}
        </ul>
      )}
      <PendingUploads owner={owner} />
      {!files.length && !busy && !pendingUploads(owner).length && <p className="muted small files-empty">{m.attachments.empty}</p>}
      {busy && (
        <div className="upload-progress" role="status">
          <Busy />
          <span>{progress !== null && progress < 1 ? m.attachments.sending : m.attachments.processing}</span>
          {progress !== null && (
            <span className="progress-bar" aria-hidden="true">
              <span style={{ transform: `scaleX(${progress})` }} />
            </span>
          )}
        </div>
      )}
      <div className="chip-row files-add">
        {(p.touch || p.ios || p.android) && (
          <button type="button" className="btn btn-tonal btn-sm" disabled={busy || !canAdd('image')} onClick={() => void add('image/*', { capture: 'environment' })}>
            <Icon name="photoCamera" />
            {m.attachments.camera}
          </button>
        )}
        <button type="button" className="btn btn-tonal btn-sm" disabled={busy || !canAdd('image')} onClick={() => void add('image/*', { multiple: true })}>
          <Icon name="image" />
          {m.attachments.library}
        </button>
        <button type="button" className="btn btn-outlined btn-sm" disabled={busy || docsFull} onClick={() => void add(DOCUMENT_ACCEPT, { multiple: true })} title={m.attachments.documentHint}>
          <Icon name="attachFile" />
          {m.attachments.document}
        </button>
      </div>
      {storage && storage.used >= storage.warn && (
        <p className={`small ${full ? 'text-error' : 'text-warn'}`}>
          <Icon name="warning" /> {full ? m.storage.full : m.storage.near({ used: storage.used, quota: storage.quota })}
        </p>
      )}
    </div>
  );
}
