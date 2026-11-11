#!/usr/bin/env node
/**
 * Deliberately introduces one failing test and one TypeScript error in an isolated copy.
 * For each production Dockerfile, builds with --no-cache and proves the expected failure.
 * Must never modify the source checkout or claim success from an unrelated Docker failure.
 * Requires Docker/BuildKit; this test is expensive and opt-in.
 */
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const children = ['package.json', 'package-lock.json', 'tsconfig.base.json', 'shared', 'api', 'web', 'gateway', 'backup', 'docs', 'scripts', 'qa', 'compose.yml', 'example.env', 'template.env', 'README.md', 'data/examples', 'data/schema'];
const skip = new Set(['node_modules', 'dist', 'coverage', '.git', '.env', 's3', 'reports', '.cache']);
const copy = (to) => {
  for (const path of children) {
    const dest = join(to, path);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(root, path), dest, { recursive: true, filter: (p) => !skip.has(basename(p)) });
  }
};
const scenarios = [
  { name: 'vitest', file: 'shared/core/test/v8.test.ts', inject: "\nit('QA_INJECTED_TEST_FAILURE', () => { throw Error('QA_INJECTED_TEST_FAILURE'); });\n", marker: /QA_INJECTED_TEST_FAILURE/ },
  { name: 'typecheck', file: 'shared/core/src/index.ts', inject: "\nconst __qaTypeFailure: number = 'QA_INJECTED_TYPE_FAILURE';\n", marker: /src\/index\.ts.*TS2322/ },
];
const results = [];
for (const service of ['api', 'web']) {
  for (const scenario of scenarios) {
    const folder = mkdtempSync(join(tmpdir(), `ap-gate-${service}-${scenario.name}-`));
    try {
      copy(folder);
      appendFileSync(join(folder, scenario.file), scenario.inject);
      const result = spawnSync('docker', ['build', '--progress=plain', '--no-cache', '--file', `${service}/Dockerfile`, '--target', 'app', folder], { encoding: 'utf8', maxBuffer: 15 * 1024 * 1024, timeout: 900_000 });
      const log = result.stdout + '\n' + result.stderr;
      const correctFailure = result.status !== 0 && scenario.marker.test(log);
      if (!correctFailure) {
        console.error(`${service} / ${scenario.name}: no demonstrated injected failure (exit=${result.status}, error=${result.error?.message ?? 'none'})`);
        console.error(log.slice(-3000));
        process.exitCode = 1;
      } else console.log(`${service} / ${scenario.name}: injected failure blocks fresh Docker build`);
      results.push({ service, scenario: scenario.name, correctFailure });
    } finally { rmSync(folder, { recursive: true, force: true }); }
  }
}
console.log(JSON.stringify({ results }, null, 2));
