import { GIB, MIB } from './units.ts';

/**
 * Files attached to steps.
 *
 * Every kind of file is described once here (limits, accepted types, thumbnail priority). The
 * browser, the API and future native apps read the same table, so adding a kind of document is
 * a matter of adding an entry here and its processor/viewer modules (see api/src/attachments/ and
 * web/src/attachments/).
 */

export type AttachmentKind = 'image' | 'pdf' | 'markdown' | 'text';

/** What a file can be attached to: a step or a whole line (same limits for both) */
export type AttachmentOwnerKind = 'step' | 'line';
export const ATTACHMENT_OWNER_KINDS: readonly AttachmentOwnerKind[] = ['step', 'line'];

export interface AttachmentKindSpec {
  kind: AttachmentKind;
  /** The thumbnail of a step comes from its first file of the lowest priority present */
  thumbPriority: number;
  /** Files of this kind on one step or one line */
  maxPerOwner: number;
  /** Largest stored file (after processing) */
  maxBytes: number;
  /** MIME type and extension the file is stored and downloaded with */
  mime: string;
  ext: string;
  /** Extensions accepted when uploading (lowercase, without the dot) */
  extensions: readonly string[];
  /** MIME types a browser may report for such a file ('' is common for .md files) */
  mimes: readonly string[];
  /** Value of the «accept» attribute of the file pickers */
  accept: string;
}

