#!/usr/bin/env node
/** Every ordinary dev family and Vitest workspace, independently reported. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { execPhase } from './exec-phase.mjs';
const suites = [
  'test:dev:acceptance', 'test:dev:docker:contracts', 'test:dev:smtp', 'test:dev:avatar',
  'test:dev:metrics', 'test:dev:domain', 'test:dev:groups',
  'test:dev:editor', 'test:dev:backup',
  ...['config', 'core', 'i18n', 'api', 'web'].map((workspace) => `test:dev:${workspace}`),
];
export const DEV_TEST_SUITES = suites;
const summary = { schema: 1, status: 'running', suites: [], checks: [], totals: { tests: 0, passed: 0, failed: 0, skipped: 0 } };
try {
  for (const name of suites) {
    console.log(`\n[dev-tests] ${name}`);
    const result = await execPhase('npm', ['run', name], { test: true });
    summary.suites.push({ name, ...result });
    for (const key of ['tests', 'passed', 'failed', 'skipped']) summary.totals[key] += result.tests?.[key] ?? 0;
    if (!result.passed) throw Error(`${name} failed: ${result.error ?? 'exit ' + result.code}`);
  }
  const docs = await execPhase('npm', ['run', 'check:docs']);
  summary.checks.push({ name: 'check:docs', ...docs });
  if (!docs.passed) throw Error('check:docs failed');
  summary.status = 'passed';
} catch (error) {
  summary.status = 'failed';
  summary.error = error.message;
  process.exitCode = 1;
} finally {
  mkdirSync('reports', { recursive: true });
  writeFileSync('reports/dev-tests-summary.json', JSON.stringify(summary, null, 2) + '\n');
  console.log(`\nDEV TEST SUMMARY: ${summary.status}; suites=${summary.suites.length}/${suites.length}; tests=${summary.totals.tests}, passed=${summary.totals.passed}, failed=${summary.totals.failed}, skipped=${summary.totals.skipped}`);
}
