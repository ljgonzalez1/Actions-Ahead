import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const portableWorkflow = () => {
  const template = read('qa/quality-workflow.yml');
  const installed = new URL('../../.github/workflows/quality.yml', import.meta.url);
  // A standalone App checkout or Docker build context need not contain the GitHub root.
  // When it does, require the installed action to match the tested portable template.
  if (existsSync(installed)) assert.equal(readFileSync(installed, 'utf8'), template, 'Installed GitHub workflow differs from QA template');
  return template;
};
for (const service of ['api', 'web']) {
  test(`${service} production image requires full typecheck, tests, measured coverage`, () => {
    const dockerfile = read(`${service}/Dockerfile`);
    for (const required of ['COPY web web', 'COPY api api', 'COPY shared shared', 'COPY scripts scripts', 'COPY qa qa', 'COPY docs docs', 'COPY gateway gateway', 'COPY storage storage', 'COPY .dockerignore .dockerignore']) {
      assert.ok(dockerfile.includes(required), `${service} build lacks ${required}`);
    }
    assert.match(dockerfile, /FROM sources AS test\s+[\s\S]*?RUN npm run qa:prod:build/);
    assert.match(dockerfile, /FROM sources AS builder\s+COPY --from=test \/tests-passed \/tests-passed/);
  });
}
test('Docker context excludes local secrets, development dependencies and Git history', () => {
  const ignore = read('.dockerignore');
  for (const required of ['**/node_modules', '.env', '.env.*', '.git', '*.pem', '*.key']) assert.ok(ignore.split('\n').includes(required), required);
  assert.ok(!ignore.split(/\r?\n/).includes('.dockerignore'), 'Public build policy must be copyable into test stages');
});
test('Docker keeps its public environment templates without exposing private .env files', () => {
  const rules = read('.dockerignore').split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
  for (const name of ['example.env', 'template.env']) {
    assert.ok(existsSync(new URL(`../${name}`, import.meta.url)), `${name} is required by Docker COPY`);
    assert.ok(rules.lastIndexOf(`!${name}`) > rules.lastIndexOf('**/*.env'),
      `${name} must be explicitly included after the wildcard exclude`);
  }
  assert.ok(rules.includes('.env') && rules.includes('.env.*') && rules.includes('**/*.env'),
    'Private .env files must remain excluded from Docker build contexts');
});
test('CI executes full Docker dev QA before four gated production Docker targets', () => {
  const workflow = portableWorkflow();
  const dev = workflow.indexOf('npm run qa:dev:docker:coverage');
  const build = workflow.indexOf('npm run qa:prod:docker:build');
  const smoke = workflow.indexOf('npm run qa:prod:docker:smoke:final');
  assert.ok(dev >= 0 && build > dev && smoke > build);
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.match(scripts['qa:prod:build'], /typecheck && npm run test:prod:unit && npm run coverage:prod/);
});
test('coverage summarizer cannot claim success when measured workspaces are missing', () => {
  const code = read('scripts/coverage-evidence.mjs');
  assert.match(code, /coverage-summary\.json/);
  assert.match(code, /process\.exitCode = 1/);
  assert.match(code, /\['lines', 'functions', 'branches', 'statements'\]/);
});

