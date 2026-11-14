/**
 * The icons of the installed app (AP2_PWA_ICONOS_RECURSOS, AP2_PWA_ICONO_IPHONE, AP2_PWA_ICONOS_OTROS),
 * all drawn from ONE master vector: three lines meeting at a station (the metro map). Pure data and
 * SVG text, used by `scripts/icons.mjs` (which rasterizes them into public/icons/) and by the tests
 * (contrast, safe zone, manifest). Variants:
 *  · light — white / near-white background (iPhone and launchers in light mode)
 *  · dark — black / dark-grey background (iPhone and launchers in dark mode)
 *  · contrast — a fixed icon readable on light AND dark home screens (platforms with one image)
 *  · maskable — the contrast background to the edges, the glyph inside the 80 % safe circle
 *  · monochrome — a white silhouette on transparent (themed launchers, the notification badge)
 *  · adaptive SVG — one file that switches light/dark with prefers-color-scheme (a candidate for
 *    Safari 26 and launchers that rasterize SVG; not proven on a device: see docs/pwa.md)
 */

export type IconStyle = 'light' | 'dark' | 'contrast';

export interface IconPalette {
  /** Background gradient (top-left → bottom-right) */
  bg: readonly [string, string];
  lines: readonly [string, string, string];
  station: string;
  /** Fill of the small stations and the ring around the big one */
  ring: string;
}

export const ICON_STYLES: Readonly<Record<IconStyle, IconPalette>> = {
  light: { bg: ['#ffffff', '#f1efe9'], lines: ['#2f43c9', '#08865f', '#c4520a'], station: '#1c1b19', ring: '#ffffff' },
  dark: { bg: ['#202126', '#121316'], lines: ['#a9b6ff', '#3fe0a8', '#ffa45c'], station: '#f2f1ed', ring: '#202126' },
  contrast: { bg: ['#4058dc', '#0b8f7b'], lines: ['#ffffff', '#ffffff', '#ffffff'], station: '#ffffff', ring: '#3354c9' },
};

/** The glyph, in a 64 × 64 box: its outer extent from the centre (for the safe-zone check) */
export const GLYPH_BOX = { minX: 13.5, maxX: 50.5, minY: 10, maxY: 59 } as const;

/** Inner scale of each kind of file (maskable: inside the safe circle of radius 40 % of the size) */
export const ICON_SCALE = { any: 0.9, maskable: 0.72, monochrome: 0.86, badge: 0.9 } as const;

function glyph(p: IconPalette, mono: boolean): string {
  const c = mono ? (['#ffffff', '#ffffff', '#ffffff'] as const) : p.lines;
  const st = mono ? '#ffffff' : p.station;
  const ring = mono ? 'none' : p.ring;
  return [
    '<g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="5.2">',
    `<path d="M18 13v25l14 14" stroke="${c[0]}"/>`,
    `<path d="M32 13v39" stroke="${c[1]}"/>`,
    `<path d="M46 13v25L32 52" stroke="${c[2]}"/>`,
    '</g>',
    `<circle cx="18" cy="24" r="3.6" fill="${mono ? 'none' : ring}" stroke="${c[0]}" stroke-width="2.6"/>`,
    `<circle cx="32" cy="31" r="3.6" fill="${mono ? 'none' : ring}" stroke="${c[1]}" stroke-width="2.6"/>`,
    `<circle cx="46" cy="21" r="3.6" fill="${mono ? 'none' : ring}" stroke="${c[2]}" stroke-width="2.6"/>`,
    `<circle cx="32" cy="52" r="6.5" fill="${st}" stroke="${ring}" stroke-width="${mono ? 0 : 2.2}"/>`,
  ].join('');
}

/** One icon as SVG text: a style, the inner scale, rounded corners (or a full square), transparent or not */
export function buildIconSvg(style: IconStyle, opts: { size?: number; scale?: number; rounded?: boolean; mono?: boolean; transparent?: boolean } = {}): string {
  const p = ICON_STYLES[style];
  const size = opts.size ?? 512;
  const scale = opts.scale ?? ICON_SCALE.any;
  const off = (64 - 64 * scale) / 2;
  const r = opts.rounded ? 14.4 : 0;
  const bg = opts.transparent ? '' : `<rect width="64" height="64" rx="${r}" fill="url(#bg)"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.bg[0]}"/><stop offset="1" stop-color="${p.bg[1]}"/></linearGradient></defs>${bg}<g transform="translate(${off} ${off}) scale(${scale})">${glyph(p, !!opts.mono)}</g></svg>`;
}

