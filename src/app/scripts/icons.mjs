// Draws the icons of the installed app into public/icons/ from ONE master vector
// (src/app/pwaIcons.ts: the glyph, the palettes and the list of files), and the favicon.
//   light/ dark/ contrast/ → apple-touch-icon.png (180, full square), icon-192/512.png (rounded),
//                            maskable-192/512.png (glyph inside the 80 % safe circle), icon.svg
//   adaptive/icon.svg      → one SVG that follows prefers-color-scheme (a candidate, see docs/pwa.md)
//   monochrome-512/96.png  → white silhouette on transparent (themed launchers, notification badge)
// Development tool, run from src/app: node scripts/icons.mjs
// Rasterizes with sharp (librsvg), already a dependency of the workspace (the backend's images);
// Node 24 loads the .ts spec directly (type stripping). No browser is needed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { buildIconSvg, ICON_FILES, ICON_SVGS } from '../src/app/pwaIcons.ts';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const PUBLIC = new URL('../public/', import.meta.url);

const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <style>
    .bg{fill:#f1efe9}.a{stroke:#2f43c9}.b{stroke:#08865f}.c{stroke:#c4520a}.s{fill:#1c1b19}
    @media (prefers-color-scheme: dark){.bg{fill:#202126}.a{stroke:#a9b6ff}.b{stroke:#3fe0a8}.c{stroke:#ffa45c}.s{fill:#f2f1ed}}
  </style>
  <rect class="bg" width="64" height="64" rx="15"/>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="6">
    <path class="a" d="M18 13v25l14 14"/><path class="b" d="M32 13v39"/><path class="c" d="M46 13v25L32 52"/>
  </g>
  <circle class="s" cx="32" cy="52" r="7"/>
</svg>
`;

async function png(svg, size, file) {
  const out = new URL(file, PUBLIC);
  mkdirSync(dirname(out.pathname), { recursive: true });
  await sharp(Buffer.from(svg), { density: Math.max(72, Math.ceil((72 * size) / 64)) })
    .resize(size, size)
    .png({ compressionLevel: 9, palette: true, quality: 100 })
    .toFile(out.pathname);
}

for (const f of ICON_FILES) await png(buildIconSvg(f.style, { size: f.size, scale: f.scale, rounded: f.rounded, mono: f.mono, transparent: f.transparent }), f.size, f.path);
for (const s of ICON_SVGS) {
  const out = new URL(s.path, PUBLIC);
  mkdirSync(dirname(out.pathname), { recursive: true });
  writeFileSync(out, `${s.svg()}\n`);
}
writeFileSync(new URL('favicon.svg', PUBLIC), favicon);
await png(favicon.replace('<svg ', '<svg width="32" height="32" '), 32, 'icons/favicon-32.png');
console.log(`Icons written to public/icons/ (${ICON_FILES.length} PNG, ${ICON_SVGS.length} SVG)`);
