#!/usr/bin/env node
/**
 * Checks of the documentation (part of `npm run check`), without network access:
 *   · every relative link and image of every Markdown file of the repository points to a file or
 *     folder that exists, and every «#anchor» to a heading (GitHub's slugs) or an explicit
 *     <a id="…"> / <a name="…"> of the target file;
 *   · the README keeps its shape: the first line is «# Action Plan» (no emoji), every other heading
 *     starts with an emoji, the images it shows exist, it links the licence (LICENSE) and it says
 *     how many cores and how much memory the local checks need;
 *   · the reference of the settings in docs/environment.md is the one generated from example.env
 *     (scripts/env-reference.mjs, npm run docs:env).
 *
 *   node scripts/check-docs.mjs
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stale } from './env-reference.mjs';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = dirname(SRC);
const SKIP = new Set(['node_modules', '.git', 'dist', 'coverage', 'coverage-docker', 'out', '.vite', '.cache', 'reports']);
const DATA_DIRS = new Set([join(ROOT, 's3')]);

/** Every Markdown file of the repository */
export function markdownFiles(dir = ROOT) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (SKIP.has(name) || DATA_DIRS.has(p)) continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.md')) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** The text without fenced code blocks and, unless `keepInline`, inline code (links inside code are examples) */
export function prose(text, { keepInline = false } = {}) {
  const lines = text.split('\n');
  let fence = null;
  return lines
    .map((line) => {
      const m = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fence) {
        if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
        return '';
      }
      if (m) {
        fence = m[1];
        return '';
      }
      return keepInline ? line : line.replace(/(`+)(?:(?!\1).)+\1/g, '');
    })
    .join('\n');
}

/**
 * GitHub's slug of a heading (github-slugger): lower case; every character that is not a letter, a
 * mark, a number, «_», «-» or a space is removed; spaces become «-».
 */
export function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

/** The anchors of a Markdown text: its headings (with GitHub's «-1», «-2» for repeats) and explicit ids */
export function anchors(text) {
  const out = new Set();
  const seen = new Map();
  // Headings keep their inline code: GitHub's slug keeps its text (only the backticks go)
  for (const line of prose(text, { keepInline: true }).split('\n')) {
    const h = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      const plain = h[1]
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<[^>]+>/g, '');
      const base = slug(plain);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      out.add(n ? `${base}-${n}` : base);
    }
    for (const m of line.matchAll(/<a\s+[^>]*(?:id|name)="([^"]+)"/gi)) out.add(m[1]);
  }
  return out;
}

/** Links and images of a Markdown text: Markdown syntax, reference definitions and HTML src/href */
export function links(text) {
  const out = [];
  prose(text)
    .split('\n')
    .forEach((line, i) => {
      for (const m of line.matchAll(/!?\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.push({ line: i + 1, target: m[1], image: m[0].startsWith('!') });
      const def = /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+"[^"]*")?\s*$/.exec(line);
      if (def) out.push({ line: i + 1, target: def[1], image: false });
      for (const m of line.matchAll(/<(img|source)\s[^>]*?(?:src|srcset)="([^"]+)"/gi)) {
        for (const part of m[2].split(',')) out.push({ line: i + 1, target: part.trim().split(/\s+/)[0], image: true });
      }
      for (const m of line.matchAll(/<a\s[^>]*?href="([^"]+)"/gi)) out.push({ line: i + 1, target: m[1], image: false });
    });
  return out;
}

const external = (t) => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(t);

/** Problems of the links of one file, as «line: message» */
export function linkProblems(file, text, { root = ROOT, read = (p) => readFileSync(p, 'utf8') } = {}) {
  const problems = [];
  const cache = new Map();
  const anchorsOf = (p) => {
    if (!cache.has(p)) cache.set(p, anchors(p === file ? text : read(p)));
    return cache.get(p);
  };
  for (const { line, target, image } of links(text)) {
    if (external(target)) continue;
    const [rawPath, rawHash] = target.split('#', 2);
    let path;
    try {
      path = decodeURIComponent(rawPath ?? '');
    } catch {
      problems.push(`${line}: link «${target}» is not valid URL encoding`);
      continue;
    }
    // «/x» is the root of the repository on GitHub
    const abs = path === '' ? file : path.startsWith('/') ? join(root, path) : resolve(dirname(file), path);
    if (!abs.startsWith(root + sep) && abs !== root) {
      problems.push(`${line}: «${target}» points outside the repository`);
      continue;
    }
    if (abs !== file && !existsSync(abs)) {
      problems.push(`${line}: ${image ? 'image' : 'link'} «${target}» → ${relative(root, abs) || '.'} does not exist`);
      continue;
    }
    if (rawHash !== undefined && rawHash !== '' && (abs === file || abs.endsWith('.md'))) {
      let hash;
      try {
        hash = decodeURIComponent(rawHash);
      } catch {
        hash = rawHash;
      }
      if (!anchorsOf(abs).has(hash)) problems.push(`${line}: anchor «#${hash}» does not exist in ${relative(root, abs)}`);
    }
  }
  return problems;
}

const EMOJI_START = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]️?⃣)/u;

/** The shape the README must keep */
export function readmeProblems(text) {
  const problems = [];
  const lines = text.split('\n');
  if (lines[0] !== '# Action Plan') problems.push(`1: the first line must be «# Action Plan» (found «${lines[0]}»)`);
  const body = prose(text).split('\n');
  body.forEach((line, i) => {
    const h = /^(#{1,6})\s+(.+)$/.exec(line);
    if (!h || i === 0) return;
    if (h[1] === '#') problems.push(`${i + 1}: only the first line may be a level-1 heading`);
    else if (!EMOJI_START.test(h[2].trim())) problems.push(`${i + 1}: heading «${h[2].trim()}» must start with an emoji`);
  });
  if (!links(text).some((l) => /(^|\/)LICENSE$/.test(l.target))) problems.push('the README must link the licence (/LICENSE)');
  if (!/\b2\s+(?:CPU\s+)?cores\b/i.test(text) || !/\b4\s*GB\b/i.test(text)) problems.push('the README must say that the local checks need at least 2 cores and 4 GB of memory');
  return problems;
}

export function check({ root = ROOT } = {}) {
  const problems = [];
  for (const f of markdownFiles(root)) {
    const text = readFileSync(f, 'utf8');
    for (const p of linkProblems(f, text, { root })) problems.push(`${relative(root, f)}:${p}`);
  }
  const readme = join(root, 'README.md');
  if (existsSync(readme)) for (const p of readmeProblems(readFileSync(readme, 'utf8'))) problems.push(`README.md:${p}`);
  const reference = stale({ guide: join(root, 'docs', 'environment.md'), example: join(root, 'example.env') });
  if (reference) problems.push(`docs/environment.md: ${reference}`);
  return problems;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const problems = check();
  if (problems.length) {
    console.error(`check-docs: ${problems.length} problem(s)\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else console.log(`check-docs: ${markdownFiles().length} Markdown file(s): every link, anchor and image resolves; README shape and settings reference up to date`);
}
