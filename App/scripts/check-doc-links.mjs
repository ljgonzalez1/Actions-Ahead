import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const excluded = new Set(['.git', 'node_modules', 'dist', 'coverage', '.cache', '.vite']);
const markdownFiles = [];

function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && !excluded.has(entry.name)) walk(join(directory, entry.name));
    else if (entry.isFile() && extname(entry.name) === '.md') markdownFiles.push(join(directory, entry.name));
  }
}

const failures = [];
function checkPath(document, target) {
  if (!target || target.startsWith('#') || /^[a-z][a-z\d+.-]*:/i.test(target)) return;
  const path = target.split(/[?#]/, 1)[0];
  if (!path) return;
  let decoded;
  try { decoded = decodeURIComponent(path); }
  catch { failures.push(`${document}: malformed link: ${target}`); return; }
  if (!existsSync(resolve(dirname(document), decoded))) failures.push(`${document}: missing local file or directory: ${target}`);
}

walk(root);
for (const document of markdownFiles) {
  const content = readFileSync(document, 'utf8');
  // File links, excluding remote URLs and in-page anchors.
  for (const match of content.matchAll(/!?\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    const raw = match[1].trim();
    const target = raw.startsWith('<') ? raw.slice(1, raw.indexOf('>')) : raw.split(/\s+["']/)[0];
    checkPath(document, target);
  }
  if (document !== join(root, 'README.md')) continue;
  // The root README also uses code spans to refer to concrete repository files.
  // Ignore runtime .env, examples with placeholders, and illustrative YAML names.
  for (const match of content.matchAll(/`([^`\n]+)`/g)) {
    const target = match[1];
    if (target === '.env' || /[<>*{}$\s]/.test(target)) continue;
    if (/^(?:[\w.-]+\/(?:[\w.-]+\/)*[\w.-]+\.(?:md|env|ya?ml|json|conf)|[\w.-]+\.(?:md|env))$/.test(target)) checkPath(document, target);
  }
}

if (failures.length) {
  for (const failure of failures) console.error(failure.replaceAll(root, ''));
  process.exitCode = 1;
} else {
  console.log(`Documentation links OK (${markdownFiles.length} Markdown files checked).`);
}
