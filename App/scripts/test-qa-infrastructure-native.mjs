import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('QA network is isolated and every dependency is disposable and pinned', () => {
  const text = read('qa/compose.yml');
  assert.match(text, /internal: true/);
  assert.match(text, /postgres:18\.6-trixie/);
  assert.match(text, /axllent\/mailpit:v\d+\.\d+\.\d+/);
  assert.match(text, /tmpfs:/);
  assert.match(text, /\/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777/);
  // postgres:18.6-trixie uses uid/gid 999 and its PGDATA directory is inside this tmpfs.
  // Root-owned mode=0700 makes the server fail before any integration test can start.
  assert.match(text, /\/var\/lib\/postgresql:size=512m,mode=0700,uid=999,gid=999/);
  assert.doesNotMatch(text, /^\s+ports:/m);
  assert.doesNotMatch(text, /^\s*env_file:|^\s*-?\s*\.env\s*$|\/var\/run\/docker\.sock/m);
  assert.doesNotMatch(text, /^(\s+)?volumes:\s*$/m);
});

test('QA harness excludes inherited production endpoints and Compose project names', () => {
  const runner = read('qa/run.mjs');
  assert.match(runner, /allowedEnvKeys/);
  assert.match(runner, /--project-name', project/);
  assert.match(runner, /--env-file', '\/dev\/null'/);
  for (const unsafe of ['DATABASE_URL', 'S3_ENDPOINT', 'COMPOSE_PROJECT_NAME']) {
    assert.ok(!runner.match(new RegExp(`allowedEnvKeys[^;]*['\"]${unsafe}['\"]`)), `Leaked ${unsafe}`);
  }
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
  for (const id of ['shared/config', 'shared/core', 'shared/i18n', 'api', 'web']) {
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

test('the dev QA runner builds Vite in production mode once after tests, not during image creation', () => {
  const dockerfile = read('qa/Dockerfile');
  const phases = read('qa/dev-phases.mjs');
  assert.doesNotMatch(dockerfile, /^RUN NODE_ENV=production npm run build -w web$/m);
  assert.match(phases, /name: 'build:web'/);
  assert.match(phases, /NODE_ENV: 'production'/);
  assert.ok(phases.indexOf("name: 'build:web'") > phases.indexOf("name: 'coverage:evidence'"));
});


test('real infrastructure QA uses a supported single-worker Vitest invocation', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.match(scripts['qa:dev:docker:real'], /vitest run test\/real-infrastructure\.test\.ts/);
  assert.match(scripts['qa:dev:docker:real'], /--maxWorkers=1/);
  assert.doesNotMatch(scripts['qa:dev:docker:real'], /--minWorkers(?:=|\s|$)/);
  assert.match(scripts['qa:dev:docker:real'], /node qa\/require-isolated-infra\.mjs &&/);
  assert.equal(scripts['qa:real'], 'npm run qa:dev:docker:real');
});


test('native runtime regressions remain compatible with Node 26 and Node 22', () => {
  const runner = read('scripts/native-test-runner.mjs');
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.match(runner, /major < 26/);
  assert.match(runner, /--experimental-transform-types/);
  assert.match(runner, /process\.execPath/);
  assert.match(runner, /native-typescript-hook\.mjs/, 'Node 26 must install a TypeScript transformer');
  const hook = read('scripts/native-typescript-hook.mjs');
  assert.match(hook, /registerHooks/);
  assert.match(hook, /transformSync/);
  assert.match(hook, /from 'esbuild'/);
  assert.doesNotMatch(hook, /from 'typescript'|ts\.ModuleKind/);
  const deps = JSON.parse(read('package.json')).devDependencies;
  assert.equal(deps.esbuild, '^0.28.2');
  assert.equal(deps.typescript, '^7.0.2');
  for (const name of ['scripts/test-editor-mode-native.mjs', 'scripts/test-editor-draft-native.mjs']) {
    const text = read(name);
    // Erasable editor TypeScript is tested without depending on esbuild, while
    // the Node 26 loader still validates transform-required syntax with esbuild.
    assert.match(text, /stripTypeScriptTypes/);
    assert.match(text, /from 'node:module'/);
    assert.doesNotMatch(text, /from 'esbuild'|from 'typescript'|ts\.ModuleKind/);
  }
  for (const name of ['test:dev:avatar', 'test:dev:groups', 'test:dev:domain', 'test:dev:editor']) {
    assert.match(scripts[name], /node scripts\/native-test-runner\.mjs/, `${name} bypasses the compatibility runner`);
    assert.doesNotMatch(scripts[name], /--experimental-transform-types/, `${name} uses a Node 26-incompatible flag`);
  }
});

// An actual runtime regression: TypeScript 7's public package does not contain
// the old transpileModule API; esbuild must transform Node 26-incompatible
// constructor parameter properties into executable JavaScript.
test('native TypeScript transpiler executes class parameter properties with TypeScript 7 installed', async () => {
  // Lazy import: the other offline/static infrastructure contracts should still
  // run when this environment lacks npm dependencies. In normal dev QA this
  // remains a mandatory, non-skipped assertion.
  const { transformSync } = await import('esbuild');
  const { code } = transformSync('export class Probe { constructor(public readonly value: string) {} }', {
    loader: 'ts', format: 'esm', target: 'esnext',
  });
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  const { Probe } = await import(url);
  assert.equal(new Probe('preserved').value, 'preserved');
});


test('QA image installs node_modules and sources as node without expensive recursive chown', () => {
  const dockerfile = read('qa/Dockerfile');
  assert.match(dockerfile, /^RUN chown node:node \/qa$/m);
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /^COPY --chown=node:node shared shared$/m);
  assert.match(dockerfile, /^RUN --mount=type=cache,target=\/home\/node\/.npm,uid=1000,gid=1000 npm ci/m);
  assert.doesNotMatch(dockerfile, /^RUN chown -R /m);
});
