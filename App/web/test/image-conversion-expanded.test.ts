import { afterEach, describe, expect, it, vi } from 'vitest';
import { ATTACHMENT_KINDS, IMAGE } from '@plan/config';
import { ImageError, toWebp } from '../src/lib/image.ts';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function browserImage(width: number, height: number, options: { context?: boolean; bytes?: number; mime?: string } = {}) {
  const close = vi.fn();
  const bitmap = { width, height, close };
  const drawImage = vi.fn();
  const ctx = { drawImage, imageSmoothingEnabled: false, imageSmoothingQuality: '' };
  const canvas = {
    width: 0, height: 0,
    getContext: vi.fn(() => options.context === false ? null : ctx),
    toBlob: vi.fn((cb: (blob: Blob) => void, type: string, quality: number) => {
      expect(type).toBe(ATTACHMENT_KINDS.image.mime);
      expect(quality).toBe(IMAGE.clientQuality);
      cb({ size: options.bytes ?? 512, type: options.mime ?? ATTACHMENT_KINDS.image.mime } as Blob);
    }),
  };
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
  vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
  return { canvas, bitmap, ctx, close, drawImage };
}

describe('browser image size limits and privacy normalization', () => {
  it('rejects an original over 100 MiB before attempting to decode it', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    await expect(toWebp({ size: IMAGE.maxInputBytes + 1 } as Blob)).rejects.toMatchObject({ reason: 'too-large' });
    expect(decode).not.toHaveBeenCalled();
  });

  it('rejects zero dimensions and decompression bombs without creating a canvas', async () => {
    const { canvas } = browserImage(0, 700);
    await expect(toWebp(new Blob(['x']))).rejects.toMatchObject({ reason: 'unreadable' });
    expect(canvas.getContext).not.toHaveBeenCalled();
    const overflow = browserImage(12_001, 10_000);
    await expect(toWebp(new Blob(['x']))).rejects.toMatchObject({ reason: 'too-large' });
    expect(overflow.canvas.getContext).not.toHaveBeenCalled();
  });

  it('never upscales small images and closes the decoded bitmap after normalization', async () => {
    const { canvas, ctx, drawImage, close } = browserImage(500, 250);
    const result = await toWebp(new Blob(['photo']));
    expect(result).toMatchObject({ width: 500, height: 250 });
    expect(canvas.width).toBe(500);
    expect(canvas.height).toBe(250);
    expect(ctx.imageSmoothingEnabled).toBe(true);
    expect(ctx.imageSmoothingQuality).toBe('high');
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 500, 250);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('scales landscape and portrait images into the bounding box without distortion', async () => {
    for (const [sw, sh, ew, eh] of [[4096, 2048, 2048, 1024], [2048, 4096, 1024, 2048]]) {
      const { canvas } = browserImage(sw!, sh!);
      const result = await toWebp(new Blob(['photo']));
      expect([result.width, result.height]).toEqual([ew, eh]);
      expect([canvas.width, canvas.height]).toEqual([ew, eh]);
    }
  });

  it('rejects browsers with no 2D context and encoded files above the attachment budget', async () => {
    browserImage(900, 600, { context: false });
    await expect(toWebp(new Blob(['x']))).rejects.toMatchObject({ reason: 'unreadable' });
    browserImage(900, 600, { bytes: ATTACHMENT_KINDS.image.maxBytes + 1 });
    await expect(toWebp(new Blob(['x']))).rejects.toMatchObject({ reason: 'too-large' });
  });

  it('falls back to an image element if createImageBitmap fails, revoking the temporary URL', async () => {
    const { canvas } = browserImage(200, 200);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('unsupported decoder'); }));
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:temporary');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    class TestImage {
      naturalWidth = 320;
      naturalHeight = 240;
      decoding = '';
      src = '';
      async decode() { return undefined; }
    }
    vi.stubGlobal('Image', TestImage);
    const result = await toWebp(new Blob(['photo']));
    expect([result.width, result.height]).toEqual([320, 240]);
    expect(canvas.toBlob).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:temporary');
  });

  it('reports unreadable images and revokes the URL even when fallback decode fails', async () => {
    browserImage(200, 200);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('unsupported'); }));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:error');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.stubGlobal('Image', class { decoding = ''; src = ''; async decode() { throw Error('bad file'); } });
    await expect(toWebp(new Blob(['bad']))).rejects.toBeInstanceOf(ImageError);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:error');
  });
});
