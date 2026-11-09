// Renders the link preview picture (public/og-image.jpg, 1200×630) from the first sign-in
// scene and the app mark. It carries no words, so the same picture serves every language.
// Development tool (needs sharp): node scripts/og-image.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const SIZE = { width: 1200, height: 630 };
const MARK = 260;
const QUALITY = 82;
const SOURCE = new URL('../public/login/lines-l.webp', import.meta.url);
const OUT = new URL('../public/og-image.jpg', import.meta.url);

/** The app mark on a soft glass disc (light colours, readable on the night scene) */
const mark = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${MARK}" height="${MARK}" viewBox="0 0 64 64">
  <defs><filter id="s" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="1.2" stdDeviation="1.6" flood-color="#000" flood-opacity="0.45"/></filter></defs>
  <rect width="64" height="64" rx="15" fill="#e6deff" filter="url(#s)"/>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="6">
    <path stroke="#5a4ab8" d="M18 13v25l14 14"/><path stroke="#00897b" d="M32 13v39"/><path stroke="#ef6c00" d="M46 13v25L32 52"/>
  </g>
  <circle fill="#2a1f5c" cx="32" cy="52" r="7"/>
</svg>`);

const base = await sharp(SOURCE.pathname).resize(SIZE.width, SIZE.height, { fit: 'cover', position: 'centre' }).toBuffer();
await sharp(base)
  .composite([{ input: mark, left: Math.round((SIZE.width - MARK) / 2), top: Math.round((SIZE.height - MARK) / 2) - 40 }])
  .jpeg({ quality: QUALITY, mozjpeg: true })
  .toFile(OUT.pathname);
console.log('og-image.jpg written');
