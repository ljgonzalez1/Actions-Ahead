/** Mocked Docker CLI regressions. No real image is built by these tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const appRoot = resolve(import.meta.dirname, '..');
function fakeDocker(scriptName, args, dockerBody) {
  const base = mkdtempSync(join(tmpdir(), 'ap-final-image-native-'));
  const commands = join(base, 'docker.log');
  writeFileSync(join(base, 'docker'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${commands}'\n${dockerBody}\n`);
  chmodSync(join(base, 'docker'), 0o755);
  try {
    const result = spawnSync(process.execPath, [`qa/${scriptName}`, ...args], {
      cwd: appRoot, encoding: 'utf8', timeout: 15_000,
      env: { PATH: `${base}:${process.env.PATH ?? '/usr/bin:/bin'}`, HOME: base, DOCKER_CONFIG: base },
    });
    return { result, commands: readFileSync(commands, 'utf8').trim().split('\n') };
  } finally { rmSync(base, { recursive: true, force: true }); }
}

test('standalone final-image smoke builds both gated images before attempting inspection', () => {
  const { result, commands } = fakeDocker('smoke-final-images.mjs', [], `
case "$1" in
  build) exit 0;;
  image) echo 'intentionally missing test image' >&2; exit 1;;
esac
exit 44`);
  assert.notEqual(result.status, 0, 'A missing image must never count as a successful smoke');
  assert.match(result.stderr, /Missing final image action-plan-api:qa/);
  assert.match(commands[0] ?? '', /build --progress=plain --file api\/Dockerfile --target app --tag action-plan-api:qa/);
  assert.match(commands[1] ?? '', /build --progress=plain --file web\/Dockerfile --target app --tag action-plan-web:qa/);
  assert.match(commands[2] ?? '', /image inspect action-plan-api:qa/);
});

test('explicit use-existing checks tagged images without silently building them', () => {
  const { result, commands } = fakeDocker('smoke-final-images.mjs', ['--use-existing'], `
case "$1" in
  image) echo 'missing fixture image' >&2; exit 1;;
esac
exit 66`);
  assert.notEqual(result.status, 0);
  assert.deepEqual(commands, ['image inspect action-plan-api:qa']);
});

test('final image probes use the container loopback and require the built PWA assets', () => {
  const { result, commands } = fakeDocker('smoke-final-images.mjs', ['--use-existing'], `
case "$1" in
  image) echo '[{"Config":{"Healthcheck":{"Test":["CMD","test"]}}}]';;
  run) if [ "$2" = '-d' ]; then echo 'qa-web-id'; fi;;
  exec) cat <<'JSON'
{"health":{"status":200},"page":{"status":200},"entry":{"status":200,"type":"text/javascript"},"worker":{"status":200,"type":"text/javascript","body":"self.addEventListener('install'"},"version":{"status":200,"body":"{\\"build\\":\\"fixture\\"}"},"manifest":{"status":200,"body":"{\\"icons\\":[{}]}"}}
JSON
    ;;
  stop) exit 0;;
  *) exit 78;;
esac`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(commands.filter((line) => line.startsWith('run ') && line.includes('--network none')).length, 2);
  assert.ok(!commands.some((line) => line.startsWith('port ') || /\s-p\s/.test(line)));
  assert.ok(commands.some((line) => line.startsWith('exec qa-web-id node')));
  assert.equal(commands.at(-1), 'stop qa-web-id');
});

test('a failing clean baseline prevents Docker gate mutation from claiming success', () => {
  const { result, commands } = fakeDocker('prove-build-gates.mjs', [], `
case "$1" in
  build) echo 'VISIBLE_BUILD_STAGE' ; echo 'UNRELATED_BASELINE_FAILURE' >&2; exit 24;;
esac
exit 66`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /clean baseline failed/);
  assert.match(result.stdout, /VISIBLE_BUILD_STAGE/, 'Docker build output must stream rather than disappear into a buffer');
  assert.match(result.stdout, /\[qa-build\] START api\/baseline/);
  assert.match(result.stdout, /\[qa-build\] FAIL web\/baseline/);
  assert.match(result.stdout, /"scenario": "baseline"/);
  assert.equal(commands.length, 2, 'Exactly two unmodified baselines must run, not four injected failures');
  for (const command of commands) {
    assert.match(command, /--no-cache/);
    assert.match(command, /--target test/);
  }
});


test('Docker debug is opt-in and uses the global CLI log-level before build', () => {
  const { result, commands } = fakeDocker('prove-build-gates.mjs', ['--debug'], "echo 'TEST_DEBUG_EXECUTED' >&2; exit 24");
  assert.notEqual(result.status, 0);
  assert.equal(commands.length, 2);
  for (const command of commands) assert.match(command, /^--log-level debug build --progress=plain --no-cache /);
  assert.match(result.stdout, /Docker debug/);
});


test('build proof streams progress and reports a heartbeat instead of buffering entire builds', () => {
  const source = readFileSync(join(appRoot, 'qa/prove-build-gates.mjs'), 'utf8');
  assert.match(source, /import \{ spawn \} from 'node:child_process'/);
  assert.doesNotMatch(source, /spawnSync/);
  assert.match(source, /child\.stdout\.on\('data'/);
  assert.match(source, /child\.stderr\.on\('data'/);
  assert.match(source, /HEARTBEAT_MS = 5 \* 1000/);
  assert.match(source, /--progress=plain/);
  assert.match(source, /\[qa-build\] START/);
});
