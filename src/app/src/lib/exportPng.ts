import { THEME_COLORS } from '@plan/config';

/**
 * The diagram as a picture (APP_EXPORTAR): its SVG, made standalone (the styles, the colours of
 * the theme and of the lines, the fonts and the photos are put inside it), drawn on a canvas and
 * turned into PNG. The texts, the tracks and the look are the same as on the screen.
 *
 * v0.8.1 request: the picture is completely opaque, margins included. The canvas is filled with the
 * background of the theme first (made opaque: a translucent or unreadable colour is composed over
 * the solid colour of the theme), and the drawing goes on top: drawing over an opaque pixel always
 * gives an opaque pixel, so no pixel of the PNG — edge, margin or antialiased border — is transparent.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Room around the diagram in the picture (px of the diagram) */
const PAD = 24;
/** Sharpness: pixels of the picture per pixel of the diagram (lowered for very large plans) */
const SCALE = 2;
/** Canvases larger than this fail in some browsers (side and area) */
const MAX_SIDE = 16_000;
const MAX_AREA = 120_000_000;
/** Photos of steps put inside the picture at most (the rest are left out) */
const MAX_IMAGES = 300;

export interface PngSource {
  /** The layers of the drawing, the lowest first: each an <svg> with its defs and a .diagram-content group */
  layers: SVGSVGElement[];
  /** Size of the whole diagram (px) */
  width: number;
  height: number;
}

const blobToDataUrl = (b: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsDataURL(b);
  });

async function fetchDataUrl(url: string): Promise<string | null> {
  try {
    // Cookies only to the page's own origin: an API on another origin reads the short key of the address (AP2_API_CADENA)
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return null;
    return await blobToDataUrl(await res.blob());
  } catch {
    return null;
  }
}

/** The CSS of the page that the diagram uses, with its fonts inside (an SVG picture loads nothing) */
async function pageCss(): Promise<string> {
  const parts: string[] = [];
  const fonts: Array<Promise<string>> = [];
  for (const sheet of [...document.styleSheets]) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    const walk = (list: CSSRuleList) => {
      for (const rule of [...list]) {
        if (rule instanceof CSSFontFaceRule) {
          const src = rule.style.getPropertyValue('src');
          const m = /url\(["']?([^"')]+)["']?\)/.exec(src);
          const family = rule.style.getPropertyValue('font-family');
          const weight = rule.style.getPropertyValue('font-weight') || 'normal';
          const range = rule.style.getPropertyValue('unicode-range');
          if (m?.[1]) {
            const url = new URL(m[1], sheet.href ?? location.href).href;
            fonts.push(fetchDataUrl(url).then((data) => (data ? `@font-face{font-family:${family};font-weight:${weight};src:url(${data}) format('woff2');${range ? `unicode-range:${range};` : ''}}` : '')));
          }
        } else if (rule instanceof CSSMediaRule) {
          if (window.matchMedia(rule.conditionText).matches) walk(rule.cssRules);
        } else if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules && !(rule instanceof CSSStyleRule)) {
          // Layers and supports: their rules apply as they do on the page
          walk((rule as CSSGroupingRule).cssRules);
        } else if (rule instanceof CSSStyleRule) {
          parts.push(rule.cssText);
        }
      }
    };
    walk(rules);
  }
  return (await Promise.all(fonts)).join('\n') + '\n' + parts.join('\n');
}

/** The custom properties (theme, lines) as the page has them now */
function rootVariables(): string {
  const cs = getComputedStyle(document.documentElement);
  const out: string[] = [];
  for (let i = 0; i < cs.length; i++) {
    const p = cs.item(i);
    if (p.startsWith('--')) out.push(`${p}:${cs.getPropertyValue(p).trim()}`);
  }
  return out.join(';');
}

/** A standalone SVG of the whole diagram */
async function standaloneSvg(src: PngSource, background: string): Promise<{ text: string; w: number; h: number }> {
  const w = Math.ceil(src.width + PAD * 2);
  const h = Math.ceil(src.height + PAD * 2);
  // Only the drawing, the layers one on top of the other: the whole of it, without the pan, the
  // zoom, the ruler or the canvas of effects (the SVG draws them for the picture). The root takes the
  // class «diagram» only (never «lod-far»: the picture always has every text)
  const clone = document.createElementNS(SVG_NS, 'svg');
  clone.setAttribute('class', 'diagram');
  const content = document.createElementNS(SVG_NS, 'g');
  content.setAttribute('class', 'diagram-content');
  content.setAttribute('transform', `translate(${PAD} ${PAD})`);
  for (const layer of src.layers) {
    for (const child of [...layer.children]) {
      if (child.tagName.toLowerCase() === 'defs') clone.appendChild(child.cloneNode(true));
      else if (child.classList.contains('diagram-content')) for (const part of [...child.childNodes]) content.appendChild(part.cloneNode(true));
    }
  }
  clone.appendChild(content);
  for (const el of clone.querySelectorAll('[tabindex]')) el.removeAttribute('tabindex');
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  clone.setAttribute('viewBox', `0 0 ${w} ${h}`);
  clone.removeAttribute('style');
  // Photos of the steps travel inside the picture
  const images = [...clone.querySelectorAll('image')];
  await Promise.all(
    images.map(async (img, i) => {
      const href = img.getAttribute('href') ?? img.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (!href || href.startsWith('data:')) return;
      const data = i < MAX_IMAGES ? await fetchDataUrl(href) : null;
      if (data) img.setAttribute('href', data);
      else img.remove();
    }),
  );
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  const font = getComputedStyle(document.body).fontFamily;
  // In the picture the root is the <svg>: it takes the rem of the page (the diagram is measured in rem × --tx)
  const rem = getComputedStyle(document.documentElement).fontSize;
  style.textContent = `${await pageCss()}\nsvg{${rootVariables()};font-size:${rem};font-family:${font};}`;
  clone.insertBefore(style, clone.firstChild);
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', String(w));
  bg.setAttribute('height', String(h));
  bg.setAttribute('fill', background);
  clone.insertBefore(bg, style.nextSibling);
  return { text: new XMLSerializer().serializeToString(clone), w, h };
}

