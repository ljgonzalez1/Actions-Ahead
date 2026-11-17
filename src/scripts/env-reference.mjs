#!/usr/bin/env node
/**
 * The reference of the settings in docs/environment.md, generated from example.env (the one place
 * where every setting is documented), between the markers
 *   <!-- env-reference:start --> … <!-- env-reference:end -->
 * One table per section of example.env: the variable, its default (or REQUIRED), who reads it and
 * the first sentence of its documentation. `npm run check` (check-docs.mjs) fails when the
 * generated part is not up to date.
 *
 *   node scripts/env-reference.mjs          rewrite the reference (npm run docs:env)
 *   node scripts/env-reference.mjs --check  exit 1 when it differs from example.env
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const EXAMPLE = join(ROOT, 'example.env');
export const GUIDE = join(ROOT, 'docs', 'environment.md');
export const START = '<!-- env-reference:start -->';
export const END = '<!-- env-reference:end -->';

/** The documented settings of an example.env text, in order, grouped by section */
export function parse(text) {
  const sections = [];
  let section = null;
  let block = null;
  const close = () => {
    if (block && section) section.settings.push(block);
    block = null;
  };
  for (const line of text.split('\n')) {
    const title = /^### ---- (.+?) -*\s*$/.exec(line);
    if (title) {
      close();
      section = { title: title[1].replace(/\s*\(REQ_[^)]*\)\s*$/, ''), settings: [] };
      sections.push(section);
      continue;
    }
    if (/^### =+/.test(line)) {
      // The variants and the internal variables close the documented settings
      close();
      if (sections.length) section = null;
      continue;
    }
    if (!section) continue;
    const head = /^## ([A-Z][A-Z0-9_]*): (.*)$/.exec(line);
    if (head) {
      close();
      block = { name: head[1], text: head[2], readBy: '', fallback: '', open: 'text' };
      continue;
    }
    if (!block) continue;
    const doc = /^## ?(.*)$/.exec(line);
    if (doc) {
      const body = doc[1];
      if (body.startsWith('Read by: ')) block.readBy = body.slice('Read by: '.length);
      else if (/^REQUIRED\b/.test(body)) block.fallback = 'REQUIRED';
      else if (body.startsWith('Default: ')) block.fallback = body.slice('Default: '.length);
      else if (/^(Examples|Values):/.test(body) || /^\s{3,}/.test(body)) block.open = '';
      else if (block.open === 'text' && !block.readBy && !block.fallback) block.text += ` ${body.trim()}`;
      continue;
    }
    const setting = /^(?:# )?([A-Z][A-Z0-9_]*)=/.exec(line);
    if (setting && setting[1] === block.name) close();
  }
  close();
  return sections.filter((s) => s.settings.length);
}

/** The first sentence of a text (a period followed by a space and a capital, or the whole text) */
export function firstSentence(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.:;])\s+(?=[A-Z«(])/.exec(t);
  const s = (m ? m[1] : t).replace(/[:;]$/, '.');
  return s.length > 220 ? `${s.slice(0, 217).trimEnd()}…` : s;
}

const cell = (s) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

/** The Markdown of the reference */
export function render(sections) {
  const out = [
    START,
    '<!-- Generated from example.env by «npm run docs:env» (src/scripts/env-reference.mjs): do not edit by hand. -->',
    '',
  ];
  for (const s of sections) {
    out.push(`### ${s.title}`, '', '| Variable | Default | Read by | What it does |', '|---|---|---|---|');
    for (const v of s.settings) out.push(`| \`${v.name}\` | ${cell(v.fallback || '—')} | ${cell(v.readBy || '—')} | ${cell(firstSentence(v.text))} |`);
    out.push('');
  }
  out.push(END);
  return out.join('\n');
}

/** The guide with its reference replaced (throws when the markers are missing) */
export function update(guide, example) {
  const a = guide.indexOf(START);
  const b = guide.indexOf(END);
  if (a < 0 || b < a) throw new Error(`docs/environment.md needs the markers ${START} and ${END}`);
  return `${guide.slice(0, a)}${render(parse(example))}${guide.slice(b + END.length)}`;
}

/** null when the reference of docs/environment.md is up to date, otherwise the problem */
export function stale({ guide = GUIDE, example = EXAMPLE } = {}) {
  if (!existsSync(guide) || !existsSync(example)) return null;
  const text = readFileSync(guide, 'utf8');
  try {
    return update(text, readFileSync(example, 'utf8')) === text ? null : 'the reference of the settings is not up to date: run npm run docs:env';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  if (process.argv.includes('--check')) {
    const problem = stale();
    if (problem) {
      console.error(`env-reference: ${problem}`);
      process.exitCode = 1;
    } else console.log('env-reference: docs/environment.md matches example.env');
  } else {
    const next = update(readFileSync(GUIDE, 'utf8'), readFileSync(EXAMPLE, 'utf8'));
    writeFileSync(GUIDE, next);
    const n = parse(readFileSync(EXAMPLE, 'utf8')).reduce((a, s) => a + s.settings.length, 0);
    console.log(`env-reference: ${n} settings written to docs/environment.md`);
  }
}
