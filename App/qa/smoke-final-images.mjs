#!/usr/bin/env node
/** Execute the actual final images without exposing ports or using live credentials. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
const root = fileURLToPath(new URL('../', import.meta.url));
const services = [
  ['api', 'action-plan-api:qa'], ['web', 'action-plan-web:qa'],
  ['gateway', 'action-plan-gateway:qa'], ['storage', 'action-plan-s3:qa'],
];
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
if (!process.argv.includes('--use-existing')) {
  for (const [name, image] of services) {
    console.log(`[prod-smoke] building ${name} (gated)`);
    execFileSync('docker', ['build', '--progress=plain', '--file', `${name}/Dockerfile`, '--target', 'target',
      '--tag', image, '--build-arg', `AP_TEST_MAX_WORKERS=${Number(process.env.AP_TEST_MAX_WORKERS ?? 8)}`, root],
    { stdio: 'inherit', timeout: 2 * 60 * 60 * 1000 });
  }
}
for (const [, image] of services) {
  let inspected;
  try { inspected = JSON.parse(docker('image', 'inspect', image)); }
  catch { throw Error(`Missing final image ${image}. Build the gated production targets first.`); }
  assert.ok(inspected[0]?.Config?.Healthcheck, `${image} lacks HEALTHCHECK`);
  console.log(`[prod-smoke] ${image}: ${inspected[0]?.Size ?? '?'} bytes`);
}
// Check the filesystem of each *target*, not merely its image metadata. These
// probes run without networking, mounts or entrypoint initialization.
for (const [name, image] of services) {
  const expected = {
    api: 'test -s /app/server.mjs && test -s /app/thumbs.worker.mjs && test -d /app/node_modules && test ! -e /app/coverage && test ! -e /app/src && test ! -e /app/package-lock.json',
    web: 'test -s /srv/server.mjs && test -d /srv/dist && test ! -e /srv/node_modules && test ! -e /srv/coverage',
    gateway: 'test -s /etc/nginx/templates/default.conf.template && test -x /docker-entrypoint.d/12-gateway-key.envsh',
    storage: 'test -x /usr/local/bin/storage-entrypoint && test ! -e /builder-verified',
  }[name];
  assert.ok(expected, `No filesystem contract defined for ${name}`);
  docker('run', '--rm', '--pull', 'never', '--network', 'none', '--entrypoint', 'sh', image,
    '-ec', `${expected} && test ! -e /src && test ! -e /qa && test ! -e /.git`);
}
const api = 'action-plan-api:qa';
docker('run', '--rm', '--pull', 'never', '--network', 'none', '--entrypoint', 'node', api, '--check', '/app/server.mjs');
const uids = docker('run', '--rm', '--pull', 'never', '--network', 'none', '--read-only', api, 'node', 'server.mjs', 'uid', '3')
  .split(/\s+/).filter(Boolean);
assert.equal(uids.length, 3, 'CLI must generate exactly three identifiers');
assert.equal(new Set(uids).size, 3, 'CLI identifiers must be unique');
for (const uid of uids) assert.match(uid, /^[a-zA-Z0-9]{64}$/);
const nativeProbe = String.raw`
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { createCanvas } from '@napi-rs/canvas';
await import('pdfjs-dist/legacy/build/pdf.mjs');
const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: '#fff' } }).png().toBuffer();
assert.equal(png.subarray(1, 4).toString(), 'PNG');
const canvas = createCanvas(8, 8);
assert.equal(canvas.width, 8);
const worker = new Worker(new URL('./thumbs.worker.mjs', import.meta.url), { execArgv: [], workerData: { fonts: [] } });
try {
  const response = await Promise.race([
    new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.postMessage({ id: 1, type: 'markdown', data: new TextEncoder().encode('# QA runtime'), maxPages: 1 });
    }),
    new Promise((_, reject) => setTimeout(() => reject(Error('Native thumbnail worker timeout')), 15000)),
  ]);
  assert.equal(response.ok, true);
  assert.equal(Buffer.from(response.thumb).toString('ascii', 0, 4), 'RIFF');
  assert.equal(Buffer.from(response.thumb).toString('ascii', 8, 12), 'WEBP');
} finally { await worker.terminate(); }
console.log('API native libs and WebP thumbnail worker: OK');
`;
// The script is evaluated in the API image's /app, so bare native imports resolve normally.
docker('run', '--rm', '--pull', 'never', '--network', 'none', '--entrypoint', 'node', api,
  '--input-type=module', '-e', nativeProbe);
console.log('[prod-smoke] API bundle, CLI and native worker passed');
// Run the upstream nginx entrypoint (which renders the template), not nginx -t in isolation.
const gatewayDump = docker('run', '--rm', '--pull', 'never', '--network', 'none',
  '-e', 'GATEWAY_SECRET=qa-smoke-placeholder-0123456789-abcdefgh',
  '--entrypoint', '/docker-entrypoint.sh', 'action-plan-gateway:qa', 'nginx', '-T');
for (const pattern of [/upstream api_pool\s*\{/, /upstream web_pool\s*\{/, /location \^~ \/api\//,
  /map \$http_host \$forward_host\s*\{/, /proxy_set_header Host \$forward_host;/,
  /proxy_set_header X-Forwarded-Host \$forward_host;/,
  /client_max_body_size\s+134217728;/, /worker_connections\s+768;/]) {
  assert.match(gatewayDump, pattern, `Missing effective nginx requirement: ${pattern}`);
}
assert.doesNotMatch(gatewayDump, /\$\{[A-Z][A-Z_0-9]*\}/, 'Unexpanded template variable');
docker('run', '--rm', '--pull', 'never', '--network', 'none', '--entrypoint', 'versitygw', 'action-plan-s3:qa', '--version');
console.log('[prod-smoke] Gateway rendered configuration and S3 executable passed');
// A version response alone cannot prove that storage-entrypoint starts a usable S3
// server. Start the *real* runtime with throwaway credentials, writable tmpfs and
// an isolated loopback interface; no host mount or published port is permitted.
let storageCid = '';
try {
  storageCid = docker('run', '-d', '--rm', '--pull', 'never', '--network', 'none',
    '--tmpfs', '/data:size=64m',
    '-e', 'ROOT_ACCESS_KEY=qa-smoke-access',
    '-e', 'ROOT_SECRET_KEY=qa-smoke-secret-0123456789',
    'action-plan-s3:qa');
  let healthy = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    const check = spawnSync('docker', ['exec', storageCid, 'wget', '-qO-', 'http://127.0.0.1:7070/health'],
      { encoding: 'utf8', timeout: 3000 });
    if (check.status === 0) { healthy = true; break; }
    await delay(250);
  }
  assert.ok(healthy, 'Final S3 entrypoint did not serve its health endpoint on isolated loopback');
  console.log('[prod-smoke] S3 runtime entrypoint and live health endpoint passed');
} finally {
  if (storageCid) { try { docker('stop', storageCid); } catch { /* best-effort teardown */ } }
}
const webProbe = String.raw`
const origin = 'http://127.0.0.1:3000';
const request = async path => {
  const r = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(2000) });
  return { status: r.status, type: r.headers.get('content-type'), body: await r.text() };
};
const [health, page, worker, version, manifest] = await Promise.all(
  ['/healthz', '/', '/sw.js', '/version.json', '/manifest.webmanifest'].map(request));
const script = /<script[^>]+src="(\/assets\/[^\"]+\.js)"/i.exec(page.body)?.[1];
const css = /<link(?=[^>]*rel="stylesheet")[^>]*href="([^\"]+\.css)"/i.exec(page.body)?.[1];
const info = JSON.parse(manifest.body);
const icon = info.icons?.find(x => /\.(png|webp|svg)$/i.test(x.src ?? ''))?.src;
const [entry, style, image] = await Promise.all([script, css, icon].map(x => x ? request(x) : null));
console.log(JSON.stringify({ health, page: { status: page.status }, worker, version, manifest: { status: manifest.status },
  entry: entry && { status: entry.status, type: entry.type },
  style: style && { status: style.status, type: style.type },
  icon: image && { status: image.status, type: image.type } }));
`;
let cid = '';
try {
  cid = docker('run', '-d', '--rm', '--pull', 'never', '--network', 'none',
    '-e', 'ALLOWED_HOSTS=127.0.0.1', 'action-plan-web:qa');
  let response;
  for (let i = 0; i < 30; i++) {
    response = spawnSync('docker', ['exec', cid, 'node', '--input-type=module', '-e', webProbe],
      { encoding: 'utf8', timeout: 5000 });
    if (response.status === 0) break;
    await delay(250);
  }
  assert.equal(response?.status, 0, response?.stderr ?? 'Web server not available');
  const { health, page, worker, version, manifest, entry, style, icon } = JSON.parse(response.stdout);
  for (const [name, value] of Object.entries({ health, page, worker, version, manifest, entry, style, icon }))
    assert.equal(value?.status, 200, `Final web ${name} missing`);
  assert.match(entry.type, /javascript/);
  assert.match(style.type, /text\/css/);
  assert.match(icon.type, /image\//);
  assert.match(worker.type, /javascript/);
  assert.match(worker.body, /addEventListener\('install'/);
  assert.ok(JSON.parse(version.body).build);
  console.log('[prod-smoke] Web HTML, JS, CSS, icon, PWA worker and version passed');
} finally { if (cid) { try { docker('stop', cid); } catch { /* cleanup best effort */ } } }
console.log('[prod-smoke] All four production targets passed');
