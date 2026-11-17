#!/usr/bin/env node
/**
 * Smoke test of the FINAL production images (npm run qa:images). Builds the four images of
 * compose.yml from the current sources first (their Dockerfiles run lint, typecheck and the tests:
 * a failing check stops here), unless --use-existing reuses images already built (CI, after its
 * gated build). Then, with no network and no published port:
 *   · every image keeps its HEALTHCHECK and the marker of its checks (…-tests-passed), and holds no
 *     source code, tests or development tools;
 *   · backend and s3: run-as drops root to the user of the entrypoint (by name and by PUID:PGID),
 *     with the tool the image really has (the setpriv applet of BusyBox cannot do it);
 *   · backend: the bundle is valid JavaScript and answers «node server.mjs --help»;
 *   · app: the site server answers its health, the page, its bundle, the service worker, the version
 *     and the manifest (inside the container, on its loopback);
 *   · gateway: the configuration renders and «nginx -t» accepts it (with a throw-away key);
 *   · s3: versitygw answers its health check.
 *
 *   node qa/images.mjs [--use-existing] [--tag=<tag>]     (default tag: the version of the app)
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const QA = dirname(fileURLToPath(import.meta.url));
const SRC = dirname(QA);
const ROOT = dirname(SRC);
const VERSION = JSON.parse(readFileSync(join(SRC, 'package.json'), 'utf8')).version;

/** The images of compose.yml and the marker each one must carry */
export const IMAGES = [
  { service: 'backend', name: 'action-plan-backend', marker: '/usr/share/action-plan/backend-tests-passed' },
  { service: 'app', name: 'action-plan-app', marker: '/usr/share/action-plan/app-tests-passed' },
  { service: 'gateway', name: 'action-plan-gateway', marker: '/usr/share/action-plan/gateway-tests-passed' },
  { service: 's3', name: 'action-plan-s3', marker: '/usr/share/action-plan/s3-tests-passed' },
];

/** The user each entrypoint drops root to (run-as), by name and by numeric ids */
export const RUN_AS = {
  backend: ['node', '1000:1000'],
  s3: ['s3:s3', '1000:1000'],
};

/** Paths a final image must not contain (sources, tests, development tools) */
export const FORBIDDEN = {
  backend: ['/app/src', '/app/test', '/app/node_modules/typescript', '/app/node_modules/vitest', '/repo'],
  app: ['/srv/src', '/srv/node_modules', '/repo'],
};

export function parseArgs(argv) {
  const opts = { useExisting: false, tag: VERSION };
  for (const a of argv) {
    if (a === '--use-existing') opts.useExisting = true;
    else if (a.startsWith('--tag=')) opts.tag = a.slice('--tag='.length);
    else throw new Error(`unknown option ${a} (use --use-existing, --tag=)`);
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(opts.tag)) throw new Error(`invalid tag «${opts.tag}»`);
  return opts;
}

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000 }).trim();
const log = (m) => console.log(`[qa:images] ${m}`);

