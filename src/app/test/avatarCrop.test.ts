import { AVATAR } from '@plan/config';
import { parseAvatarCrop, resolveAvatarCrop } from '@plan/core';
import { describe, expect, it } from 'vitest';
import { clampCrop, cropOf, cropPixels, cropSide, initialCrop, nudgeCrop, panCrop, previewPlacement, zoomCrop, ZOOM_MAX, ZOOM_MIN } from '../src/lib/avatarCrop.ts';

/**
 * REQ_AVATAR_UPLOAD / REQ_AVATAR_SIGNUP: the square chosen in the preview becomes the fractions the
 * server receives, and the server cuts exactly the square the preview showed (resolveAvatarCrop is
 * shared). Landscape, portrait and square pictures; edges of the zoom and of the picture.
 */

const SIZES: Array<[number, number]> = [
  [4000, 3000],
  [3000, 4000],
  [1024, 1024],
  [641, 97],
  [64, 64],
];

describe('avatar crop', () => {
  it.each(SIZES)('starts with the largest centred square (%i × %i), the same as the server without a crop', (w, h) => {
    const start = initialCrop(w, h);
    const px = cropPixels(start, w, h);
    const server = resolveAvatarCrop(w, h, null);
    expect(Math.abs(px.left - server.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(px.top - server.top)).toBeLessThanOrEqual(1);
    expect(px.side).toBe(Math.min(w, h));
  });

  it.each(SIZES)('round-trips any position and zoom through the fractions (%i × %i)', (w, h) => {
    for (const zoom of [1, 1.5, 3, ZOOM_MAX]) {
      for (const [fx, fy] of [
        [0, 0],
        [0.25, 0.75],
        [1, 1],
        [0.5, 0.5],
      ] as const) {
        const state = clampCrop({ zoom, cx: fx * w, cy: fy * h }, w, h);
        const crop = cropOf(state, w, h);
        // What travels to the server is a valid crop and parses back the same
        expect(parseAvatarCrop(crop.x.toFixed(6), crop.y.toFixed(6), crop.size.toFixed(6))).not.toBeNull();
        const server = resolveAvatarCrop(w, h, crop);
        const side = cropSide(state, w, h);
        expect(Math.abs(server.side - side)).toBeLessThanOrEqual(1);
        expect(Math.abs(server.left - (state.cx - side / 2))).toBeLessThanOrEqual(1);
        expect(Math.abs(server.top - (state.cy - side / 2))).toBeLessThanOrEqual(1);
        // Always inside the picture
        expect(server.left).toBeGreaterThanOrEqual(0);
        expect(server.top).toBeGreaterThanOrEqual(0);
        expect(server.left + server.side).toBeLessThanOrEqual(w);
        expect(server.top + server.side).toBeLessThanOrEqual(h);
      }
    }
  });

  it('keeps the zoom between the whole short side and the smallest square the server accepts', () => {
    expect(ZOOM_MIN).toBe(1);
    expect(ZOOM_MAX).toBeCloseTo(1 / AVATAR.minCropFraction);
    expect(zoomCrop(initialCrop(1000, 800), 0.2, 1000, 800).zoom).toBe(ZOOM_MIN);
    expect(zoomCrop(initialCrop(1000, 800), 1000, 1000, 800).zoom).toBe(ZOOM_MAX);
    expect(zoomCrop(initialCrop(1000, 800), Number.NaN, 1000, 800).zoom).toBe(ZOOM_MIN);
    // At the largest zoom the fraction sent is the smallest one the server keeps
    expect(cropOf(zoomCrop(initialCrop(1000, 800), ZOOM_MAX, 1000, 800), 1000, 800).size).toBeCloseTo(AVATAR.minCropFraction);
  });

  it('follows the finger: dragging right shows what is on the left, and never leaves the picture', () => {
    const w = 2000;
    const h = 1000;
    const zoomed = zoomCrop(initialCrop(w, h), 2, w, h);
    const right = panCrop(zoomed, 100, 0, 200, w, h);
    expect(right.cx).toBeLessThan(zoomed.cx);
    // 100 px of a 200 px preview = half the side of the square (500 px of the picture)
    expect(zoomed.cx - right.cx).toBeCloseTo(cropSide(zoomed, w, h) / 2);
    const far = panCrop(zoomed, 10_000, 10_000, 200, w, h);
    expect(far.cx).toBeCloseTo(cropSide(zoomed, w, h) / 2);
    expect(far.cy).toBeCloseTo(cropSide(zoomed, w, h) / 2);
    expect(panCrop(zoomed, -10_000, -10_000, 200, w, h).cx).toBeCloseTo(w - cropSide(zoomed, w, h) / 2);
  });

  it('moves with the keyboard by a fraction of the square', () => {
    const w = 1200;
    const h = 1200;
    const z = zoomCrop(initialCrop(w, h), 4, w, h);
    const side = cropSide(z, w, h);
    expect(nudgeCrop(z, 0.05, 0, w, h).cx - z.cx).toBeCloseTo(side * 0.05);
    expect(nudgeCrop(z, 0, -0.2, w, h).cy - z.cy).toBeCloseTo(-side * 0.2);
    // At the edge it stops
    expect(nudgeCrop(initialCrop(w, h), 1, 1, w, h)).toEqual(initialCrop(w, h));
  });

  it('places the picture in the preview so that exactly the square fills it', () => {
    const w = 3000;
    const h = 2000;
    const start = initialCrop(w, h);
    const p = previewPlacement(start, w, h);
    expect(p.widthPct).toBeCloseTo(150);
    expect(p.leftPct).toBeCloseTo(-25);
    expect(p.topPct).toBeCloseTo(0);
    const square = previewPlacement(initialCrop(500, 500), 500, 500);
    expect(square).toEqual({ widthPct: 100, leftPct: -0, topPct: -0 });
  });
});
