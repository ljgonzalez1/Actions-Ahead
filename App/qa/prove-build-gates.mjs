#!/usr/bin/env node
/**
 * Prove both production Dockerfiles reject a new failing test and a type error.
 * A clean baseline is mandatory: otherwise an unrelated pre-existing build error
 * could mask the injected Vitest failure and produce a false QA result.
 * Runs in disposable build contexts; never edits the caller's checkout.
 */
import { cpSync, mkdtempSync, mkdirSync, rmSync, appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const children = [
  '.dockerignore', '.gitignore', 'package.json', 'package-lock.json', 'tsconfig.base.json',
  'shared', 'api', 'web', 'gateway', 'storage', 'backup', 'docs', 'scripts', 'qa',
  'compose.yml', 'example.env', 'template.env', 'README.md',
  'data/examples', 'data/schema',
];
const skip = new Set(['node_modules', 'dist', 'coverage', '.git', '.env', 's3', 'reports', '.cache']);
const copy = (to) => {
  for (const path of children) {
    const dest = join(to, path);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(root, path), dest, {
      recursive: true,
      filter: (entry) => !skip.has(basename(entry)),
    });
  }
};

const scenarios = [
  {
    name: 'vitest',
    file: 'shared/core/test/v8.test.ts',
    inject: "\nit('QA_INJECTED_TEST_FAILURE', () => { throw Error('QA_INJECTED_TEST_FAILURE'); });\n",
    marker: /QA_INJECTED_TEST_FAILURE/,
  },
  {
    name: 'typecheck',
    file: 'shared/core/src/index.ts',
    inject: "\nconst __qaTypeFailure: number = 'QA_INJECTED_TYPE_FAILURE';\n",
    marker: /src\/index\.ts[^\n]*TS2322/,
  },
];

// Keep Docker output live, including the progress of slow BuildKit COPY/RUN layers.
// A bounded tail is retained only to verify that injected failures were reached.
const debugDocker = process.argv.includes('--debug') || process.env.QA_DOCKER_DEBUG === '1';
const MAX_TAIL = 48 * 1024;
const BUILD_TIMEOUT_MS = 30 * 60 * 1000;
const HEARTBEAT_MS = 5 * 1000;

async function dockerBuild(service, folder, target, scenario) {
  const name = `${service}/${scenario}`;
  const started = Date.now();
  const args = [
    ...(debugDocker ? ['--log-level', 'debug'] : []),
    'build', '--progress=plain', '--no-cache',
    '--build-arg', `AP_TEST_MAX_WORKERS=${Number(process.env.AP_TEST_MAX_WORKERS ?? 8)}`,
    '--file', `${service}/Dockerfile`, '--target', target, folder,
  ];
  console.log(`\n[qa-build] START ${name} (target=${target}, no-cache, plain progress, ${debugDocker ? 'Docker debug' : 'normal logs'})`);
  return await new Promise((resolve) => {
    let output = '';
    let childError;
    let timedOut = false;
    let finished = false;
    const tail = (chunk) => { output = (output + chunk.toString()).slice(-MAX_TAIL); };
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => { process.stdout.write(chunk); tail(chunk); });
    child.stderr.on('data', (chunk) => { process.stderr.write(chunk); tail(chunk); });
    const progress = setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      console.log(`[qa-build] ${name}: ${seconds}s elapsed; Docker build still running`);
    }, HEARTBEAT_MS);
    const deadline = setTimeout(() => {
      timedOut = true;
      console.error(`[qa-build] TIMEOUT ${name} after ${BUILD_TIMEOUT_MS / 60000} min`);
      child.kill('SIGTERM');
    }, BUILD_TIMEOUT_MS);
    const finish = (status) => {
      if (finished) return;
      finished = true;
      clearInterval(progress);
      clearTimeout(deadline);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const failed = timedOut || status !== 0 || childError;
      console.log(`[qa-build] ${failed ? 'FAIL' : 'PASS'} ${name} after ${seconds}s (exit=${status ?? 'none'}${timedOut ? ', timeout' : ''})`);
      resolve({ status: timedOut ? null : status, error: childError ?? (timedOut ? Error('Build timeout') : undefined), log: output });
    };
    child.on('error', (err) => { childError = err; finish(null); });
    child.on('close', finish);
  });
}

const results = [];
for (const service of ['api', 'web']) {
  const folder = mkdtempSync(join(tmpdir(), `ap-gate-${service}-`));
  try {
    console.log(`[qa-build] Preparing isolated build context for ${service}`);
    copy(folder);
    const baseline = await dockerBuild(service, folder, 'test', 'baseline');
    if (baseline.status !== 0) {
      console.error(`${service}: clean baseline failed (exit=${baseline.status}, error=${baseline.error?.message ?? 'none'}). Cannot prove an injected failure while the original tests fail.`);
      console.error(baseline.log.slice(-5_000));
      results.push({ service, scenario: 'baseline', passed: false });
      process.exitCode = 1;
      continue;
    }
    results.push({ service, scenario: 'baseline', passed: true });
    console.log(`${service}: clean test stage passed; checking negative mutations`);

    for (const scenario of scenarios) {
      const path = join(folder, scenario.file);
      // Only one mutation at a time; restore the file after each build.
      const original = readFileSync(path, 'utf8');
      let result;
      try {
        appendFileSync(path, scenario.inject);
        result = await dockerBuild(service, folder, 'target', scenario.name);
      } finally { writeFileSync(path, original); }
      const correctFailure = result.status !== 0 && scenario.marker.test(result.log);
      results.push({ service, scenario: scenario.name, passed: correctFailure });
      if (correctFailure) {
        console.log(`${service} / ${scenario.name}: injected failure blocks fresh final-image build`);
      } else {
        console.error(`${service} / ${scenario.name}: no demonstrated injected failure (exit=${result.status}, error=${result.error?.message ?? 'none'})`);
        console.error(result.log.slice(-5_000));
        process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(`${service}: mutation driver failure: ${error instanceof Error ? error.message : error}`);
    results.push({ service, scenario: 'driver', passed: false });
    process.exitCode = 1;
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
console.log(JSON.stringify({ results }, null, 2));
