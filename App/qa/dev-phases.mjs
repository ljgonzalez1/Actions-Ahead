#!/usr/bin/env node
/** Complete disposable dev QA including the browser; never calls Docker within the container. */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execPhase } from './exec-phase.mjs';
import { fileURLToPath } from 'node:url';
const phases = [
  { name: 'typecheck', args: ['run', 'typecheck'] },
  { name: 'test:dev', args: ['run', 'test:dev'], file: 'reports/dev-tests-summary.json' },
  { name: 'coverage:dev', args: ['run', 'coverage:dev'], file: 'reports/coverage-summary.json' },
  { name: 'coverage:evidence', args: ['run', 'qa:dev:coverage:evidence'], file: 'reports/coverage-evidence.json' },
  { name: 'build:web', args: ['run', 'build', '-w', 'web'], production: true },
  { name: 'docker:integration', args: ['run', 'qa:dev:docker:integration'], test: true },
  { name: 'docker:browser', args: ['run', 'qa:dev:docker:browser'], test: true, file: 'reports/coverage-browser.json' },
];
const report = { schema: 1, status: 'running', phases: [] };
try {
  for (const phase of phases) {
    console.log(`\n[dev-qa] ${phase.name}`);
    const result = await execPhase('npm', phase.args, { test: phase.test, env: {
      ...process.env, ...(phase.production ? { NODE_ENV: 'production' } : {}),
    } });
    const entry = { name: phase.name, ...result };
    if (result.passed && phase.file) {
      try {
        const detail = JSON.parse(readFileSync(phase.file, 'utf8'));
        if (detail.status === 'failed' || (phase.name === 'test:dev' && detail.status !== 'passed') ||
            (phase.name === 'coverage:dev' && detail.status !== 'passed') ||
            (phase.name === 'docker:browser' && (detail.status !== 'passed' || detail.views?.length < 4))) {
          throw Error('Incomplete or failed report');
        }
        entry.report = phase.file;
      } catch (error) { entry.passed = false; entry.error = `Invalid ${phase.file}: ${error.message}`; }
    }
    report.phases.push(entry);
    if (!entry.passed) throw Error(`${phase.name} failed: ${entry.error ?? 'exit ' + entry.code}`);
  }
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = error.message; process.exitCode = 1;
} finally {
  mkdirSync('reports', { recursive: true });
  writeFileSync('reports/qa-dev-phase-summary.json', JSON.stringify(report, null, 2) + '\n');
  console.log(`\nDEV QA PHASES: ${report.status} (${report.phases.filter((x) => x.passed).length}/${phases.length})`);
}

if (report.status === 'passed') {
  const finished = await execPhase(process.execPath, [fileURLToPath(new URL('./summary-final.mjs', import.meta.url))]);
  if (!finished.passed) {
    report.status = 'failed'; report.error = 'Final coverage and browser evidence did not validate';
    writeFileSync('reports/qa-dev-phase-summary.json', JSON.stringify(report, null, 2) + '\n');
    process.exitCode = 1;
  }
}
