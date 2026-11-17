#!/usr/bin/env node
/**
 * The version of Action Plan is written in ONE place: the "version" of src/package.json. Every
 * TypeScript module reads it from there (@plan/config → APP_VERSION, FORMAT_VERSION), the images are
 * tagged with it and the generated files carry a copy. This script keeps the copies in step:
 *
 *   node scripts/version.mjs check            lists every copy that differs (exit 1), and every
 *                                              old version left in the repository
 *   node scripts/version.mjs sync             writes the version of src/package.json into every copy
 *   node scripts/version.mjs set 0.9.0        changes src/package.json, then sync
 *
 * (npm run version:check / version:sync / version:set -- 0.9.0, from src/). After `set` or `sync`,
 * regenerate the files built from the code: `npm run schema` (JSON Schema, format manual) and
 * `npm run docs` (the prompt.docx of the examples); `sync --generate` runs both.
 *
 * Copies: the package.json of every workspace and of app/e2e, package-lock.json (the workspace
 * entries), the default image tag of compose.yml and stack.yml, the «format:» line of every YAML of
 * examples/, of the test fixtures and of the snippets of docs/format.md, the OpenAPI description and the
 * JSON Schema. Nothing else may contain a version:
 * code uses the constants, documents say «the version of the app».
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = dirname(SRC);
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const WORKSPACES = ['shared/config', 'shared/i18n', 'shared/core', 'backend', 'app'];
const PACKAGES = [...WORKSPACES, 'app/e2e'];
const COMPOSE = ['compose.yml', 'stack.yml'];
/** Folders whose YAML plans carry «format: <version>» */
const YAML_DIRS = [join(ROOT, 'examples'), join(SRC, 'shared/core/test/fixtures'), join(SRC, 'backend/test/fixtures'), join(SRC, 'app/test/fixtures')];
/** Text files scanned for old versions (relative to the root of the repository) */
const SCAN_ROOTS = ['README.md', 'LICENSE', 'example.env', '.env', '.gitignore', '.dockerignore', 'compose.yml', 'stack.yml', 'docs', 'examples', 'schema', 'assets', 's3', '.github', 'src'];
const SCAN_SKIP = new Set(['node_modules', 'dist', 'coverage', 'coverage-docker', 'out', '.git', 'reports', '.cache', '.vite']);
const SCAN_EXT = /\.(md|ya?ml|json|ts|tsx|mjs|js|cjs|css|html|sh|envsh|conf|template|env|txt|svg)$|(^|\/)(Dockerfile|\.dockerignore|\.gitignore)$/;
/** Files whose versions belong to other software (dependency ranges, lockfiles) */
const SCAN_IGNORE = /(^|\/)(package-lock\.json|package\.json)$/;

const read = (p) => readFileSync(p, 'utf8');
const json = (p) => JSON.parse(read(p));
const writeJson = (p, v) => writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);

