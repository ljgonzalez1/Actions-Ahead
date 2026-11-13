#!/usr/bin/env node
/**
 * Proof that the production Dockerfiles refuse broken code (npm run qa:build-gates). In a
 * throw-away copy of the repository (the checkout is never changed):
 *   1. the clean «test» stage of src/backend/Dockerfile and of src/app/Dockerfile must pass (a
 *      failing baseline would hide what the mutations prove);
 *   2. then, one at a time, a lint error, a type error and a failing test are added to
 *      shared/core (built by both images) and the FINAL image is built: the build must fail, and
 *      its log must name the injected problem;
 *   3. src/gateway/Dockerfile must refuse a template that nginx -t rejects.
 * Prints a JSON summary; exit 1 when a gate let a broken build through. Behind a proxy that
 * inspects TLS, BUILD_CA_FILE=/path/to/ca.pem (as for docker compose build) is given to every
 * build as the secret «build_ca».
 *
 *   node qa/build-gates.mjs [--only=backend,app,gateway]
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const QA = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(dirname(QA));
const SKIP = new Set(['node_modules', 'dist', 'coverage', 'coverage-docker', '.git', '.vite', '.cache', 'out', 'reports']);
const SKIP_PATHS = new Set(['.env', 's3', 'src/qa/out']);

/** The mutations of shared/core: each one is a new file, removed after its build */
export const MUTATIONS = [
  { name: 'lint', file: 'src/shared/core/src/qa-gate-lint.ts', text: 'export function qaGate(): void {\n  debugger;\n}\n', marker: /no-debugger|debugger/ },
  { name: 'typecheck', file: 'src/shared/core/src/qa-gate-type.ts', text: "export const qaGate: number = 'QA_INJECTED_TYPE_FAILURE';\n", marker: /qa-gate-type\.ts[^\n]*TS2322|TS2322[^\n]*qa-gate-type/ },
  { name: 'test', file: 'src/shared/core/test/qa-gate.test.ts', text: "import { it } from 'vitest';\nit('QA_INJECTED_TEST_FAILURE', () => {\n  throw new Error('QA_INJECTED_TEST_FAILURE');\n});\n", marker: /QA_INJECTED_TEST_FAILURE/ },
];
export const TARGETS = {
  backend: { dockerfile: 'src/backend/Dockerfile', test: 'test', final: 'backend' },
  app: { dockerfile: 'src/app/Dockerfile', test: 'test', final: 'app' },
  gateway: { dockerfile: 'src/gateway/Dockerfile', test: 'test', final: 'gateway' },
};

export function parseArgs(argv) {
  let only = Object.keys(TARGETS);
  for (const a of argv) {
    if (a.startsWith('--only=')) only = a.slice('--only='.length).split(',').filter(Boolean);
    else throw new Error(`unknown option ${a} (use --only=backend,app,gateway)`);
  }
  for (const t of only) if (!TARGETS[t]) throw new Error(`unknown target «${t}»`);
  return { only };
}

/** Whether a path of the checkout goes into the throw-away copy */
export function copied(path, root = ROOT) {
  const rel = relative(root, path).replace(/\\/g, '/');
  if (rel === '') return true;
  return !SKIP_PATHS.has(rel) && !SKIP.has(basename(path));
}

/** BUILD_CA_FILE: the certificate authority of a proxy that inspects TLS, as the build secret «build_ca» */
export function caSecret(env = process.env) {
  const file = env.BUILD_CA_FILE?.trim();
  if (!file) return [];
  if (!existsSync(file)) throw new Error(`BUILD_CA_FILE=${file}: the file does not exist`);
  return ['--secret', `id=build_ca,src=${file}`];
}

function build(dir, target, dockerfile) {
  const args = ['build', '--progress=plain', ...caSecret(), '--file', join(dir, dockerfile), '--target', target, '--build-arg', `TEST_RUN_ID=gate-${randomBytes(4).toString('hex')}`, dir];
  const r = spawnSync('docker', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 3_600_000,
  });
  return { status: r.status, log: `${r.stdout ?? ''}\n${r.stderr ?? ''}`, error: r.error?.message };
}

const log = (m) => console.log(`[qa:build-gates] ${m}`);

function main() {
  const { only } = parseArgs(process.argv.slice(2));
  const dir = mkdtempSync(join(tmpdir(), 'ap-gates-'));
  const results = [];
  try {
    log(`copying the repository to ${dir}`);
    cpSync(ROOT, dir, { recursive: true, filter: (p) => copied(p) });
    for (const name of only) {
      const t = TARGETS[name];
      const baseline = build(dir, t.test, t.dockerfile);
      results.push({ image: name, check: 'baseline', passed: baseline.status === 0 });
      if (baseline.status !== 0) {
        console.error(`${name}: the clean «${t.test}» stage fails (exit ${baseline.status}${baseline.error ? `, ${baseline.error}` : ''}): the gates cannot be proven\n${baseline.log.slice(-6000)}`);
        continue;
      }
      log(`${name}: clean «${t.test}» stage passed`);
      const mutations =
        name === 'gateway'
          ? [{ name: 'nginx -t', file: 'src/gateway/default.conf.template', append: '\nqa_injected_invalid_directive on;\n', marker: /qa_injected_invalid_directive/ }]
          : MUTATIONS;
      for (const m of mutations) {
        const path = join(dir, m.file);
        let r;
        try {
          if (m.append) appendFileSync(path, m.append);
          else writeFileSync(path, m.text);
          r = build(dir, t.final, t.dockerfile);
        } finally {
          if (m.append) cpSync(join(ROOT, m.file), path);
          else rmSync(path, { force: true });
        }
        const blocked = r.status !== 0 && m.marker.test(r.log);
        results.push({ image: name, check: m.name, passed: blocked });
        if (blocked) log(`${name} / ${m.name}: the injected problem stops the build of the final image`);
        else console.error(`${name} / ${m.name}: NOT blocked (exit ${r.status}${r.error ? `, ${r.error}` : ''})\n${r.log.slice(-6000)}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ results }, null, 2));
  if (results.some((r) => !r.passed)) process.exitCode = 1;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) main();