/** The adaptive candidate: light by default, dark under prefers-color-scheme: dark (one file) */
export function buildAdaptiveSvg(): string {
  const l = ICON_STYLES.light;
  const d = ICON_STYLES.dark;
  const off = (64 - 64 * ICON_SCALE.any) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>.b0{stop-color:${l.bg[0]}}.b1{stop-color:${l.bg[1]}}.a{stroke:${l.lines[0]}}.c{stroke:${l.lines[1]}}.e{stroke:${l.lines[2]}}.r{fill:${l.ring}}.s{fill:${l.station};stroke:${l.ring}}@media (prefers-color-scheme: dark){.b0{stop-color:${d.bg[0]}}.b1{stop-color:${d.bg[1]}}.a{stroke:${d.lines[0]}}.c{stroke:${d.lines[1]}}.e{stroke:${d.lines[2]}}.r{fill:${d.ring}}.s{fill:${d.station};stroke:${d.ring}}}</style><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="b0"/><stop offset="1" class="b1"/></linearGradient></defs><rect width="64" height="64" rx="14.4" fill="url(#bg)"/><g transform="translate(${off} ${off}) scale(${ICON_SCALE.any})"><g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="5.2"><path class="a" d="M18 13v25l14 14"/><path class="c" d="M32 13v39"/><path class="e" d="M46 13v25L32 52"/></g><circle class="r a" cx="18" cy="24" r="3.6" stroke-width="2.6"/><circle class="r c" cx="32" cy="31" r="3.6" stroke-width="2.6"/><circle class="r e" cx="46" cy="21" r="3.6" stroke-width="2.6"/><circle class="s" cx="32" cy="52" r="6.5" stroke-width="2.2"/></g></svg>`;
}

/** Every raster file the script writes: path under public/, size, how it is drawn */
export interface IconFile {
  path: string;
  size: number;
  style: IconStyle;
  scale: number;
  rounded: boolean;
  mono?: boolean;
  transparent?: boolean;
}

export const ICON_FILES: readonly IconFile[] = [
  ...(['light', 'dark', 'contrast'] as const).flatMap((style): IconFile[] => [
    { path: `icons/${style}/apple-touch-icon.png`, size: 180, style, scale: ICON_SCALE.any, rounded: false },
    { path: `icons/${style}/icon-192.png`, size: 192, style, scale: ICON_SCALE.any, rounded: true },
    { path: `icons/${style}/icon-512.png`, size: 512, style, scale: ICON_SCALE.any, rounded: true },
    { path: `icons/${style}/maskable-192.png`, size: 192, style, scale: ICON_SCALE.maskable, rounded: false },
    { path: `icons/${style}/maskable-512.png`, size: 512, style, scale: ICON_SCALE.maskable, rounded: false },
  ]),
  { path: 'icons/monochrome-512.png', size: 512, style: 'light', scale: ICON_SCALE.monochrome, rounded: false, mono: true, transparent: true },
  { path: 'icons/monochrome-96.png', size: 96, style: 'light', scale: ICON_SCALE.badge, rounded: false, mono: true, transparent: true },
];

/** SVG files written as they are */
export const ICON_SVGS: ReadonlyArray<{ path: string; svg: () => string }> = [
  { path: 'icons/light/icon.svg', svg: () => buildIconSvg('light', { rounded: true }) },
  { path: 'icons/dark/icon.svg', svg: () => buildIconSvg('dark', { rounded: true }) },
  { path: 'icons/contrast/icon.svg', svg: () => buildIconSvg('contrast', { rounded: true }) },
  { path: 'icons/adaptive/icon.svg', svg: buildAdaptiveSvg },
];

/**
 * The icons the manifest lists (one install identity for both appearances). The site server
 * (serve/server.mjs) answers the manifest with `/icons/dark/` instead of `/icons/light/` when the
 * device asks in dark mode (Sec-CH-Prefers-Color-Scheme), so an installation made in dark mode gets
 * the dark icon; launchers that mask take the fixed-contrast maskable icon; the SVG follows the theme
 * by itself where it is rasterized; themed launchers take the monochrome silhouette.
 */
export const MANIFEST_ICONS = [
  { src: '/icons/adaptive/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
  { src: '/icons/light/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/light/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/contrast/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/contrast/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/monochrome-512.png', sizes: '512x512', type: 'image/png', purpose: 'monochrome' },
] as const;

/* ───────────── Checks (WCAG relative luminance and contrast) ───────────── */

export function luminance(hex: string): number {
  const v = hex.replace('#', '');
  const ch = [0, 2, 4].map((i) => Number.parseInt(v.slice(i, i + 2), 16) / 255);
  const lin = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** The farthest point of the glyph from the centre, as a fraction of half the icon (≤ 0.8: inside the maskable safe zone) */
export function glyphReach(scale: number): number {
  const corners = [
    [GLYPH_BOX.minX, GLYPH_BOX.minY],
    [GLYPH_BOX.maxX, GLYPH_BOX.minY],
    [GLYPH_BOX.minX, GLYPH_BOX.maxY],
    [GLYPH_BOX.maxX, GLYPH_BOX.maxY],
  ] as const;
  // The glyph is a path of strokes; its far points are close to the corners of its box only at the
  // top ends and the bottom station, so the box corners are a safe (pessimistic) bound
  return Math.max(...corners.map(([x, y]) => Math.hypot((x - 32) * scale, (y - 32) * scale))) / 32;
}