test('coverage evidence records exact missed lines and every missed arm, and fails when shared/config is absent', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ap-coverage-fixture-'));
  const script = fileURLToPath(new URL('./coverage-evidence.mjs', import.meta.url));
  const thresholds = JSON.parse(read('qa/coverage-thresholds.json'));
  const location = (line, column = 0) => ({ start: { line, column }, end: { line, column: column + 2 } });
  try {
    mkdirSync(join(cwd, 'qa'));
    writeFileSync(join(cwd, 'qa', 'coverage-thresholds.json'), JSON.stringify(thresholds));
    for (const workspace of Object.keys(thresholds).filter((name) => !name.startsWith('$'))) {
      const dir = join(cwd, workspace, 'coverage');
      const file = join(cwd, workspace, 'src', 'fixture.ts');
      mkdirSync(dir, { recursive: true });
      // The evidence probe must meet the real regression floors, even after they increase.
      // Uncovered sample statements below are deliberately independent of this summary.
      const metric = { total: 2, covered: 2, pct: 100 };
      writeFileSync(join(dir, 'coverage-summary.json'), JSON.stringify({ total: { lines: metric, functions: metric, branches: metric, statements: metric } }));
      const branches = Array.from({ length: 205 }, (_, index) => [index, { type: 'cond-expr', loc: location(12), locations: [location(12), location(12, 8), location(12, 14)] }]);
      writeFileSync(join(dir, 'coverage-final.json'), JSON.stringify({ [file]: {
        path: file, s: { 0: 0, 1: 2, 2: 0 }, f: { 0: 1 }, statementMap: { 0: location(12), 1: location(12, 8), 2: location(13) },
        b: Object.fromEntries(branches.map(([index]) => [index, [0, 1, 0]])), branchMap: Object.fromEntries(branches),
      } }));
    }
    const run = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
    const good = run();
    assert.equal(good.status, 0, good.stderr);
    const result = JSON.parse(readFileSync(join(cwd, 'reports', 'coverage-evidence.json'), 'utf8')).workspaces['shared/config'];
    assert.deepEqual(result.uncoveredLines['shared/config/src/fixture.ts'], [13]);
    assert.equal(result.uncoveredBranchLocations.length, 205);
    assert.equal(result.missedBranchesTotal, 410);
    assert.deepEqual(result.uncoveredBranchLocations[204].arms, [
      { index: 0, location: location(12) }, { index: 2, location: location(12, 14) },
    ]);
    // A genuine regression must be rejected, not silently treated as an advisory.
    const lowered = join(cwd, 'api', 'coverage', 'coverage-summary.json');
    const originalSummary = readFileSync(lowered, 'utf8');
    const belowThreshold = JSON.parse(originalSummary);
    belowThreshold.total.lines.covered = 0;
    belowThreshold.total.lines.pct = 0;
    writeFileSync(lowered, JSON.stringify(belowThreshold));
    const regression = run();
    assert.equal(regression.status, 1);
    assert.match(regression.stderr, /api fails coverage floors: lines/);
    // A broken report must not be accepted just because it claims 100% coverage.
    belowThreshold.total.lines.covered = 0;
    belowThreshold.total.lines.pct = 100;
    writeFileSync(lowered, JSON.stringify(belowThreshold));
    const contradictory = run();
    assert.equal(contradictory.status, 1);
    assert.match(contradictory.stderr, /Incomplete coverage \(api\)/);
    writeFileSync(lowered, originalSummary);
    rmSync(join(cwd, 'shared', 'config', 'coverage', 'coverage-final.json'));
    const incomplete = run();
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /Missing or corrupt measured coverage \(shared\/config\)/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('root npm test and production gates include every native family and workspace', () => {
  const { scripts } = JSON.parse(read('package.json'));
  assert.equal(scripts.test, 'npm run test:dev');
  assert.equal(scripts.coverage, 'npm run coverage:dev');
  assert.equal(scripts['test:prod:unit'], 'npm run test:dev');
  assert.equal(scripts['coverage:prod'], 'npm run coverage:dev');
  const dev = read('qa/dev-tests.mjs');
  for (const workspace of ['shared/config', 'shared/core', 'shared/i18n', 'api', 'web']) {
    assert.ok(scripts['coverage:dev'].includes(`npm run coverage -w ${workspace}`), workspace);
  }
  for (const [short, workspace] of Object.entries({config:'shared/config',core:'shared/core',i18n:'shared/i18n',api:'api',web:'web'})) {
    assert.ok(scripts[`test:dev:${short}`]?.includes(`npm test -w ${workspace}`));
    assert.match(dev, new RegExp(`'${short}'`));
  }
  for (const family of ['acceptance', 'smtp', 'avatar', 'metrics', 'domain', 'groups', 'editor']) {
    assert.match(dev, new RegExp(`test:dev:${family}`));
  }
  assert.match(scripts['test:dev:docker:contracts'], /test-qa-runner-native\.mjs/);
  assert.match(scripts['test:dev:docker:contracts'], /test-final-image-gates-native\.mjs/);
  assert.doesNotMatch(scripts['test:dev:acceptance'], /test-qa-runner-native\.mjs/);
  for (const [alias, name] of Object.entries({
    'test:acceptance:runtime':'acceptance', 'test:smtp:runtime':'smtp',
    'test:avatar:runtime':'avatar', 'test:metrics:runtime':'metrics',
    'test:domain:runtime':'domain', 'test:groups:runtime':'groups',
    'test:editor:runtime':'editor','test:backup':'backup',
  })) assert.equal(scripts[alias], `npm run test:dev:${name}`, `${alias} must be a compatibility alias only`);
  assert.match(read('api/test/real-infrastructure.test.ts'), /qa\/browser-e2e\.mjs/);
});
test('CI requires full browser integration and an independent four-image smoke', () => {
  const workflow = portableWorkflow();
  assert.match(workflow, /npm run qa:dev:docker:coverage/);
  assert.match(workflow, /npm run qa:prod:docker:build/);
  assert.match(workflow, /npm run qa:prod:docker:smoke:final -- --use-existing/);
  assert.match(read('qa/build-prod.mjs'), /'api', 'web', 'gateway', 'storage'/);
  assert.match(read('qa/compose.yml'), /qa:dev:docker:container/);
});
test('eight workers by default, two in low RAM, bounded consistently across test stages', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  for (const target of ['test', 'coverage', 'build', 'qa:docker', 'qa:prove-build-gates', 'qa:smoke:final']) {
    assert.equal(scripts[`${target}:low-ram`], `AP_TEST_MAX_WORKERS=2 npm run ${target}`.replace('npm run test', 'npm test'));
  }
  for (const workspace of ['shared/config', 'shared/core', 'shared/i18n', 'api', 'web']) {
    const config = read(`${workspace}/vitest.config.ts`);
    assert.match(config, /AP_TEST_MAX_WORKERS/);
    assert.match(config, /maxWorkers/);
    assert.match(config, /\?\? 8/);
  }
  const api = JSON.parse(read('api/package.json'));
  assert.doesNotMatch(api.scripts.test + api.scripts.coverage, /--maxWorkers=2/);
  assert.match(read('scripts/native-test-runner.mjs'), /--test-concurrency=/);
  assert.match(read('scripts/backup-test-runner.mjs'), /--test-concurrency=/);
  for (const dockerfile of ['api/Dockerfile', 'web/Dockerfile', 'qa/Dockerfile']) {
    assert.match(read(dockerfile), /ARG AP_TEST_MAX_WORKERS=8/);
  }
  assert.match(read('qa/run.mjs'), /AP_TEST_MAX_WORKERS=\$\{configuredWorkers\}/);
  assert.match(read('qa/smoke-final-images.mjs'), /AP_TEST_MAX_WORKERS/);
  assert.match(read('qa/prove-build-gates.mjs'), /AP_TEST_MAX_WORKERS/);
  assert.match(scripts['qa:dev:docker:real'], /--maxWorkers=1/, 'A shared-infrastructure test stays serialized');
});