/** The probe the site server answers inside its own container */
const APP_PROBE = String.raw`
const origin = 'http://127.0.0.1:3000';
const get = async (path) => {
  const r = await fetch(origin + path, { signal: AbortSignal.timeout(3000) });
  return { status: r.status, type: r.headers.get('content-type'), body: await r.text() };
};
const [health, page, worker, version, manifest] = await Promise.all(['/healthz', '/', '/sw.js', '/version.json', '/manifest.webmanifest'].map(get));
const entry = /<script[^>]+src="(\/assets\/[^"]+\.js)"/i.exec(page.body)?.[1];
const bundle = entry ? await get(entry) : null;
console.log(JSON.stringify({ health, page: { status: page.status, type: page.type }, worker: { status: worker.status, type: worker.type, install: worker.body.includes('install') }, version, manifest, bundle: bundle && { status: bundle.status, type: bundle.type } }));
`;

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const ref = (name) => `${name}:${opts.tag}`;
  if (!opts.useExisting) {
    log('building the final images with their checks (docker compose build)');
    execFileSync('docker', ['compose', '--project-directory', ROOT, '--file', join(ROOT, 'compose.yml'), '--env-file', '/dev/null', 'build', ...IMAGES.map((i) => i.service)], {
      stdio: 'inherit',
      timeout: 3_600_000,
      env: { ...process.env, IMAGE_TAG: opts.tag, COMPOSE_PROFILES: 'postgres,s3' },
    });
  }

  for (const img of IMAGES) {
    const inspect = JSON.parse(docker('image', 'inspect', ref(img.name)))[0];
    assert.ok(inspect?.Config?.Healthcheck?.Test?.length, `${img.name}: the image keeps its HEALTHCHECK`);
    const marker = spawnSync('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'cat', ref(img.name), img.marker], { encoding: 'utf8' });
    assert.equal(marker.status, 0, `${img.name}: the marker of its checks (${img.marker}) is in the image`);
    for (const path of FORBIDDEN[img.service] ?? []) {
      const r = spawnSync('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'sh', ref(img.name), '-c', `test ! -e ${path}`]);
      assert.equal(r.status, 0, `${img.name}: ${path} must not be in the final image`);
    }
    log(`${img.name}: HEALTHCHECK, «${marker.stdout.trim()}», no sources or development tools`);
    for (const spec of RUN_AS[img.service] ?? []) {
      const r = spawnSync('docker', ['run', '--rm', '--network', 'none', '--user', '0', '--entrypoint', 'run-as', ref(img.name), spec, 'id', '-u'], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${img.name}: run-as ${spec} failed\n${r.stderr}`);
      assert.equal(r.stdout.trim(), '1000', `${img.name}: run-as ${spec} runs as uid 1000`);
    }
    if (RUN_AS[img.service]) log(`${img.name}: run-as drops root (${RUN_AS[img.service].join(', ')})`);
  }

  // backend: the bundle parses and its command line answers
  docker('run', '--rm', '--network', 'none', '--entrypoint', 'node', ref('action-plan-backend'), '--check', '/app/server.mjs');
  const help = spawnSync('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node', ref('action-plan-backend'), '/app/server.mjs', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, `backend --help: ${help.stderr}`);
  assert.match(help.stdout, /serve/);
  assert.match(help.stdout, /migrate/);
  log('action-plan-backend: the bundle is valid and its commands answer');

  // app: the real server, inside its own container
  let cid = '';
  try {
    cid = docker('run', '-d', '--rm', '--network', 'none', '-e', 'ALLOWED_HOSTS=127.0.0.1,localhost', ref('action-plan-app'));
    let probe;
    for (let i = 0; i < 50; i++) {
      probe = spawnSync('docker', ['exec', cid, 'node', '--input-type=module', '-e', APP_PROBE], { encoding: 'utf8', timeout: 10_000 });
      if (probe.status === 0) break;
      await delay(300);
    }
    assert.equal(probe?.status, 0, `the site probe failed: ${probe?.stderr || probe?.error?.message || 'no answer'}`);
    const r = JSON.parse(probe.stdout);
    assert.equal(r.health.status, 200, 'health');
    assert.equal(r.page.status, 200, 'page');
    assert.match(r.page.type, /^text\/html/);
    assert.equal(r.bundle?.status, 200, 'the page references a served bundle');
    assert.match(r.bundle.type, /javascript/);
    assert.equal(r.worker.status, 200, 'service worker');
    assert.ok(r.worker.install, 'the service worker installs');
    assert.equal(r.version.status, 200, 'version.json');
    assert.ok(JSON.parse(r.version.body).build, 'version.json has the build');
    assert.equal(r.manifest.status, 200, 'manifest');
    assert.ok(JSON.parse(r.manifest.body).icons?.length, 'the manifest lists icons');
    log('action-plan-app: health, page, bundle, service worker, version and manifest');
  } finally {
    if (cid) spawnSync('docker', ['stop', '-t', '2', cid]);
  }

  // gateway: renders its configuration with a throw-away key and checks it (upstreams on loopback)
  const nginx = spawnSync(
    'docker',
    [
      'run', '--rm', '--network', 'none', '-e', 'GATEWAY_SECRET=qa-images-key-0123456789-abcdefghijkl', '--entrypoint', 'sh', ref('action-plan-gateway'), '-c',
      ". /docker-entrypoint.d/12-gateway-key.envsh && envsubst \"$(env | cut -d= -f1 | sed 's/^/$/' | tr '\\n' ' ')\" < /etc/nginx/templates/default.conf.template > /etc/nginx/conf.d/default.conf && sed -i 's/ resolve max_fails/ max_fails/; s/^resolver .*$/resolver 127.0.0.1 valid=10s ipv6=off;/; s/server backend:3001/server 127.0.0.1:3001/; s/server app:3000/server 127.0.0.1:3000/' /etc/nginx/conf.d/default.conf && nginx -t",
    ],
    { encoding: 'utf8' },
  );
  assert.equal(nginx.status, 0, `gateway: nginx -t failed\n${nginx.stderr}`);
  log('action-plan-gateway: the configuration renders and nginx -t accepts it');

  // s3: the storage answers its health check
  const s3 = spawnSync(
    'docker',
    ['run', '--rm', '--network', 'none', '--entrypoint', 'sh', ref('action-plan-s3'), '-c', 'mkdir -p /tmp/b /tmp/m && (ROOT_ACCESS_KEY=k ROOT_SECRET_KEY=secret-0123456789 versitygw --port :17070 --health /health posix --sidecar /tmp/m /tmp/b &) && for i in $(seq 1 50); do wget -qO- http://127.0.0.1:17070/health >/dev/null 2>&1 && exit 0; sleep 0.2; done; exit 1'],
    { encoding: 'utf8' },
  );
  assert.equal(s3.status, 0, `s3: versitygw did not answer its health check\n${s3.stderr}`);
  log('action-plan-s3: versitygw answers its health check');
  log('every final image passed');
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  try {
    await main();
  } catch (e) {
    console.error(`[qa:images] ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
