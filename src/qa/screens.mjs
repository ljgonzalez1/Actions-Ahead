#!/usr/bin/env node
/**
 * The last step of npm run screenshots: turns the PNG screenshots of the browser tests
 * (app/e2e/screens) into WebP with sharp. Runs in the Node.js container of the Docker QA, where the
 * dependencies of the work volume were installed for its C library.
 *
 *   node qa/screens.mjs <folder>        (every <view>-<device>-<theme>.png of the folder)
 */
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** <view>-<device>-<theme>.png, as public/screens names them */
export const SCREEN_FILE = /^(diagram|kanban|calendar|list)-(desktop|mobile)-(light|dark)\.png$/;

export async function convert(dir, { quality = 78 } = {}) {
  const sharp = createRequire(join(process.cwd(), 'package.json'))('sharp');
  const files = readdirSync(dir).filter((f) => SCREEN_FILE.test(f));
  for (const f of files) {
    const out = join(dir, f.replace(/\.png$/, '.webp'));
    const info = await sharp(join(dir, f)).webp({ quality, effort: 5, smartSubsample: true }).toFile(out);
    console.log(`[qa:screens] ${f} → ${info.width}×${info.height}, ${Math.round(info.size / 1024)} KiB`);
  }
  return files.length;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isMain) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node qa/screens.mjs <folder>');
    process.exit(2);
  }
  const n = await convert(dir);
  if (n !== 16) {
    console.error(`[qa:screens] expected 16 screenshots (4 views × 2 devices × 2 themes), found ${n}`);
    process.exitCode = 1;
  }
}
