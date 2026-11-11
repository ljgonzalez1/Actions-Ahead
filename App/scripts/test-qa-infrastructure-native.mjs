import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('QA network is isolated and every dependency is disposable and pinned', () => {
  const text = read('qa/compose.yml');
  assert.match(text, /internal: true/);
  assert.match(text, /postgres:18\.6-trixie/);
  assert.match(text, /axllent\/mailpit:v\d+\.\d+\.\d+/);
  assert.match(text, /tmpfs:/);
  assert.doesNotMatch(text, /^\s+ports:/m);
  assert.doesNotMatch(text, /^\s*env_file:|^\s*-?\s*\.env\s*$|\/var\/run\/docker\.sock/m);
  assert.doesNotMatch(text, /^(\s+)?volumes:\s*$/m);
});

test('QA harness rejects arbitrary production endpoints and projects', () => {
  const child = spawnSync(process.execPath, ['qa/run.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, DATABASE_URL: 'postgresql://any@example.com/prod' },
    encoding: 'utf8', timeout: 1500,
  });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /refuses externally configured databases/);
});

test('QA must drop PostgreSQL database and purge S3 objects per run', () => {
  const testSource = read('api/test/real-infrastructure.test.ts');
  assert.match(testSource, /DROP DATABASE IF EXISTS/);
  assert.match(testSource, /store\.delete/);
  assert.match(testSource, /pg_terminate_backend/);
  assert.match(testSource, /QA_REAL_INFRA/);
  const runner = read('qa/run.mjs');
  assert.match(runner, /randomBytes\(7\)/);
  assert.match(runner, /down', '--volumes', '--remove-orphans'/);
});

test('coverage reports are mandatory and thresholds are nonzero for every workspace', () => {
  const thresholds = JSON.parse(read('qa/coverage-thresholds.json'));
  for (const id of ['shared/core', 'shared/i18n', 'api', 'web']) {
    for (const metric of ['lines', 'functions', 'branches']) {
      assert.ok(Number.isFinite(thresholds[id]?.[metric]) && thresholds[id][metric] > 0);
    }
    const config = read(`${id}/vitest.config.ts`);
    assert.match(config, /json-summary/);
    assert.match(config, /'json'/);
    assert.match(config, /'html'/);
  }
});

test('the testing image cannot see host production secrets', () => {
  const dockerfile = read('qa/Dockerfile');
  const ignore = read('.dockerignore');
  assert.doesNotMatch(dockerfile, /COPY \.env/);
  assert.match(ignore, /^\.env$/m);
  assert.match(ignore, /^s3$/m);
  assert.match(ignore, /^data\/\*$/m);
});
