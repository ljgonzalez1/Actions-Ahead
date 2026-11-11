import { PDF, type AttachmentKind } from '@plan/config';
import type { AttachmentMeta, StorageFailure } from '@plan/core';
import { marked } from 'marked';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { api } from '../../app/api.ts';
import { downloadFile, removeFile } from '../../app/files.ts';
import { useStore } from '../../app/store.ts';
import { closeDialog, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { kindIcon } from './AttachmentList.tsx';
import { cleanHtml } from '../../lib/markdown.ts';
import { failureOf, fetchStoredFile, probeStoredFile, withRetryParam } from '../../lib/storageRecovery.ts';
import { FileProblem } from './FileProblem.tsx';

/**
 * Viewer of the files of a step or a line: photos, PDF (pdf.js, drawn on a canvas, scripts never
 * run), Markdown (converted and cleaned with DOMPurify: no scripts, styles, forms, frames or remote
 * images) and plain text. Files are only shown, never edited; each one can be downloaded (with its
 * stored name) or deleted from here (after a confirmation in the bar itself).
 *
 * One view per kind (VIEWS): a new kind of document needs its entry in ATTACHMENT_KINDS
 * (shared/config), a processor in the API and a view here.
 */

/** Zoom steps of photos */
const IMAGE_ZOOM = { min: 1, max: 4, step: 0.5 };

/** A stored file (AP2_S3_RECUPERAR: temporary failures are retried a few times; then the reason is shown) */
function fetchFile(uid: string): Promise<Response> {
  return fetchStoredFile(api.attachmentUrl(uid));
}

function TextView({ a }: { a: AttachmentMeta }) {
  const [html, setHtml] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [failure, setFailure] = useState<StorageFailure | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let alive = true;
    fetchFile(a.uid)
      .then((r) => r.text())
      .then((t) => {
        if (!alive) return;
        if (a.kind === 'markdown') setHtml(cleanHtml(marked.parse(t, { async: false, gfm: true, breaks: false })));
        else setText(t);
      })
      .catch((e: unknown) => alive && setFailure(failureOf(e)));
    return () => {
      alive = false;
    };
  }, [a.uid, a.kind, tries]);
  if (failure)
    return (
      <FileProblem
        failure={failure}
        onRetry={() => {
          setFailure(null);
          setTries((n) => n + 1);
        }}
      />
    );
  if (html !== null) return <article className="markdown" lang="" dangerouslySetInnerHTML={{ __html: html }} />;
  if (text !== null) return <pre className="plain-text">{text}</pre>;
  return <Spinner />;
}

function Spinner() {
  const { m } = useI18n();
  return (
    <p className="viewer-loading" role="status">
      <Busy /> {m.attachments.loadingViewer}
    </p>
  );
}

