import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
for (const service of ['api', 'web']) {
  test(`${service} production image requires full typecheck, tests, measured coverage`, () => {
    const dockerfile = read(`${service}/Dockerfile`);
    for (const required of ['COPY web web', 'COPY api api', 'COPY shared shared', 'COPY scripts scripts', 'COPY qa qa', 'COPY docs docs', 'COPY gateway gateway']) {
      assert.ok(dockerfile.includes(required), `${service} build lacks ${required}`);
    }
    assert.match(dockerfile, /FROM sources AS test\s+[\s\S]*?RUN npm run typecheck && npm test && npm run coverage && npm run qa:coverage:evidence/);
    assert.match(dockerfile, /FROM sources AS build\s+COPY --from=test \/tests-passed \/tests-passed/);
  });
}
test('Docker context excludes local secrets, development dependencies and Git history', () => {
  const ignore = read('.dockerignore');
  for (const required of ['**/node_modules', '.env', '.env.*', '.git', '*.pem', '*.key']) assert.ok(ignore.split('\n').includes(required), required);
});
test('CI runs quality gates before both Docker image builds', () => {
  // Docker build context is App/ only; the actual GitHub workflow lives at repository root.
  if (!existsSync(new URL('../../.github/workflows/quality.yml', import.meta.url))) return;
  const workflow = read('../.github/workflows/quality.yml');
  const type = workflow.indexOf('npm run typecheck');
  const tests = workflow.indexOf('npm test');
  const coverage = workflow.indexOf('npm run coverage');
  const api = workflow.indexOf('docker build --file api/Dockerfile');
  const web = workflow.indexOf('docker build --file web/Dockerfile');
  assert.ok(type >= 0 && type < tests && tests < coverage && coverage < api && api < web);
});
test('coverage summarizer cannot claim success when measured workspaces are missing', () => {
  const code = read('scripts/coverage-evidence.mjs');
  assert.match(code, /coverage-summary\.json/);
  assert.match(code, /process\.exitCode = 1/);
  assert.match(code, /\['lines', 'functions', 'branches', 'statements'\]/);
});

test('root npm test cannot silently omit a workspace or native regression family', () => {
  const { scripts } = JSON.parse(read('package.json'));
  for (const workspace of ['shared/core', 'shared/i18n', 'api', 'web']) {
    assert.ok(scripts.test.includes(`npm test -w ${workspace}`), `Missing Vitest workspace ${workspace}`);
  }
  for (const family of ['acceptance', 'smtp', 'avatar', 'metrics', 'groups', 'editor']) {
    assert.ok(scripts.test.includes(`npm run test:${family}:runtime`), `Missing native test family ${family}`);
  }
  assert.match(scripts.test, /npm run check:docs && npm run test:backup/);
  assert.match(scripts['test:acceptance:runtime'], /test-qa-runner-native\.mjs/);
  assert.match(scripts.coverage, /coverage -w web/);
  assert.match(scripts['qa:integration:all'], /qa:real:twice.*browser-e2e/);
});

test('CI requires real integration and an independent smoke of both final images', () => {
  const workflow = read('../.github/workflows/quality.yml');
  assert.match(workflow, /npm run qa:docker/);
  assert.match(workflow, /npm run qa:smoke:final/);
  assert.match(workflow, /docker build --file api\/Dockerfile --target app/);
  assert.match(workflow, /docker build --file web\/Dockerfile --target app/);
  assert.match(workflow, /wait "\$p1"/);
  assert.match(workflow, /wait "\$p2"/);
});