export function currentVersion() {
  const v = json(join(SRC, 'package.json')).version;
  if (!SEMVER.test(String(v))) throw new Error(`src/package.json: "version" must be x.y.z (found ${v})`);
  return v;
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SCAN_SKIP.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const yamlFiles = () => YAML_DIRS.flatMap((d) => walk(d)).filter((p) => /\.ya?ml$/.test(p));

/** Every copy of the version, as [file, found, expected, fix] */
function copies(version) {
  const out = [];
  const add = (file, found, fix) => out.push({ file: relative(ROOT, file), found, expected: version, fix });
  for (const w of PACKAGES) {
    const p = join(SRC, w, 'package.json');
    if (!existsSync(p)) continue;
    const pkg = json(p);
    add(p, pkg.version, () => writeJson(p, { ...pkg, version }));
  }
  const lock = join(SRC, 'package-lock.json');
  if (existsSync(lock)) {
    const l = json(lock);
    const found = [l.version, l.packages?.['']?.version, ...WORKSPACES.map((w) => l.packages?.[w]?.version)];
    add(lock, found.every((v) => v === version) ? version : found.find((v) => v !== version), () => {
      l.version = version;
      if (l.packages?.['']) l.packages[''].version = version;
      for (const w of WORKSPACES) if (l.packages?.[w]) l.packages[w].version = version;
      writeJson(lock, l);
    });
  }
  const e2eLock = join(SRC, 'app/e2e/package-lock.json');
  if (existsSync(e2eLock)) {
    const l = json(e2eLock);
    const found = l.packages?.['']?.version ?? l.version;
    add(e2eLock, found === version && l.version === version ? version : found, () => {
      l.version = version;
      if (l.packages?.['']) l.packages[''].version = version;
      writeJson(e2eLock, l);
    });
  }
  for (const f of COMPOSE) {
    const p = join(ROOT, f);
    if (!existsSync(p)) continue;
    const t = read(p);
    const tags = [...t.matchAll(/\$\{IMAGE_TAG:-([^}]*)\}/g)].map((m) => m[1]);
    const bad = tags.find((v) => v !== version);
    add(p, bad ?? version, () => writeFileSync(p, t.replace(/\$\{IMAGE_TAG:-[^}]*\}/g, `\${IMAGE_TAG:-${version}}`)));
  }
  for (const p of yamlFiles()) {
    const t = read(p);
    const m = /^format:\s*["']?([^"'\s#]+)["']?\s*$/m.exec(t);
    if (!m) continue;
    add(p, m[1], () => writeFileSync(p, t.replace(/^format:\s*["']?[^"'\s#]+["']?\s*$/gm, `format: ${version}`)));
  }
  // The YAML snippets of the format manual start with «format: <version>», like the files themselves
  const manual = join(ROOT, 'docs', 'format.md');
  if (existsSync(manual)) {
    const t = read(manual);
    const found = [...t.matchAll(/^format:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    if (found.length) add(manual, found.find((v) => v !== version) ?? version, () => writeFileSync(manual, t.replace(/^format:\s*\S+\s*$/gm, `format: ${version}`)));
  }
  const openapi = join(SRC, 'backend', 'openapi', 'openapi.yaml');
  if (existsSync(openapi)) {
    const t = read(openapi);
    const found = [/^  version: (\S+)$/m.exec(t)?.[1], /format: \{ type: string, const: '([^']+)' \}/.exec(t)?.[1]];
    add(openapi, found.find((v) => v !== version) ?? version, () =>
      writeFileSync(openapi, t.replace(/^  version: \S+$/m, `  version: ${version}`).replace(/format: \{ type: string, const: '[^']+' \}/g, `format: { type: string, const: '${version}' }`)),
    );
  }
  const schema = join(ROOT, 'schema', 'tasks.schema.json');
  if (existsSync(schema)) {
    const s = json(schema);
    add(schema, s.properties?.format?.enum?.[0], null);
  }
  return out;
}

/** Old versions left in text files: x.y.z with the same major.minor and another patch, or an older minor */
function stale(version) {
  const [maj, min, pat] = version.split(/[.-]/).map(Number);
  const problems = [];
  const files = SCAN_ROOTS.flatMap((r) => {
    const p = join(ROOT, r);
    if (!existsSync(p)) return [];
    return statSync(p).isDirectory() ? walk(p) : [p];
  }).filter((p) => SCAN_EXT.test(relative(ROOT, p)) && !SCAN_IGNORE.test(relative(ROOT, p)));
  // «v1.2.3», «1.2.3», «format 1.2.3»… but not the version of another program («fflate ^0.8.3», «node:26.13.1»…);
  // the tags of the images of Action Plan («action-plan-e2e:1.2.3») are versions of the app
  const rx = /(?<![\w.^~:@/-])v?(\d+)\.(\d+)\.(\d+)(?![\w.-]*[\w])|(?<=action-plan-[a-z0-9-]+:)v?(\d+)\.(\d+)\.(\d+)(?![\w.-]*[\w])/g;
  // package.json files: only their descriptions (the rest are versions of dependencies)
  const packages = walk(SRC).filter((p) => /(^|\/)package\.json$/.test(p));
  for (const p of [...files, ...packages]) {
    let t;
    try {
      t = read(p);
      if (p.endsWith('package.json')) t = String(JSON.parse(t).description ?? '');
    } catch {
      continue;
    }
    const lines = t.split('\n');
    lines.forEach((line, i) => {
      for (const found of line.matchAll(rx)) {
        const m = found[1] === undefined ? [found[0], found[4], found[5], found[6]] : found;
        m.index = found.index;
        const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (a !== maj) continue;
        const older = b < min || (b === min && c < pat);
        const sameLine = b === min && c !== pat;
        if (!older && !sameLine) continue;
        // Only where it reads as a version of Action Plan (format, version, image tags, titles)
        const ctx = line.slice(Math.max(0, m.index - 40), m.index + m[0].length + 10);
        if (!/action[ -]plan|format|version|v\d|tag|release|\bimage|ap-|«|"|'|`/i.test(ctx)) continue;
        problems.push(`${relative(ROOT, p)}:${i + 1}: ${m[0]} (the version is ${version})`);
      }
    });
  }
  return problems;
}

function generate() {
  for (const script of ['schema', 'docs']) {
    console.log(`npm run ${script}`);
    const r = spawnSync('npm', ['run', script], { cwd: SRC, stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`npm run ${script} failed`);
  }
}

export function check() {
  const version = currentVersion();
  const problems = copies(version)
    .filter((c) => c.found !== c.expected)
    .map((c) => `${c.file}: ${c.found ?? '(none)'} instead of ${c.expected}${c.fix ? '' : ' (regenerate: npm run schema)'}`);
  return { version, problems: [...problems, ...stale(version)] };
}

function sync() {
  const version = currentVersion();
  let n = 0;
  for (const c of copies(version)) {
    if (c.found === c.expected || !c.fix) continue;
    c.fix();
    n++;
    console.log(`${c.file}: ${c.found} → ${version}`);
  }
  console.log(`${n} file(s) updated to ${version}`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'set') {
      if (!SEMVER.test(arg ?? '')) throw new Error('usage: version.mjs set <x.y.z>');
      const p = join(SRC, 'package.json');
      writeJson(p, { ...json(p), version: arg });
      sync();
      if (process.argv.includes('--generate')) generate();
      else console.log('Now regenerate the generated files: npm run schema && npm run docs');
    } else if (cmd === 'sync') {
      sync();
      if (process.argv.includes('--generate')) generate();
    } else if (cmd === 'check' || !cmd) {
      const { version, problems } = check();
      if (problems.length) {
        console.error(`Version ${version}: ${problems.length} problem(s)\n${problems.join('\n')}\nRun: npm run version:sync (and npm run schema && npm run docs)`);
        process.exitCode = 1;
      } else console.log(`Version ${version}: every copy agrees and no old version is left`);
    } else throw new Error(`unknown command ${cmd}: use check, sync or set <x.y.z>`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  }
}
