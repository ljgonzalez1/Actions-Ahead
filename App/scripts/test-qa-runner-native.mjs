/** Offline executable regressions for the Docker QA driver (mocked Docker executable).
 * These prove ordering and error handling, not that a real Docker engine works.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const appRoot = resolve(import.meta.dirname, '..');
function driver(failBuild, extraEnv = {}, failUp = false) {
  const base = mkdtempSync(join(tmpdir(), 'qa-driver-native-'));
  const commands = join(base, 'commands.log');
  const binary = join(base, 'docker');
  const script = `#!/bin/sh
printf '%s\\n' "$*" >> '${commands}'
if [ -n "$DATABASE_URL$S3_ENDPOINT$COMPOSE_PROJECT_NAME" ]; then
  echo 'Production environment leaked to Docker' >&2
  exit 61
fi
case "$1" in
  --version) echo 'Docker version (fake QA driver)'; exit 0;;
  context) echo 'unix:///var/run/docker.sock'; exit 0;;
esac
case " $* " in
  *' build '*) exit ${failBuild ? 41 : 0};;
  *' up '*) exit ${failUp ? 42 : 0};;
  *' ps -q qa-gateway '*) echo abc123; exit 0;;
  *' exec -T qa-gateway nginx -t '*) exit 0;;
  *' exec -T qa-gateway nginx -T '*)
    echo 'events { worker_connections 768; }'
    echo 'http { client_max_body_size 134217728; }'; exit 0;;
  *' exec -T qa-gateway sh -c ulimit -n '*) echo 1024; exit 0;;
  *' down '*) exit 0;;
esac
exit 57
`;
  writeFileSync(binary, script);
  chmodSync(binary, 0o755);
  try {
    const child = spawnSync(process.execPath, ['qa/run.mjs'], {
      cwd: appRoot, timeout: 8000, encoding: 'utf8',
      env: { PATH: `${base}:${process.env.PATH || '/usr/bin:/bin'}`, HOME: base, DOCKER_CONFIG: base, ...extraEnv },
    });
    return { child, calls: readFileSync(commands, 'utf8').split('\n').filter(Boolean) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test('cold QA build finishes before Compose starts or the nginx readiness probe begins', () => {
  const { child, calls } = driver(false);
  assert.equal(child.status, 0, `QA run failed: ${child.stderr}`);
  const find = (tail) => calls.findIndex((line) => line.endsWith(tail));
  const build = calls.findIndex((line) => / build --build-arg AP_TEST_MAX_WORKERS=8(?:\s|$)/.test(line));
  const up = calls.findIndex((line) => line.includes(' up --no-build '));
  const probe = calls.findIndex((line) => line.includes(' ps -q qa-gateway'));
  const down = calls.findIndex((line) => line.includes(' down --volumes --remove-orphans'));
  assert.ok(build >= 0 && up > build && probe > up && down > probe, calls.join('\n'));
});

test('failed image build never starts QA services and always cleans disposable volumes', () => {
  const { child, calls } = driver(true);
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /QA image build failed/);
  assert.ok(calls.some((line) => / build --build-arg AP_TEST_MAX_WORKERS=8(?:\s|$)/.test(line)));
  assert.ok(!calls.some((line) => line.includes(' up --no-build ')), calls.join('\n'));
  assert.ok(calls.some((line) => line.includes(' down --volumes --remove-orphans')), calls.join('\n'));
});

test('Chromium QA treats only isolated test origin as secure and verifies actual SW registration', () => {
  const source = readFileSync(join(appRoot, 'qa/browser-e2e.mjs'), 'utf8');
  assert.match(source, /const app = 'http:\/\/qa-gateway:8080'/);
  assert.match(source, /--unsafely-treat-insecure-origin-as-secure=\$\{app\}/);
  assert.match(source, /window\.isSecureContext/);
  assert.match(source, /execute\/async/);
  assert.match(source, /serviceWorker\.getRegistration\(\)/);
  assert.match(source, /reg\.active\?\.state === 'activated'/);
  assert.match(source, /serviceWorker\.controller\?\.scriptURL/);
  assert.match(source, /Network\.emulateNetworkConditions/);
  assert.match(source, /mounted\('\.app-shell\.is-compact'\)/);
});

test('disposable QA application listeners use matching uncommon ports with no host binding', () => {
  const read = (path) => readFileSync(join(appRoot, path), 'utf8');
  const compose = read('qa/compose.yml');
  assert.match(compose, /WEB_UPSTREAM: qa-runner:38652/);
  assert.match(compose, /API_UPSTREAM: qa-runner:38653/);
  assert.match(read('qa/browser-e2e.mjs'), /PORT: '38652'/);
  assert.match(read('api/test/real-infrastructure.test.ts'), /port: 38653[\s\S]*port: 38654/);
  assert.doesNotMatch(compose, /^\s+ports:/m);
});

test('inherited deployment endpoints do not stop the QA runner or reach Docker', () => {
  const { child, calls } = driver(false, {
    DATABASE_URL: 'postgresql://prod.example/private',
    S3_ENDPOINT: 'https://prod.example/storage',
    COMPOSE_PROJECT_NAME: 'production',
  });
  assert.equal(child.status, 0, child.stderr);
  assert.ok(calls.some((line) => /--project-name apqa[a-f0-9]+/.test(line)));
  assert.ok(!calls.some((line) => /--project-name production/.test(line)));
});


test('a failed QA dependency ends the gateway probe promptly and still removes disposable volumes', () => {
  const { child, calls } = driver(false, {}, true);
  assert.notEqual(child.status, 0);
  assert.notEqual(child.error?.code, 'ETIMEDOUT', `QA hung after dependency failure: ${child.stderr}`);
  assert.match(child.stderr, /QA services exited before gateway readiness/);
  assert.ok(calls.some((line) => line.includes(' up --no-build ')));
  assert.ok(calls.some((line) => line.includes(' down --volumes --remove-orphans')));
});


test('low RAM QA passes two-worker build argument without forwarding production secrets', () => {
  const { child, calls } = driver(false, { AP_TEST_MAX_WORKERS: '2' });
  assert.equal(child.status, 0, child.stderr);
  assert.ok(calls.some((line) => / build --build-arg AP_TEST_MAX_WORKERS=2(?:\s|$)/.test(line)), calls.join('\n'));
  assert.ok(!calls.some((line) => line.includes('DATABASE_URL=') || line.includes('S3_ENDPOINT=')), calls.join('\n'));
});
