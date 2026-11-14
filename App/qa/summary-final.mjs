#!/usr/bin/env node
/** Final report is a contract: missing suites, screenshots or counts are failures. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pngDimensions } from './browser-observability.mjs';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
export function validateFinal(root = 'reports') {
  const phases = read(join(root, 'qa-dev-phase-summary.json'));
  const tests = read(join(root, 'dev-tests-summary.json'));
  const coverage = read(join(root, 'coverage-summary.json'));
  const evidence = read(join(root, 'coverage-evidence.json'));
  const browser = read(join(root, 'coverage-browser.json'));
  const phaseNames = ['typecheck', 'test:dev', 'coverage:dev', 'coverage:evidence', 'build:web', 'docker:integration', 'docker:browser'];
  if (phases.status !== 'passed' || phases.phases?.length !== phaseNames.length ||
      phases.phases.some((item, i) => item.name !== phaseNames[i] || !item.passed))
    throw Error('Development QA phases are missing or failed');
  const testNames = [
    'test:dev:acceptance','test:dev:docker:contracts','test:dev:smtp','test:dev:avatar','test:dev:metrics',
    'test:dev:domain','test:dev:groups','test:dev:editor','test:dev:backup',
    'test:dev:config','test:dev:core','test:dev:i18n','test:dev:api','test:dev:web',
  ];
  if (tests.status !== 'passed' || tests.suites?.length !== testNames.length ||
      tests.suites.some((x, i) => x.name !== testNames[i] || !x.passed || !x.tests?.tests || !x.tests?.passed))
    throw Error('A required development test suite is missing, empty or failed');
  if (tests.checks?.length !== 1 || tests.checks[0]?.name !== 'check:docs' || !tests.checks[0]?.passed)
    throw Error('Mandatory documentation check missing or failed');
  const totals = { tests: 0, passed: 0, failed: 0, skipped: 0 };
  for (const suite of tests.suites) for (const key of Object.keys(totals)) totals[key] += suite.tests[key];
  if (totals.tests !== totals.passed + totals.failed + totals.skipped || totals.failed ||
      Object.keys(totals).some((key) => totals[key] !== tests.totals?.[key]))
    throw Error('Development test count mismatch');
  const measured = ['shared/config','shared/core','shared/i18n','api','web'];
  const sum = Object.fromEntries(['lines','statements','functions','branches'].map(x => [x,{total:0,covered:0}]));
  if (coverage.status !== 'passed') throw Error('Coverage phase was not measured successfully');
  for (const ws of measured) {
    const proof = evidence.workspaces?.[ws];
    const floors = evidence.thresholds?.[ws];
    if (!proof?.total || !Array.isArray(proof.below) || proof.below.length || !floors)
      throw Error(`Missing or failing coverage-evidence workspace ${ws}`);
    for (const kind of Object.keys(sum)) {
      const metric = coverage.workspaces?.[ws]?.[kind];
      const verified = proof.total[kind];
      if (!Number.isInteger(metric?.total) || metric.total <= 0 || !Number.isInteger(metric?.covered) ||
          metric.covered < 0 || metric.covered > metric.total || !Number.isFinite(metric.pct) ||
          Math.abs(metric.pct - metric.covered / metric.total * 100) > 0.02 ||
          verified?.total !== metric.total || verified?.covered !== metric.covered ||
          !Number.isFinite(verified?.pct) || Math.abs(verified.pct - metric.pct) > 0.02)
        throw Error(`Invalid or inconsistent ${ws} ${kind} coverage`);
      sum[kind].total += metric.total;
      sum[kind].covered += metric.covered;
    }
    for (const kind of ['lines', 'functions', 'branches']) {
      if (!Number.isFinite(floors[kind]) || floors[kind] <= 0 || floors[kind] > 100 ||
          coverage.workspaces[ws][kind].pct < floors[kind])
        throw Error(`Unmet coverage floor for ${ws} ${kind}`);
    }
  }
  for (const kind of Object.keys(sum)) {
    const stated = coverage.total?.[kind];
    if (stated?.total !== sum[kind].total || stated?.covered !== sum[kind].covered ||
        Math.abs(stated?.pct - sum[kind].covered / sum[kind].total * 100) > 0.02)
      throw Error(`Incorrect weighted coverage total for ${kind}`);
  }
  const integration = phases.phases.filter(x => x.name.startsWith('docker:'));
  const integrationTotals = { tests: 0, passed: 0, failed: 0, skipped: 0 };
  for (const phase of integration) {
    if (!phase.tests || !phase.tests.tests || !phase.tests.passed || phase.tests.failed ||
        phase.tests.tests !== phase.tests.passed + phase.tests.failed + phase.tests.skipped)
      throw Error(`Missing or contradictory test summary in ${phase.name}`);
    for (const key of Object.keys(integrationTotals)) integrationTotals[key] += phase.tests[key];
  }
  if (browser.status !== 'passed' || !browser.coverage?.executed || !browser.coverage?.total ||
      browser.coverage.executed > browser.coverage.total ||
      !Number.isFinite(browser.coverage.pct) ||
      Math.abs(browser.coverage.pct - browser.coverage.executed / browser.coverage.total * 100) > 0.02 ||
      browser.console?.unhandledExceptions)
    throw Error('Missing or invalid measured Chromium coverage');
  // A status flag alone cannot prove the browser console was inspected. Verify
  // the measured counters and retained, sanitized sample before accepting QA.
  const counts = browser.console?.counts;
  const recent = browser.console?.recent;
  const consoleKinds = ['severe', 'warning', 'info', 'other'];
  if (!counts || !Number.isSafeInteger(counts.total) || counts.total < 0 ||
      !consoleKinds.every(kind => Number.isSafeInteger(counts[kind]) && counts[kind] >= 0) ||
      counts.total !== consoleKinds.reduce((sum, kind) => sum + counts[kind], 0) ||
      !Number.isSafeInteger(browser.console?.unhandledExceptions) ||
      !Array.isArray(recent) || recent.length > 50 || recent.length > counts.total ||
      recent.some(item => !consoleKinds.includes(item?.level) || typeof item.message !== 'string' || item.message.length > 1200))
    throw Error('Missing or inconsistent measured Chromium console evidence');
  const required = ['login','desktop','mobile','offline','shared'];
  if (browser.views?.length !== 5 || browser.screenshots?.length !== 5) throw Error('Incomplete browser view evidence');
  const finite = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  let previous = null;
  for (const name of required) {
    const view = browser.views.find(v => v.name === name);
    const shot = browser.screenshots.find(s => s.name === name);
    if (!view || ![view.loadMs,view.viewReadyMs,view.navigationStartMs,
          view.resourceCount,view.newResourceCount,view.resourceTransferBytes,view.newResourceTransferBytes].every(finite) ||
        !Number.isInteger(view.resourceCount) || !Number.isInteger(view.newResourceCount) ||
        view.navigationStartMs <= 0 || !shot || shot.file !== `browser/${name}.png`)
      throw Error(`Missing or invalid ${name} evidence`);
    const sameDocument = previous?.navigationStartMs === view.navigationStartMs;
    const oldCount = sameDocument ? previous.resourceCount : 0;
    const oldTransfer = sameDocument ? previous.resourceTransferBytes : 0;
    if (view.newResourceCount !== view.resourceCount - oldCount ||
        Math.abs(view.newResourceTransferBytes - (view.resourceTransferBytes - oldTransfer)) > 0.001)
      throw Error(`Incorrect incremental browser resources: ${name}`);
    previous = view;
    const real = pngDimensions(readFileSync(join(root, shot.file)));
    if (real.width !== shot.width || real.height !== shot.height || real.sizeBytes !== shot.sizeBytes)
      throw Error(`Screenshot mismatch: ${name}`);
  }
  const grand = { tests: totals.tests + integrationTotals.tests,
    passed: totals.passed + integrationTotals.passed, failed: 0,
    skipped: totals.skipped + integrationTotals.skipped };
  return { schema: 1, status: 'passed', suites: tests.suites.map(x => ({name:x.name, ...x.tests})),
    development: totals, dockerIntegration: integration.map(x=>({name:x.name,...x.tests})),
    total: grand, coverage: { source: coverage, browser: browser.coverage },
    browser: { views: browser.views, screenshots: browser.screenshots, console: browser.console } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = validateFinal();
    mkdirSync('reports', {recursive:true});
    writeFileSync('reports/qa-final-summary.json', JSON.stringify(report, null, 2) + '\n');
    console.log(`\nTOTAL QA: ${report.total.passed}/${report.total.tests} passed (${report.total.skipped} skipped)`);
    for (const suite of report.suites) console.log(`  ${suite.name}: ${suite.passed}/${suite.tests} (${suite.skipped} skipped)`);
    for (const suite of report.dockerIntegration) console.log(`  ${suite.name}: ${suite.passed}/${suite.tests} (${suite.skipped} skipped)`);
    console.log(`CODE SOURCE COVERAGE: ${Object.entries(report.coverage.source.total).map(([k,v])=>`${k}=${v.pct}%`).join(' ')}`);
    console.log(`CHROMIUM GENERATED JS FUNCTION EXECUTION: ${report.coverage.browser.pct}% (${report.coverage.browser.executed}/${report.coverage.browser.total})`);
  } catch (error) { console.error('[qa-final-summary]', error.message); process.exitCode = 1; }
}
