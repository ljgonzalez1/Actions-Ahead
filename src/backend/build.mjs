// Bundles the API into dist/:
//   server.mjs          the server and its commands (migrate, check, docs, db:*)
//   thumbs.worker.mjs   the worker thread that reads documents and draws their thumbnails
//   fonts/              the fonts used to draw thumbnails of Markdown and text files
//   ipv4-country.csv.gz IPv4 → country table (to suggest a language before sign-in)
//   package.json        the packages kept outside the bundle, at the versions it was tested with
// Native or data-heavy packages stay outside the bundle and are installed next to it by the
// image: sharp (images), @napi-rs/canvas (drawing) and pdfjs-dist (PDF reading, with its fonts).
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip, constants as zlib } from 'node:zlib';
import { build } from 'esbuild';
import { writeRuntimeLock } from '../scripts/runtime-lock.mjs';

// The version of the application: src/package.json (the one place where it is written)
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/fonts', { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  // pg-native is optional and unused; the others have native binaries or data files
  external: ['pg-native', 'sharp', '@napi-rs/canvas', 'pdfjs-dist', 'pdfjs-dist/*'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
};

await build({ ...common, entryPoints: ['src/index.ts'], outfile: 'dist/server.mjs' });
await build({ ...common, entryPoints: ['src/services/attachments/worker.ts'], outfile: 'dist/thumbs.worker.mjs' });

// Fonts for text thumbnails: Latin (Roboto Flex) and Devanagari (Noto Sans, for Hindi)
const require = createRequire(import.meta.url);
const fontFiles = (pkg, keep) => {
  try {
    const dir = join(dirname(require.resolve(`${pkg}/package.json`)), 'files');
    return readdirSync(dir)
      .filter((f) => keep.test(f))
      .map((f) => join(dir, f));
  } catch {
    return [];
  }
};
const fonts = [
  ...fontFiles('@fontsource-variable/roboto-flex', /^roboto-flex-(latin|latin-ext|greek|cyrillic|vietnamese)-full-normal\.woff2$/),
  ...fontFiles('@fontsource/noto-sans-devanagari', /^noto-sans-devanagari-devanagari-(400|700)-normal\.woff2$/),
];
for (const f of fonts) copyFileSync(f, join('dist/fonts', f.split(/[\\/]/).pop()));
if (!fonts.length) throw new Error('No fonts found for the thumbnails (install the dev dependencies)');
console.log(`dist/fonts: ${fonts.length} files`);

// IPv4 ranges → country (CC0, ip-location-db): «first,last,country» with numeric addresses
let csv = null;
try {
  const dir = dirname(require.resolve('@ip-location-db/geo-whois-asn-country/package.json'));
  const name = readdirSync(dir).find((f) => f.endsWith('ipv4-num.csv'));
  if (name) csv = join(dir, name);
} catch {
  /* optional */
}
if (csv && existsSync(csv)) {
  await pipeline(createReadStream(csv), createGzip({ level: zlib.Z_BEST_COMPRESSION }), createWriteStream('dist/ipv4-country.csv.gz'));
  console.log('dist/ipv4-country.csv.gz written');
} else console.log('IPv4 country data not found: the server will rely on proxy headers only');

// The packages kept outside the bundle, at the exact versions the bundle was built and tested
// with: the image installs them next to server.mjs (npm install --omit=dev in dist/)
const RUNTIME_PACKAGES = ['sharp', '@napi-rs/canvas', 'pdfjs-dist'];
function installedVersion(pkg) {
  for (const base of require.resolve.paths(pkg) ?? []) {
    const file = join(base, pkg, 'package.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).version;
  }
  throw new Error(`${pkg} is not installed`);
}
const runtime = Object.fromEntries(RUNTIME_PACKAGES.map((p) => [p, installedVersion(p)]));
writeFileSync('dist/package.json', `${JSON.stringify({ name: 'action-plan-api-runtime', version, private: true, type: 'module', dependencies: runtime }, null, 2)}\n`);
console.log(`dist/package.json: ${Object.entries(runtime).map(([k, v]) => `${k}@${v}`).join(', ')}`);
rmSync('.runtime-lock', { recursive: true, force: true });
mkdirSync('.runtime-lock', { recursive: true });
console.log(`.runtime-lock/package-lock.json: ${writeRuntimeLock('../package-lock.json', 'dist/package.json', '.runtime-lock/package-lock.json')} tested packages pinned`);