function PdfView({ a }: { a: AttachmentMeta }) {
  const { m } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [scale, setScale] = useState<number>(PDF.defaultScale);
  const [error, setError] = useState(false);
  const [failure, setFailure] = useState<StorageFailure | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let alive = true;
    let task: { destroy: () => Promise<void> } | null = null;
    void (async () => {
      try {
        let res: Response;
        try {
          res = await fetchFile(a.uid);
        } catch (e) {
          if (alive) setFailure(failureOf(e));
          return;
        }
        const [lib, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
        lib.GlobalWorkerOptions.workerSrc = worker.default;
        const data = new Uint8Array(await res.arrayBuffer());
        const loading = lib.getDocument({ data, enableXfa: false, stopAtErrors: false });
        task = loading;
        const doc = await loading.promise;
        if (alive) setPdf(doc);
        else void loading.destroy();
      } catch {
        if (alive) setError(true);
      }
    })();
    return () => {
      alive = false;
      void task?.destroy();
    };
  }, [a.uid, tries]);

  useEffect(() => {
    if (!pdf || !canvas.current) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    void (async () => {
      const p = await pdf.getPage(page);
      if (cancelled || !canvas.current) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const viewport = p.getViewport({ scale: scale * dpr });
      const c = canvas.current;
      c.width = Math.floor(viewport.width);
      c.height = Math.floor(viewport.height);
      c.style.width = `${Math.floor(viewport.width / dpr)}px`;
      task = p.render({ canvas: c, viewport });
      await task.promise.catch(() => undefined);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, page, scale]);

  if (failure)
    return (
      <FileProblem
        failure={failure}
        onRetry={() => {
          setFailure(null);
          setTries((n) => n + 1);
        }}
      />
    );
  if (error) return <p className="callout callout-error">{m.attachments.unreadable}</p>;
  if (!pdf) return <Spinner />;
  return (
    <div className="pdf-view">
      <div className="pdf-bar" role="toolbar" aria-label={a.name}>
        <IconButton icon="chevronLeft" label={m.attachments.prevPage} disabled={page <= 1} onClick={() => setPage((p) => p - 1)} />
        <span className="pdf-page" aria-live="polite">
          {m.attachments.page({ n: page, total: pdf.numPages })}
        </span>
        <IconButton icon="chevronRight" label={m.attachments.nextPage} disabled={page >= pdf.numPages} onClick={() => setPage((p) => p + 1)} />
        <span className="flex-1" />
        <IconButton icon="zoomOut" label={m.attachments.zoomOut} disabled={scale <= PDF.minScale} onClick={() => setScale((s) => Math.max(PDF.minScale, s - PDF.scaleStep))} />
        <IconButton icon="zoomIn" label={m.attachments.zoomIn} disabled={scale >= PDF.maxScale} onClick={() => setScale((s) => Math.min(PDF.maxScale, s + PDF.scaleStep))} />
      </div>
      <div className="pdf-canvas scroll-area">
        <canvas ref={canvas} role="img" aria-label={`${a.name} · ${m.attachments.page({ n: page, total: pdf.numPages })}`} />
      </div>
    </div>
  );
}

function ImageView({ a }: { a: AttachmentMeta }) {
  const { m } = useI18n();
  const [zoom, setZoom] = useState(IMAGE_ZOOM.min);
  const [failure, setFailure] = useState<StorageFailure | null>(null);
  const [tries, setTries] = useState(0);
  const url = api.attachmentUrl(a.uid);
  if (failure)
    return (
      <FileProblem
        failure={failure}
        onRetry={() => {
          setFailure(null);
          setTries((n) => n + 1);
        }}
      />
    );
  return (
    <div className="image-view">
      <div className="pdf-bar" role="toolbar" aria-label={a.name}>
        {a.width && a.height && <span className="muted small">{m.attachments.dimensions({ w: a.width, h: a.height })}</span>}
        <span className="flex-1" />
        <IconButton icon="zoomOut" label={m.attachments.zoomOut} disabled={zoom <= IMAGE_ZOOM.min} onClick={() => setZoom((z) => Math.max(IMAGE_ZOOM.min, z - IMAGE_ZOOM.step))} />
        <IconButton icon="zoomIn" label={m.attachments.zoomIn} disabled={zoom >= IMAGE_ZOOM.max} onClick={() => setZoom((z) => Math.min(IMAGE_ZOOM.max, z + IMAGE_ZOOM.step))} />
      </div>
      <div className="image-stage scroll-area">
        <img key={tries} src={withRetryParam(url, tries)} alt={a.name} style={{ width: `${zoom * 100}%` }} onError={() => void probeStoredFile(url).then(setFailure)} />
      </div>
    </div>
  );
}

/** The view of each kind of file */
const VIEWS: Record<AttachmentKind, ComponentType<{ a: AttachmentMeta }>> = { image: ImageView, pdf: PdfView, markdown: TextView, text: TextView };

export default function Viewer({ uid, list }: { uid: string; list: string[] }) {
  const { m } = useI18n();
  const all = useStore((s) => s.attachments);
  const deleting = useStore((s) => s.busy[uid] === 'edit');
  const [confirming, setConfirming] = useState(false);
  const a = all.find((x) => x.uid === uid);
  const items = list.map((u) => all.find((x) => x.uid === u)).filter((x): x is AttachmentMeta => !!x);
  useEffect(() => setConfirming(false), [uid]);
  if (!a) return null;
  const i = Math.max(0, items.findIndex((x) => x.uid === a.uid));
  const go = (d: number) => {
    const next = items[(i + d + items.length) % items.length];
    if (next) openDialog({ kind: 'viewer', uid: next.uid, list });
  };
  // After deleting, the next file of the list is shown (or the viewer closes)
  const remove = async () => {
    const rest = items.filter((x) => x.uid !== a.uid);
    if (!(await removeFile(a.uid))) return;
    const next = rest[Math.min(i, rest.length - 1)];
    if (next) openDialog({ kind: 'viewer', uid: next.uid, list: list.filter((u) => u !== a.uid) });
    else closeDialog();
  };
  const View = VIEWS[a.kind];
  return (
    <Modal
      title={a.name}
      icon={kindIcon(a.kind)}
      size="xl"
      fullOnPhone
      onClose={closeDialog}
      className="viewer"
      actions={
        <div className="viewer-actions">
          {items.length > 1 && (
            <>
              <IconButton icon="chevronLeft" label={m.common.previous} onClick={() => go(-1)} />
              <span className="muted small">
                {i + 1} / {items.length}
              </span>
              <IconButton icon="chevronRight" label={m.common.next} onClick={() => go(1)} />
            </>
          )}
          <span className="flex-1" />
          {confirming ? (
            <span className="viewer-confirm" role="group" aria-label={m.attachments.confirmDelete({ name: a.name })}>
              <span className="small text-strong">{m.attachments.confirmDelete({ name: a.name })}</span>
              <button type="button" className="btn btn-text btn-sm" onClick={() => setConfirming(false)} disabled={deleting} data-autofocus>
                {m.common.cancel}
              </button>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void remove()} disabled={deleting}>
                {deleting ? <Busy /> : <Icon name="del" />}
                {m.common.delete}
              </button>
            </span>
          ) : (
            <>
              <span className="muted small viewer-size">{m.attachments.size({ bytes: a.size })}</span>
              <IconButton icon="del" label={`${m.attachments.delete}: ${a.name}`} onClick={() => setConfirming(true)} className="text-error" />
              <button type="button" className="btn btn-tonal" onClick={() => void downloadFile(a.uid)} title={a.storedName}>
                <Icon name="download" />
                <span className="hide-phone">{m.attachments.download}</span>
              </button>
            </>
          )}
        </div>
      }
    >
      <div key={a.uid} className="viewer-body">
        <View a={a} />
      </div>
    </Modal>
  );
}
