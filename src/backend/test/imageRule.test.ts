import { IMAGE, THUMBNAIL } from '@plan/config';
import type { AttachmentUploadResponse, EditResponse, PlanResponse } from '@plan/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANA, startApp, uid, type Client, type TestApp } from './helpers.ts';

/**
 * Section 1 of the v0.8.1 spec («S3, objetos y avatares», last point): the pictures of the plan keep
 * The rule — inside a 2,048 × 2,048 box without enlarging, WebP quality 95, never a lower quality
 * in silence — and keep their orientation, their transparency, small files and their names when
 * they are opened from their step. The box, small files and names are also covered by
 * attachments.test.ts; this file adds orientation and transparency.
 */

let t: TestApp;
let ana: Client;
const LINE = uid('lineaimagenes');
const STEP = uid('pasoimagenes');

const up = (data: Buffer, name: string, type: string) => ana.send('POST', `/api/steps/${STEP}/attachments`, data, { 'content-type': type, 'x-file-name': encodeURIComponent(name) });

beforeAll(async () => {
  t = await startApp();
  ana = await t.login(ANA);
  const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
  await ana.ok<EditResponse>(
    ana.post('/api/plan/edit', {
      rev: p.rev,
      ops: [
        { op: 'line.create', uid: LINE, line: { name: 'Imágenes' } },
        { op: 'step.create', uid: STEP, line: LINE, step: { title: 'Fotos' } },
      ],
    }),
  );
}, 60_000);
afterAll(async () => t.close());

describe('pictures of the plan keep the rule (2048 × 2048, WebP 95)', () => {
  it('the rule itself is unchanged', () => {
    expect(IMAGE).toMatchObject({ maxWidth: 2048, maxHeight: 2048, serverQuality: 95 });
  });

  it('applies the orientation the camera wrote (a portrait photo stays a portrait, its metadata dropped)', async () => {
    const landscape = await sharp({ create: { width: 3000, height: 1000, channels: 3, background: '#336699' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const r = await ana.ok<AttachmentUploadResponse>(up(landscape, 'retrato.jpg', 'image/jpeg'));
    // Turned 90°: 1000 × 3000 shown, scaled into the box → 683 × 2048
    expect(r.attachment).toMatchObject({ width: 683, height: 2048, name: 'retrato.webp' });
    const stored = await ana.get(`/api/attachments/${r.attachment.uid}`);
    const meta = await sharp(stored.rawPayload).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 683, height: 2048 });
    expect(meta.orientation ?? 1).toBe(1);
    expect(meta.exif).toBeUndefined();
  });

  it('keeps transparency (a PNG with alpha stays transparent in WebP; its thumbnail is square)', async () => {
    const png = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 100, height: 100, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } }, left: 150, top: 100 }])
      .png()
      .toBuffer();
    const r = await ana.ok<AttachmentUploadResponse>(up(png, 'transparente.png', 'image/png'));
    expect(r.attachment).toMatchObject({ width: 400, height: 300, thumb: { w: THUMBNAIL.sizePx, h: THUMBNAIL.sizePx } });
    const stored = await ana.get(`/api/attachments/${r.attachment.uid}`);
    const meta = await sharp(stored.rawPayload).metadata();
    expect(meta.hasAlpha).toBe(true);
    const { data, info } = await sharp(stored.rawPayload).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // A corner is transparent, the centre is not
    expect(data[3]).toBeLessThan(10);
    const centre = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4;
    expect(data[centre + 3]).toBeGreaterThan(240);
  });

  it('a 1 × 1 picture and a tiny file are kept as they are (never enlarged)', async () => {
    const dot = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#000000' } })
      .png()
      .toBuffer();
    const r = await ana.ok<AttachmentUploadResponse>(up(dot, 'punto.png', 'image/png'));
    expect(r.attachment).toMatchObject({ width: 1, height: 1, name: 'punto.webp', storedName: 'punto.webp' });
    expect(String((await ana.get(`/api/attachments/${r.attachment.uid}`)).headers['content-disposition'])).toContain('filename="punto.webp"');
  });
});
