#!/usr/bin/env node
/**
 * Prove both production Dockerfiles reject a new failing test and a type error.
 * A clean baseline is mandatory: otherwise an unrelated pre-existing build error
 * could mask the injected Vitest failure and produce a false QA result.
 * Runs in disposable build contexts; never edits the caller's checkout.
 */
import { cpSync, mkdtempSync, mkdirSync, rmSync, appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const children = [
  '.dockerignore', 'package.json', 'package-lock.json', 'tsconfig.base.json',
  'shared', 'api', 'web', 'gateway', 'backup', 'docs', 'scripts', 'qa',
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

function dockerBuild(service, folder, target) {
  const result = spawnSync('docker', [
    'build', '--progress=plain', '--no-cache', '--build-arg', `AP_TEST_MAX_WORKERS=${Number(process.env.AP_TEST_MAX_WORKERS ?? 8)}`, 
    '--file', `${service}/Dockerfile`, '--target', target, folder,
  ], {
    encoding: 'utf8', maxBuffer: 30 * 1024 * 1024, timeout: 1_800_000,
  });
  return { status: result.status, error: result.error, log: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
}

const results = [];
for (const service of ['api', 'web']) {
  const folder = mkdtempSync(join(tmpdir(), `ap-gate-${service}-`));
  try {
    copy(folder);
    const baseline = dockerBuild(service, folder, 'test');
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
        result = dockerBuild(service, folder, 'app');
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
