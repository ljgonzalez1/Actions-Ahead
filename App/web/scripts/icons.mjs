// Draws the app icons (PWA) into public/icons/ from SVG artwork.
//   light/ dark/ glass/  → apple-touch-icon.png (180, full square), icon-192.png, icon-512.png
//                          (rounded corners), maskable-512.png (80 % safe zone)
//   monochrome-512.png, monochrome-96.png → white glyph on transparent (Android themed icons
//                          and the notification badge)
//   favicon-32.png and ../favicon.svg (follows the light/dark theme)
// Development tool (needs Playwright): node scripts/icons.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const OUT = new URL('../public/icons/', import.meta.url);

const STYLES = {
  light: { bg: ['#f8f6f1', '#e6e2d8'], lines: ['#3346d3', '#0b9e74', '#ef6a1b'], station: '#1c1b19', ring: '#ffffff', glass: false },
  dark: { bg: ['#2b2c32', '#18191c'], lines: ['#a9b6ff', '#3fe0a8', '#ffa45c'], station: '#ecebe7', ring: '#1d1e22', glass: false },
  glass: { bg: ['#4c5df0', '#16b49c'], lines: ['#ffffff', '#ffffff', '#ffffff'], station: '#ffffff', ring: '#3f7fd8', glass: true },
};

/** Glyph: three lines meeting at a station (coordinates in 0..64) */
function glyph(s, mono = false) {
  const c = mono ? ['#fff', '#fff', '#fff'] : s.lines;
  const st = mono ? '#fff' : s.station;
  const ring = mono ? 'none' : s.ring;
  const op = s.glass && !mono ? ' opacity="0.95"' : '';
  return `
    <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="5.2"${op}>
      <path d="M18 13v25l14 14" stroke="${c[0]}"/>
      <path d="M32 13v39" stroke="${c[1]}"/>
      <path d="M46 13v25L32 52" stroke="${c[2]}"/>
    </g>
    <circle cx="18" cy="24" r="3.6" fill="${mono ? 'none' : ring}" stroke="${c[0]}" stroke-width="2.6"/>
    <circle cx="32" cy="31" r="3.6" fill="${mono ? 'none' : ring}" stroke="${c[1]}" stroke-width="2.6"/>
    <circle cx="46" cy="21" r="3.6" fill="${mono ? 'none' : ring}" stroke="${c[2]}" stroke-width="2.6"/>
    <circle cx="32" cy="52" r="6.5" fill="${st}" stroke="${ring}" stroke-width="${mono ? 0 : 2.2}"/>`;
}

function svg(style, { size = 512, rounded = false, safe = 1, mono = false, transparent = false } = {}) {
  const s = STYLES[style];
  const r = rounded ? 0.225 * 64 : 0;
  const scale = safe;
  const off = (64 - 64 * scale) / 2;
  const glass = s.glass
    ? `<rect x="3" y="3" width="58" height="58" rx="${rounded ? 12 : 8}" fill="url(#frost)" stroke="rgba(255,255,255,0.55)" stroke-width="0.8"/>
       <path d="M6 18 C 18 6, 46 4, 58 14 L58 6 L6 6 Z" fill="rgba(255,255,255,0.18)"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${s.bg[0]}"/><stop offset="1" stop-color="${s.bg[1]}"/></linearGradient>
    <linearGradient id="frost" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgba(255,255,255,0.34)"/><stop offset="1" stop-color="rgba(255,255,255,0.08)"/></linearGradient>
  </defs>
  ${transparent ? '' : `<rect width="64" height="64" rx="${r}" fill="url(#bg)"/>`}
  ${transparent ? '' : glass}
  <g transform="translate(${off} ${off}) scale(${scale})">${glyph(s, mono)}</g>
</svg>`;
}

const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <style>
    .bg{fill:#ece9e1}.a{stroke:#3346d3}.b{stroke:#0b9e74}.c{stroke:#ef6a1b}.s{fill:#1c1b19}
    @media (prefers-color-scheme: dark){.bg{fill:#2b2c32}.a{stroke:#a9b6ff}.b{stroke:#3fe0a8}.c{stroke:#ffa45c}.s{fill:#ecebe7}}
  </style>
  <rect class="bg" width="64" height="64" rx="15"/>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="6">
    <path class="a" d="M18 13v25l14 14"/><path class="b" d="M32 13v39"/><path class="c" d="M46 13v25L32 52"/>
  </g>
  <circle class="s" cx="32" cy="52" r="7"/>
</svg>
`;

async function render(page, markup, size, file) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${markup.replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`)}</body></html>`);
  await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const style of Object.keys(STYLES)) {
  const dir = new URL(`${style}/`, OUT);
  mkdirSync(dir, { recursive: true });
  await render(page, svg(style), 180, new URL('apple-touch-icon.png', dir).pathname);
  await render(page, svg(style, { rounded: true }), 192, new URL('icon-192.png', dir).pathname);
  await render(page, svg(style, { rounded: true }), 512, new URL('icon-512.png', dir).pathname);
  await render(page, svg(style, { safe: 0.78 }), 512, new URL('maskable-512.png', dir).pathname);
  writeFileSync(new URL('icon.svg', dir), svg(style, { rounded: true }));
}
await render(page, svg('light', { mono: true, transparent: true, safe: 0.86 }), 512, new URL('monochrome-512.png', OUT).pathname);
await render(page, svg('light', { mono: true, transparent: true, safe: 0.9 }), 96, new URL('monochrome-96.png', OUT).pathname);
writeFileSync(new URL('../favicon.svg', OUT), favicon);
await render(page, favicon.replace('<svg ', '<svg width="32" height="32" '), 32, new URL('favicon-32.png', OUT).pathname);
await browser.close();

// Optional optimization: 256-colour palette with Python + Pillow, when available
try {
  execFileSync('python3', ['-c', `
import glob
from PIL import Image
for p in glob.glob('public/icons/**/*.png', recursive=True):
    Image.open(p).convert('RGBA').quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).save(p, optimize=True)
`], { cwd: new URL('..', import.meta.url).pathname, stdio: 'ignore' });
} catch {
  console.log('(no Pillow: the PNG files stay unoptimized)');
}
console.log('Icons written to public/icons/');