/* ───────────── An opaque background ───────────── */

export type Rgb = readonly [number, number, number];

const clamp255 = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

/** A CSS colour as RGBA (0–255, alpha 0–1): hex, rgb()/rgba() (commas or spaces), color(srgb …), «transparent»; null otherwise */
export function parseCssColor(css: string): { r: number; g: number; b: number; a: number } | null {
  const v = css.trim().toLowerCase();
  if (v === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3,8})$/.exec(v)?.[1];
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
    const n = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? n(6) / 255 : 1 };
  }
  const num = (x: string, scale: number) => (x.endsWith('%') ? (Number.parseFloat(x) / 100) * scale : Number.parseFloat(x));
  const rgb = /^rgba?\(([^)]+)\)$/.exec(v)?.[1];
  if (rgb) {
    const parts = rgb.split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const [r, g, b] = parts.slice(0, 3).map((x) => num(x, 255)) as [number, number, number];
    const a = parts[3] !== undefined ? num(parts[3], 1) : 1;
    return [r, g, b, a].every(Number.isFinite) ? { r: clamp255(r), g: clamp255(g), b: clamp255(b), a: Math.max(0, Math.min(1, a)) } : null;
  }
  const srgb = /^color\(srgb\s+([^)]+)\)$/.exec(v)?.[1];
  if (srgb) {
    const parts = srgb.split(/[\s/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const [r, g, b] = parts.slice(0, 3).map((x) => num(x, 1) * 255) as [number, number, number];
    const a = parts[3] !== undefined ? num(parts[3], 1) : 1;
    return [r, g, b, a].every(Number.isFinite) ? { r: clamp255(r), g: clamp255(g), b: clamp255(b), a: Math.max(0, Math.min(1, a)) } : null;
  }
  return null;
}

/** An opaque colour for the background: `css` composed over `base` (solid) when it is translucent; `base` when unreadable */
export function opaqueColor(css: string, base: Rgb): Rgb {
  const c = parseCssColor(css);
  if (!c) return base;
  return [clamp255(c.r * c.a + base[0] * (1 - c.a)), clamp255(c.g * c.a + base[1] * (1 - c.a)), clamp255(c.b * c.a + base[2] * (1 - c.a))];
}

export const rgbText = (c: Rgb): string => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

/** What drawing the picture needs of a 2D context (a test passes a software one) */
export interface RasterContext<I> {
  fillStyle: string | CanvasGradient | CanvasPattern;
  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(image: I, dx: number, dy: number, dw: number, dh: number): void;
}

/** Fills the whole canvas with the opaque background, then draws the picture over it */
export function rasterizeOpaque<I>(ctx: RasterContext<I>, image: I, width: number, height: number, background: Rgb): void {
  ctx.fillStyle = rgbText(background);
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
}

/** The background of the picture: the map's colour of the theme, opaque */
function pictureBackground(): Rgb {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const base = opaqueColor(dark ? THEME_COLORS.dark : THEME_COLORS.light, [255, 255, 255]);
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--map-bg').trim();
  // The browser resolves any colour syntax (color-mix…) to rgb() or color(srgb …)
  let resolved = raw;
  try {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden';
    probe.style.backgroundColor = raw || getComputedStyle(document.body).backgroundColor;
    document.body.appendChild(probe);
    resolved = getComputedStyle(probe).backgroundColor || raw;
    probe.remove();
  } catch {
    /* the raw value is tried */
  }
  return opaqueColor(resolved, base);
}

/** The PNG of the diagram */
export async function diagramPng(src: PngSource): Promise<Blob> {
  const opaque = pictureBackground();
  const background = rgbText(opaque);
  const { text, w, h } = await standaloneSvg(src, background);
  const scale = Math.max(0.1, Math.min(SCALE, MAX_SIDE / w, MAX_SIDE / h, Math.sqrt(MAX_AREA / (w * h))));
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('The diagram could not be drawn'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    // No transparency to keep: the browser can store the canvas without alpha
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('No canvas');
    rasterizeOpaque(ctx, img, canvas.width, canvas.height, opaque);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A name for the file: the title of the plan, without characters files cannot have */
export function pngName(title: string, date = new Date()): string {
  const safe =
    title
      .normalize('NFC')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'plan';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${safe} ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.png`;
}
