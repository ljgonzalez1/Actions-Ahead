/** Executable worker-profile contracts. No live Docker or production environment. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const scripts = JSON.parse(read('package.json')).scripts;

test('eight is the maximum for every Vitest suite; the low-memory profile requests two', () => {
  for (const workspace of ['api', 'web', 'shared/config', 'shared/core', 'shared/i18n']) {
    const config = read(`${workspace}/vitest.config.ts`);
    assert.match(config, /Number\(process\.env\['AP_TEST_MAX_WORKERS'\] \?\? 8\)/);
    assert.match(config, /maxWorkers/);
    assert.match(config, /requestedWorkers <= 8/);
  }
  const api = JSON.parse(read('api/package.json'));
  assert.equal(api.scripts.test, 'vitest run');
  assert.equal(api.scripts.coverage, 'vitest run --coverage');
  for (const name of ['test', 'coverage', 'build', 'qa:docker', 'qa:smoke:final', 'qa:prove-build-gates']) {
    assert.match(scripts[`${name}:low-ram`], /^AP_TEST_MAX_WORKERS=2 /);
  }
  assert.match(scripts['qa:dev:docker:real'], /--maxWorkers=1/, 'Real infrastructure is serialized deliberately');
});

test('all Node test-file processes also obey the environment cap', () => {
  for (const name of ['acceptance', 'smtp', 'avatar', 'metrics', 'domain', 'groups', 'editor']) {
    assert.match(scripts[`test:dev:${name}`], /node scripts\/native-test-runner\.mjs/);
  }
  assert.match(read('scripts/native-test-runner.mjs'), /--test-concurrency=\$\{requested\}/);
  assert.match(read('scripts/backup-test-runner.mjs'), /--test-concurrency=\$\{requested\}/);
});

test('invalid worker ceilings cannot silently escape the 1..8 limit', () => {
  for (const invalid of ['0', '9', '-1', '3.5', 'Infinity', 'oops']) {
    const result = spawnSync(process.execPath, ['scripts/native-test-runner.mjs', 'scripts/test-worker-profiles-native.mjs'], {
      cwd: new URL('../', import.meta.url), encoding: 'utf8', env: { ...process.env, AP_TEST_MAX_WORKERS: invalid },
    });
    assert.equal(result.status, 2, `${invalid}: ${result.stderr}`);
    assert.match(result.stderr, /must be an integer between 1 and 8/);
  }
});

test('Dockerfile test stages receive but runtime stages do not require worker profile', () => {
  for (const name of ['api', 'web', 'qa']) {
    const contents = read(`${name}/Dockerfile`);
    assert.match(contents, /ARG AP_TEST_MAX_WORKERS=8/);
    assert.match(contents, /ENV AP_TEST_MAX_WORKERS=\$\{AP_TEST_MAX_WORKERS\}/);
  }
  assert.match(read('qa/run.mjs'), /--build-arg', `AP_TEST_MAX_WORKERS=\$\{configuredWorkers\}`/);
  assert.match(read('qa/smoke-final-images.mjs'), /--build-arg', `AP_TEST_MAX_WORKERS=/);
});

// These floors must be grounded in actual pre-change reports rather than near-zero tolerances.
test('coverage floors protect the measured baseline against major regressions', () => {
  const thresholds = JSON.parse(read('qa/coverage-thresholds.json'));
  for (const name of ['api', 'web', 'shared/config', 'shared/core', 'shared/i18n']) {
    assert.ok(thresholds[name].lines >= 18);
    assert.ok(thresholds[name].functions >= 11);
    assert.ok(thresholds[name].branches >= 15);
  }
  assert.ok(thresholds['shared/config'].lines >= 99);
  assert.ok(thresholds.api.lines >= 80);
  assert.ok(thresholds.web.lines >= 18);
});
