import { ATTACHMENT_KINDS, IMAGE } from '@plan/config';

const MIME = ATTACHMENT_KINDS.image.mime;
const MAX_BYTES = ATTACHMENT_KINDS.image.maxBytes;

/**
 * Photos are made smaller in the browser before they are sent: decoded, drawn again on a canvas
 * (which drops every metadata, such as the GPS position) and encoded as WebP of quality
 * IMAGE.clientQuality (lossy), keeping their proportions. Photos larger than the box are scaled down
 * to fit (never stretched or cropped); smaller ones keep their size. The server decodes and encodes
 * them again anyway, with the same rules.
 */


export class ImageError extends Error {
  constructor(public readonly reason: 'too-large' | 'unreadable') {
    super(reason);
  }
}

async function decode(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* Some browsers cannot decode every format this way: try an <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new ImageError('unreadable');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** WebP through a WebAssembly encoder (browsers whose canvas cannot write WebP) */
async function wasmWebp(data: ImageData, quality: number): Promise<Blob> {
  const { encode } = await import('@jsquash/webp');
  const PERCENT = 100;
  const buf = await encode(data, { quality: Math.round(quality * PERCENT) });
  return new Blob([buf], { type: MIME });
}

export async function toWebp(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  if (file.size > IMAGE.maxInputBytes) throw new ImageError('too-large');
  const source = await decode(file);
  const sw = 'naturalWidth' in source ? source.naturalWidth : source.width;
  const sh = 'naturalHeight' in source ? source.naturalHeight : source.height;
  if (!sw || !sh || sw * sh > IMAGE.maxInputPixels) throw new ImageError(sw && sh ? 'too-large' : 'unreadable');
  const scale = Math.min(1, IMAGE.maxWidth / sw, IMAGE.maxHeight / sh);
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) throw new ImageError('unreadable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  if ('close' in source) source.close();
  // Always the configured quality (never a silently lower one): a photo that does not fit is refused
  let blob = await canvasBlob(canvas, MIME, IMAGE.clientQuality);
  if (!blob || blob.type !== MIME) blob = await wasmWebp(ctx.getImageData(0, 0, width, height), IMAGE.clientQuality);
  if (blob.size > MAX_BYTES) throw new ImageError('too-large');
  return { blob, width, height };
}
