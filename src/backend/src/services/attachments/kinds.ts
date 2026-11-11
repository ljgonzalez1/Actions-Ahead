import { ATTACHMENT_KINDS, IMAGE, THUMBNAIL, type AttachmentKind } from '@plan/config';
import { decodeUtf8, looksBinary } from '@plan/core/sanitize/text';
import sharp, { type Metadata, type OutputInfo, type Sharp } from 'sharp';
import { AppError } from '../errors.ts';
import { DocumentRejected, type ThumbWorker } from './thumbs.ts';

/**
 * One processor per kind of file: it checks the upload, produces the stored file and its
 * thumbnail. Adding a kind = an entry in ATTACHMENT_KINDS (shared/config) + a processor here +
 * a viewer in the site.
 */

export interface Processed {
  data: Buffer;
  mime: string;
  ext: string;
  width: number | null;
  height: number | null;
  pages: number | null;
  thumb: { data: Buffer; w: number; h: number } | null;
}

export interface Processor {
  kind: AttachmentKind;
  /** Largest upload accepted before processing */
  maxInput: number;
  process(input: Buffer, worker: ThumbWorker): Promise<Processed>;
}

export const invalidFile = (reason: string) => new AppError(422, 'attachment-invalid', 'The file cannot be read', { params: { reason } });
const tooBig = (max: number) => new AppError(413, 'attachment-too-large', `The file is too large (at most ${max} bytes)`, { params: { max } });

/** Thumbnail of a picture: a square, the picture enlarged to cover it and cropped around what stands out */
async function imageThumb(img: Sharp): Promise<{ data: Buffer; w: number; h: number }> {
  const { data, info } = await img
    .clone()
    .resize(THUMBNAIL.sizePx, THUMBNAIL.sizePx, { fit: 'cover', position: sharp.strategy.attention })
    .webp({ quality: THUMBNAIL.quality })
    .toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

const image: Processor = {
  kind: 'image',
  maxInput: IMAGE.maxInputBytes,
  async process(input) {
    const spec = ATTACHMENT_KINDS.image;
    let meta: Metadata;
    try {
      meta = await sharp(input, { limitInputPixels: IMAGE.maxInputPixels, animated: false }).metadata();
    } catch {
      throw invalidFile('image');
    }
    if (!meta.width || !meta.height) throw invalidFile('image');
    // Rotated as taken, scaled down into the box (never up), metadata dropped, lossy WebP
    const base = sharp(input, { limitInputPixels: IMAGE.maxInputPixels, animated: false })
      .rotate()
      .resize(IMAGE.maxWidth, IMAGE.maxHeight, { fit: 'inside', withoutEnlargement: true });
    // Always the configured quality: a photo that does not fit at it is refused (never a silently lower quality)
    const out: { data: Buffer; info: OutputInfo } = await base.webp({ quality: IMAGE.serverQuality, effort: IMAGE.serverEffort }).toBuffer({ resolveWithObject: true });
    if (out.data.length > spec.maxBytes) throw tooBig(spec.maxBytes);
    const thumb = await imageThumb(sharp(out.data));
    return { data: out.data, mime: spec.mime, ext: spec.ext, width: out.info.width, height: out.info.height, pages: null, thumb };
  },
};

const pdf: Processor = {
  kind: 'pdf',
  maxInput: ATTACHMENT_KINDS.pdf.maxBytes,
  async process(input, worker) {
    const spec = ATTACHMENT_KINDS.pdf;
    if (input.length > spec.maxBytes) throw tooBig(spec.maxBytes);
    if (input.subarray(0, 1024).indexOf('%PDF-') < 0) throw invalidFile('pdf');
    try {
      const r = await worker.run('pdf', input);
      return { data: input, mime: spec.mime, ext: spec.ext, width: null, height: null, pages: r.pages, thumb: r.thumb ? { data: r.thumb, w: r.w, h: r.h } : null };
    } catch (e) {
      if (e instanceof DocumentRejected) throw invalidFile(e.reason);
      throw e;
    }
  },
};

function textProcessor(kind: 'markdown' | 'text'): Processor {
  const spec = ATTACHMENT_KINDS[kind];
  return {
    kind,
    maxInput: spec.maxBytes,
    async process(input, worker) {
      if (input.length > spec.maxBytes) throw tooBig(spec.maxBytes);
      // The content is kept exactly as uploaded: it only has to be text (valid UTF-8, no binary data)
      if (looksBinary(input) || decodeUtf8(input) === null) throw invalidFile('text');
      let thumb: Processed['thumb'] = null;
      try {
        const r = await worker.run(kind, input);
        thumb = r.thumb ? { data: r.thumb, w: r.w, h: r.h } : null;
      } catch {
        thumb = null;
      }
      return { data: input, mime: spec.mime, ext: spec.ext, width: null, height: null, pages: null, thumb };
    },
  };
}

export const PROCESSORS: Readonly<Record<AttachmentKind, Processor>> = {
  image,
  pdf,
  markdown: textProcessor('markdown'),
  text: textProcessor('text'),
};
