import { THEME_COLORS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { opaqueColor, parseCssColor, rasterizeOpaque, rgbText, type RasterContext, type Rgb } from '../src/lib/exportPng.ts';

/**
 * v8 request: the PNG of the diagram is completely opaque, margins included. The background is
 * made opaque whatever the theme gives (translucent, transparent, an unreadable syntax), the
 * canvas is filled with it first and the drawing goes on top. Checked on a pixel buffer with a
 * software canvas that composes like Canvas 2D (source-over, antialiased edges as partial alpha).
 */

/** A tiny RGBA canvas: fillRect and drawImage with source-over compositing */
class SoftCanvas implements RasterContext<SoftImage> {
  readonly data: Uint8ClampedArray;
  fillStyle: string = '#000';
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Uint8ClampedArray(width * height * 4);
  }
  private blend(i: number, r: number, g: number, b: number, a: number): void {
    const d = this.data;
    const da = (d[i + 3] ?? 0) / 255;
    const oa = a + da * (1 - a);
    if (oa <= 0) return;
    d[i] = (r * a + (d[i] ?? 0) * da * (1 - a)) / oa;
    d[i + 1] = (g * a + (d[i + 1] ?? 0) * da * (1 - a)) / oa;
    d[i + 2] = (b * a + (d[i + 2] ?? 0) * da * (1 - a)) / oa;
    d[i + 3] = Math.round(oa * 255);
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    const c = parseCssColor(String(this.fillStyle));
    if (!c) throw new Error(`unreadable colour ${String(this.fillStyle)}`);
    for (let yy = Math.max(0, y); yy < Math.min(this.height, y + h); yy++) for (let xx = Math.max(0, x); xx < Math.min(this.width, x + w); xx++) this.blend((yy * this.width + xx) * 4, c.r, c.g, c.b, c.a);
  }
  drawImage(img: SoftImage, dx: number, dy: number, dw: number, dh: number): void {
    for (let yy = 0; yy < dh; yy++)
      for (let xx = 0; xx < dw; xx++) {
        const sx = Math.min(img.width - 1, Math.floor((xx * img.width) / dw));
        const sy = Math.min(img.height - 1, Math.floor((yy * img.height) / dh));
        const p = img.pixel(sx, sy);
        if (dx + xx < this.width && dy + yy < this.height) this.blend(((dy + yy) * this.width + dx + xx) * 4, p[0], p[1], p[2], p[3] / 255);
      }
  }
  alphaValues(): Set<number> {
    const out = new Set<number>();
    for (let i = 3; i < this.data.length; i += 4) out.add(this.data[i] ?? 0);
    return out;
  }
}

/** The drawing of the diagram as the browser rasterizes the SVG: transparent margins, antialiased edges, translucent marks */
class SoftImage {
  constructor(
    readonly width: number,
    readonly height: number,
    readonly pad: number,
  ) {}
  pixel(x: number, y: number): [number, number, number, number] {
    const inMargin = x < this.pad || y < this.pad || x >= this.width - this.pad || y >= this.height - this.pad;
    if (inMargin) return [0, 0, 0, 0];
    // A station with an antialiased border, and a translucent halo next to it
    if (x === this.pad || y === this.pad) return [40, 40, 200, 96];
    if ((x + y) % 7 === 0) return [255, 0, 0, 77];
    return [20, 20, 20, 255];
  }
}

const rgb = (c: Rgb) => rgbText(c);

describe('v8 · opaque PNG of the diagram', () => {
  it('reads the colours a theme can give', () => {
    expect(parseCssColor('#f3f1ec')).toEqual({ r: 243, g: 241, b: 236, a: 1 });
    expect(parseCssColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor('#00000080')).toMatchObject({ r: 0, g: 0, b: 0 });
    expect(parseCssColor('rgb(29, 30, 34)')).toEqual({ r: 29, g: 30, b: 34, a: 1 });
    expect(parseCssColor('rgba(29, 30, 34, 0.5)')).toEqual({ r: 29, g: 30, b: 34, a: 0.5 });
    expect(parseCssColor('rgb(29 30 34 / 50%)')).toEqual({ r: 29, g: 30, b: 34, a: 0.5 });
    expect(parseCssColor('color(srgb 1 0.5 0 / 0.25)')).toEqual({ r: 255, g: 128, b: 0, a: 0.25 });
    expect(parseCssColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColor('oklab(0.5 0 0)')).toBeNull();
    expect(parseCssColor('rgb(1, 2)')).toBeNull();
  });

  it('makes any background opaque: translucent composed over the theme, unreadable or transparent replaced by it', () => {
    const light = opaqueColor(THEME_COLORS.light, [255, 255, 255]);
    expect(light).toEqual([243, 241, 236]);
    expect(opaqueColor('rgba(0, 0, 0, 0.5)', [255, 255, 255])).toEqual([128, 128, 128]);
    expect(opaqueColor('transparent', light)).toEqual(light);
    expect(opaqueColor('color-mix(in oklab, red, blue)', light)).toEqual(light);
    expect(opaqueColor('', light)).toEqual(light);
  });

  it('no pixel of the picture is transparent: margins, antialiased edges and translucent marks included (light and dark)', () => {
    for (const theme of [THEME_COLORS.light, THEME_COLORS.dark]) {
      const W = 60;
      const H = 40;
      const pad = 6;
      const canvas = new SoftCanvas(W, H);
      // The drawing alone would leave the margins and the edges transparent
      const bare = new SoftCanvas(W, H);
      bare.drawImage(new SoftImage(W, H, pad), 0, 0, W, H);
      expect(bare.alphaValues().has(0)).toBe(true);
      rasterizeOpaque(canvas, new SoftImage(W, H, pad), W, H, opaqueColor(theme, [255, 255, 255]));
      expect([...canvas.alphaValues()]).toEqual([255]);
      // The margin is exactly the background of the theme
      const bg = opaqueColor(theme, [255, 255, 255]);
      expect([canvas.data[0], canvas.data[1], canvas.data[2], canvas.data[3]]).toEqual([...bg, 255]);
      const last = (W * H - 1) * 4;
      expect([canvas.data[last], canvas.data[last + 1], canvas.data[last + 2], canvas.data[last + 3]]).toEqual([...bg, 255]);
    }
  });

  it('also when the picture is scaled (2× and fractional sizes of very large plans)', () => {
    for (const [w, h] of [
      [120, 80],
      [47, 31],
    ] as const) {
      const canvas = new SoftCanvas(w, h);
      rasterizeOpaque(canvas, new SoftImage(60, 40, 6), w, h, [29, 30, 34]);
      expect([...canvas.alphaValues()]).toEqual([255]);
    }
  });

  it('the fill comes first: drawing first and filling after would hide the diagram', () => {
    const order: string[] = [];
    const ctx: RasterContext<string> = { fillStyle: '', fillRect: () => order.push('fill'), drawImage: () => order.push('draw') };
    rasterizeOpaque(ctx, 'img', 10, 10, [1, 2, 3]);
    expect(order).toEqual(['fill', 'draw']);
    expect(ctx.fillStyle).toBe(rgb([1, 2, 3]));
  });
});