export const ATTACHMENT_KINDS: Readonly<Record<AttachmentKind, AttachmentKindSpec>> = {
  image: {
    kind: 'image',
    thumbPriority: 0,
    /** v7: 16 → 32 (v5: 5) */
    maxPerOwner: 32,
    /** A WebP of quality 95 at 2048 × 2048 px reaches 6–10 MiB with detailed photos (v7: 5 → 16 MiB) */
    maxBytes: 16 * MIB,
    mime: 'image/webp',
    ext: 'webp',
    extensions: ['webp', 'jpg', 'jpeg', 'png', 'gif', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff'],
    mimes: ['image/webp', 'image/jpeg', 'image/png', 'image/gif', 'image/avif', 'image/heic', 'image/heif', 'image/bmp', 'image/tiff', ''],
    accept: 'image/*',
  },
  pdf: {
    kind: 'pdf',
    thumbPriority: 1,
    maxPerOwner: 32,
    /** Scanned documents (v7: 5 → 32 MiB; the worker that checks them has more memory too) */
    maxBytes: 32 * MIB,
    mime: 'application/pdf',
    ext: 'pdf',
    extensions: ['pdf'],
    mimes: ['application/pdf', 'application/x-pdf', 'application/octet-stream', ''],
    accept: '.pdf,application/pdf',
  },
  markdown: {
    kind: 'markdown',
    thumbPriority: 2,
    maxPerOwner: 32,
    /** v7: 700 KiB → 4 MiB */
    maxBytes: 4 * MIB,
    mime: 'text/markdown',
    ext: 'md',
    extensions: ['md', 'markdown'],
    mimes: ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream', ''],
    accept: '.md,.markdown,text/markdown',
  },
  text: {
    kind: 'text',
    thumbPriority: 3,
    maxPerOwner: 32,
    /** v7: 700 KiB → 4 MiB */
    maxBytes: 4 * MIB,
    mime: 'text/plain',
    ext: 'txt',
    extensions: ['txt', 'text'],
    mimes: ['text/plain', 'application/octet-stream', ''],
    accept: '.txt,text/plain',
  },
};

/** Kinds in thumbnail priority order (images first, then PDF, Markdown and text) */
export const ATTACHMENT_KIND_ORDER: readonly AttachmentKind[] = (Object.values(ATTACHMENT_KINDS) as AttachmentKindSpec[])
  .sort((a, b) => a.thumbPriority - b.thumbPriority)
  .map((k) => k.kind);

/** Documents (everything that is not a photo) picked from the document button */
export const DOCUMENT_ACCEPT = (['pdf', 'markdown', 'text'] as const).map((k) => ATTACHMENT_KINDS[k].accept).join(',');

/**
 * Storage per account (every file of every step and line, as stored after processing). Defaults of
 * STORAGE_QUOTA_MB and STORAGE_WARN_MB (v7: 5 → 10 GiB, warning 4.5 → 9 GiB)
 */
export const USER_QUOTA_BYTES = 10 * GIB;
/** From this usage on, the app warns on every load and every refresh */
export const USER_QUOTA_WARN_BYTES = 9 * GIB;

/** Names of the files */
export const ATTACHMENT_NAMES = {
  /** Longest name kept for display (the extension is always preserved) (v7: 120 → 200) */
  displayMax: 200,
  /** Stored names (used for downloads) only contain these characters */
  storedPattern: /^[A-Za-z0-9., _-]+$/,
  /** Replacement for characters that cannot be transliterated */
  storedReplacement: '_',
  /** Lists shorten longer names in the middle («nombr….pdf») */
  listMax: 48,
} as const;

export const IMAGE = {
  /**
   * Photos are scaled down (never up) to fit in this box, keeping their proportions: never stretched,
   * deformed or cropped (sharp: fit «inside», withoutEnlargement; the browser does the same)
   */
  maxWidth: 2048,
  maxHeight: 2048,
  /**
   * WebP quality used by the browser (0–1). Still lossy (WebP 95 is not the original), but no lower
   * quality is ever tried: a photo that does not fit in maxBytes at this quality is refused, with a
   * message (v7: 0.86 with automatic fallbacks → 0.95 without)
   */
  clientQuality: 0.95,
  /** WebP quality used by the server when it re-encodes (1–100), with no fallbacks either (v7: 86 → 95) */
  serverQuality: 95,
  /** WebP encoder effort on the server (0–6): higher is smaller and slower */
  serverEffort: 4,
  /** Largest original photo accepted before processing it (v7: 40 → 100 MiB; below GATEWAY_BODY_MAX) */
  maxInputBytes: 100 * MIB,
  /**
   * Protection against «decompression bombs» (width × height of the decoded image). v7: 80 → 120
   * million (108 MP phone cameras, scans of 12 000 × 10 000 px; a format that cannot be shrunk while
   * decoding needs up to 4 bytes per pixel, some 480 MB)
   */
  maxInputPixels: 120_000_000,
} as const;

export const PDF = {
  /** PDFs with more pages are rejected (v7: 500 → 2000) */
  maxPages: 2000,
  /** Viewer zoom */
  minScale: 0.5,
  maxScale: 3,
  defaultScale: 1.25,
  scaleStep: 0.25,
} as const;

/** Thumbnails: one per file, a square of the photo or the document, enlarged and cropped (WebP, in the object store) */
export const THUMBNAIL = {
  /** Side of the square in px (2× the largest size it is shown at, for sharp screens) */
  sizePx: 160,
  mime: 'image/webp',
  /** WebP quality (1–100) */
  quality: 80,
  /** Side (rem) of the square a thumbnail takes inside a step or a line of the diagram */
  nodeSize: 3.25,
  /** Rendering of documents on the server: time and memory of the worker thread (v7: 256 → 512 MB, for PDFs of 32 MiB) */
  renderTimeoutMs: 10_000,
  workerHeapMb: 512,
  /** The worker thread is stopped after this long without work */
  workerIdleMs: 60_000,
  /** Text thumbnails: lines and characters drawn (the top of the page, enlarged) */
  textMaxLines: 9,
  textMaxChars: 900,
} as const;

/** Compression of stored files (zip, deflate). Thumbnails are never compressed */
export const COMPRESSION = {
  /** Deflate level (0–9) */
  level: 6,
  /** Files whose deflated size is not at least this much smaller are stored without deflate */
  minGain: 0.02,
} as const;
