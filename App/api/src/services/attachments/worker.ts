import { THUMBNAIL } from '@plan/config';
import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';
import { existsSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

/**
 * Worker thread that reads documents and draws their thumbnails, away from the thread that answers
 * requests (and with its own memory limit and a time limit set by the API).
 *  · PDF: checked with pdf.js (pages, encryption) and its first page drawn.
 *  · Markdown and text: the first lines drawn as a small page (headings in bold).
 * Thumbnails are squares of THUMBNAIL.sizePx: the top of the first page (or of the text), enlarged
 * to cover the square and cropped, encoded as WebP.
 */

export type WorkerJob = { id: number; type: 'pdf' | 'markdown' | 'text'; data: Uint8Array; maxPages: number };
export type WorkerReply =
  | { id: number; ok: true; pages: number | null; thumb: Uint8Array | null; w: number; h: number }
  | { id: number; ok: false; reason: 'encrypted' | 'invalid' | 'too-many-pages' };

const FAMILY = 'ThumbSans';
for (const f of (workerData as { fonts?: string[] } | null)?.fonts ?? []) if (existsSync(f)) GlobalFonts.registerFromPath(f, FAMILY);

type PdfModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjs: PdfModule | null = null;
const loadPdf = async (): Promise<PdfModule> => (pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs'));
const standardFonts = (workerData as { standardFonts?: string } | null)?.standardFonts;

async function pdfThumb(job: WorkerJob): Promise<WorkerReply> {
  const lib = await loadPdf();
  const task = lib.getDocument({ data: job.data, disableFontFace: true, useSystemFonts: false, verbosity: 0, ...(standardFonts ? { standardFontDataUrl: standardFonts } : {}) });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    return { id: job.id, ok: false, reason: name === 'PasswordException' ? 'encrypted' : 'invalid' };
  }
  try {
    const pages = doc.numPages;
    if (pages > job.maxPages) return { id: job.id, ok: false, reason: 'too-many-pages' };
    const page = await doc.getPage(1);
    const side = THUMBNAIL.sizePx;
    const base = page.getViewport({ scale: 1 });
    // The narrow side of the page covers the square: the top of the page, centred left to right
    const vp = page.getViewport({ scale: side / Math.max(1, Math.min(base.width, base.height)) });
    const canvas = createCanvas(side, side);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, side, side);
    await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport: vp, transform: [1, 0, 0, 1, -Math.max(0, (vp.width - side) / 2), 0] }).promise;
    // A copy in its own memory: the encoder's buffer cannot be transferred to the main thread
    const thumb = new Uint8Array(await canvas.encode('webp', THUMBNAIL.quality));
    return { id: job.id, ok: true, pages, thumb, w: canvas.width, h: canvas.height };
  } finally {
    await task.destroy();
  }
}

/** Markdown reduced to drawable lines: headings (bold), bullets and plain text */
function mdLines(text: string): Array<{ text: string; strong: boolean }> {
  const out: Array<{ text: string; strong: boolean }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    const clean = (s: string) =>
      s
        .replace(/!\[[^\]]*]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)]\([^)]*\)/g, '$1')
        .replace(/[*_`~]+/g, '')
        .replace(/<[^>]+>/g, '')
        .trim();
    if (h) out.push({ text: clean(h[1] ?? ''), strong: true });
    else if (bullet) out.push({ text: `• ${clean(bullet[2] ?? '')}`, strong: false });
    else if (!/^(```|---|\*\*\*|>)/.test(line)) out.push({ text: clean(line), strong: false });
  }
  return out;
}

function wrap(ctx: SKRSContext2D, text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const cand = line ? `${line} ${w}` : w;
    if (!line || ctx.measureText(cand).width <= width) line = cand;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

async function textThumb(job: WorkerJob): Promise<WorkerReply> {
  const text = new TextDecoder('utf-8').decode(job.data).slice(0, THUMBNAIL.textMaxChars);
  // A square: the top of the page with large letters (enlarged and cropped, like the photos)
  const w = THUMBNAIL.sizePx;
  const h = w;
  const u = w / 160;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fbfaf7';
  ctx.fillRect(0, 0, w, h);
  const pad = Math.round(12 * u);
  let y = pad + Math.round(13 * u);
  const items = job.type === 'markdown' ? mdLines(text) : text.split(/\r?\n/).map((t) => ({ text: t.trim(), strong: false }));
  let drawn = 0;
  for (const item of items) {
    ctx.font = item.strong ? `700 ${Math.round(16 * u)}px ${FAMILY}` : `400 ${Math.round(13 * u)}px ${FAMILY}`;
    ctx.fillStyle = item.strong ? '#26231f' : '#4a463f';
    for (const line of item.text ? wrap(ctx, item.text, w - 2 * pad) : ['']) {
      if (y > h - pad / 2 || drawn >= THUMBNAIL.textMaxLines) break;
      ctx.fillText(line, pad, y);
      y += (item.strong ? 20 : 16.5) * u;
      drawn++;
    }
    if (y > h - pad / 2 || drawn >= THUMBNAIL.textMaxLines) break;
  }
  // A copy in its own memory: the encoder's buffer cannot be transferred to the main thread
  const thumb = new Uint8Array(await canvas.encode('webp', THUMBNAIL.quality));
  return { id: job.id, ok: true, pages: null, thumb, w, h };
}

parentPort?.on('message', (job: WorkerJob) => {
  const run = job.type === 'pdf' ? pdfThumb(job) : textThumb(job);
  run
    .then((reply) => parentPort?.postMessage(reply, reply.ok && reply.thumb ? [reply.thumb.buffer as ArrayBuffer] : []))
    .catch(() => parentPort?.postMessage({ id: job.id, ok: false, reason: 'invalid' } satisfies WorkerReply));
});
