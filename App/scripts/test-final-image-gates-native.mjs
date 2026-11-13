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

test('standalone smoke builds all four target images before inspection', () => {
  const { result, commands } = fakeDocker('smoke-final-images.mjs', [], `
case "$1" in
  build) exit 0;;
  image) echo 'fixture image not found' >&2; exit 1;;
esac
exit 44`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing final image action-plan-api:qa/);
  assert.equal(commands.filter(x => x.startsWith('build ')).length,4);
  for(const [i,name] of ['api','web','gateway','storage'].entries())
    assert.match(commands[i], new RegExp(`--file ${name}/Dockerfile --target target`));
});
test('use-existing never builds and fails on a missing target', () => {
  const { result, commands } = fakeDocker('smoke-final-images.mjs', ['--use-existing'], `
case "$1" in image) exit 1;; esac
exit 44`);
  assert.notEqual(result.status,0);
  assert.deepEqual(commands,['image inspect action-plan-api:qa']);
});
const healthy = `
case "$1" in
  image) echo '[{"Config":{"Healthcheck":{"Test":["CMD","test"]}},"Size":1234}]';;
  run)
    case " $* " in
      *' node server.mjs uid 3 '*) printf '%064d\\n%064d\\n%064d\\n' 1 2 3;;
      *' action-plan-gateway:qa nginx -T '*)
        echo 'events { worker_connections 768; }';
        echo 'upstream api_pool {'; echo 'upstream web_pool {';
        echo 'location ^~ /api/';
        echo 'map $http_host $forward_host {';
        echo 'proxy_set_header Host $forward_host;';
        echo 'proxy_set_header X-Forwarded-Host $forward_host;';
        echo 'client_max_body_size 134217728;';;
      *' -d '*' action-plan-s3:qa '*) echo 'qa-s3-id';;
      *' -d '*) echo 'qa-web-id';;
      *) echo 'mock binary passed';;
    esac;;
  exec)
    if [ "$2" = 'qa-s3-id' ]; then echo ok; exit 0; fi
    cat <<'JSON'
{"health":{"status":200},"page":{"status":200},"entry":{"status":200,"type":"text/javascript"},"style":{"status":200,"type":"text/css"},"icon":{"status":200,"type":"image/png"},"worker":{"status":200,"type":"text/javascript","body":"addEventListener('install'"},"version":{"status":200,"body":"{\\"build\\":\\"fixture\\"}"},"manifest":{"status":200}}
JSON
    ;;
  stop) exit 0;;
esac
exit 0`;
test('final-image smoke executes API, Nginx, S3 and web without published ports', () => {
  const { result, commands } = fakeDocker('smoke-final-images.mjs', ['--use-existing'], healthy);
  assert.equal(result.status,0,result.stderr);
  assert.equal(commands.filter(x=>x.startsWith('image inspect ')).length,4);
  assert.equal(commands.filter(x => x.includes('--entrypoint sh')).length, 4,
    'Every production target must be inspected without its entrypoint');
  assert.ok(commands.some(x => x.includes('test ! -e /builder-verified')),
    'S3 target must not retain its build-proof marker');
  assert.ok(commands.some(x => x.includes('test ! -e /srv/node_modules')),
    'Web target must not retain source dependencies');
  assert.ok(commands.some(x=>x.includes('uid 3')));
  assert.ok(commands.some(x=>x.includes('--entrypoint /docker-entrypoint.sh')));
  assert.ok(commands.some(x=>x.includes('--entrypoint versitygw')));
  assert.ok(commands.some(x=>x.includes('--tmpfs /data:size=64m') && x.includes('action-plan-s3:qa')),
    'S3 must start with ephemeral data storage, not a host mount');
  assert.ok(commands.some(x=>x.startsWith('exec qa-s3-id wget -qO- http://127.0.0.1:7070/health')));
  assert.ok(commands.includes('stop qa-s3-id'));
  assert.ok(commands.some(x=>x.startsWith('exec qa-web-id node')));
  assert.equal(commands.at(-1),'stop qa-web-id');
  assert.ok(!commands.some(x=>/\\s-p\\s/.test(x)||x.startsWith('port ')));
});
test('S3 entrypoint failure prevents publishing despite a healthy version command', () => {
  const failRuntime = healthy.replace("      *' -d '*' action-plan-s3:qa '*) echo 'qa-s3-id';;",
    "      *' -d '*' action-plan-s3:qa '*) echo 'S3 runtime entrypoint failed' >&2; exit 57;;");
  const {result,commands} = fakeDocker('smoke-final-images.mjs', ['--use-existing'], failRuntime);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /S3 runtime entrypoint failed/);
  assert.ok(!commands.some(x => x.startsWith('exec qa-web-id')),
    'Web must not run after a failed storage runtime startup');
});
test('a target containing forbidden source or missing runtime files cannot pass the smoke', () => {
  const failing = healthy.replace('  run)\n', `  run)
    case " $* " in
      *' --entrypoint sh action-plan-api:qa -ec '*) echo 'source directory leaked into final image' >&2; exit 87;;
    esac
`);
  const { result } = fakeDocker('smoke-final-images.mjs', ['--use-existing'], failing);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /source directory leaked/);
});
test('bad runtime CLI output cannot pass the smoke', () => {
  const { result } = fakeDocker('smoke-final-images.mjs',['--use-existing'],healthy.replace(/printf[^;]+;/, "echo wrong-uid;"));
  assert.notEqual(result.status,0);
});
test('missing effective nginx routes cannot pass the smoke', () => {
  const { result } = fakeDocker('smoke-final-images.mjs',['--use-existing'],healthy.replace("echo 'location ^~ /api/';", "echo 'location = /unrelated';"));
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/Missing effective nginx requirement/);
});
test('browser CSS/icon MIME checks are mandatory', () => {
  const { result } = fakeDocker('smoke-final-images.mjs',['--use-existing'],healthy.replace('"type":"image/png"','"type":"text/plain"'));
  assert.notEqual(result.status,0);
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
