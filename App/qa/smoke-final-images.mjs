#!/usr/bin/env node
/**
 * Smoke the two real final runtime images. Without --use-existing, build them
 * from the current source first, so this command also works independently.
 * CI may pass --use-existing after its explicit, gated image builds.
 * No test results are inferred from the local `npm run build` output.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const docker = (...args) => execFileSync('docker', args, {
  encoding: 'utf8', timeout: 30_000,
}).trim();
const services = [
  { name: 'api', image: 'action-plan-api:qa' },
  { name: 'web', image: 'action-plan-web:qa' },
];

if (!process.argv.includes('--use-existing')) {
  // Building target app also executes the typecheck, tests and measured coverage
  // because the Dockerfile's `build` stage requires the tested marker.
  for (const service of services) {
    console.log(`Building current ${service.name} final image with its full QA gates`);
    execFileSync('docker', [
      'build', '--progress=plain', '--file', `${service.name}/Dockerfile`,
      '--target', 'app', '--tag', service.image, '--build-arg', `AP_TEST_MAX_WORKERS=${Number(process.env.AP_TEST_MAX_WORKERS ?? 8)}`, root,
    ], { stdio: 'inherit', timeout: 1_800_000 });
  }
}
for (const { image } of services) {
  let config;
  try { config = JSON.parse(docker('image', 'inspect', image)); }
  catch {
    throw new Error(`Missing final image ${image}. Run npm run qa:smoke:final (without --use-existing) to build gated images first.`);
  }
  assert.ok(config[0]?.Config?.Healthcheck, `${image} must retain its HEALTHCHECK`);
}

// The API bundle is checked for valid JavaScript; real HTTP operations require
// qa:docker, which provisions PostgreSQL, S3 and two Fastify servers.
docker('run', '--rm', '--pull', 'never', '--network', 'none', '--entrypoint', 'node', 'action-plan-api:qa', '--check', '/app/server.mjs');
const webProbe = String.raw`
const origin = 'http://127.0.0.1:3000';
const request = async (path) => {
  const r = await fetch(origin + path, { signal: AbortSignal.timeout(1500) });
  return { status: r.status, type: r.headers.get('content-type'), body: await r.text() };
};
const [health, page, worker, version, manifest] = await Promise.all(
  ['/healthz', '/', '/sw.js', '/version.json', '/manifest.webmanifest'].map(request),
);
const entryPath = /<script[^>]+src="(\/assets\/[^"]+\.js)"/i.exec(page.body)?.[1];
const entry = entryPath ? await request(entryPath) : null;
console.log(JSON.stringify({ health, page, worker, version, manifest, entry: entry && { status: entry.status, type: entry.type } }));
`;
let cid = '';
try {
  // Only the container's loopback is required. Nothing is published on the host.
  cid = docker('run', '-d', '--rm', '--pull', 'never', '--network', 'none', '-e', 'ALLOWED_HOSTS=127.0.0.1', 'action-plan-web:qa');
  let result;
  for (let i = 0; i < 30; i++) {
    result = spawnSync('docker', ['exec', cid, 'node', '--input-type=module', '-e', webProbe], { encoding: 'utf8', timeout: 5000 });
    if (result.status === 0) break;
    await delay(200);
  }
  assert.equal(result?.status, 0, `Final web probe failed: ${result?.stderr || result?.error?.message || 'no response'}`);
  const { health, page, worker, version, manifest, entry } = JSON.parse(result.stdout);
  assert.equal(health.status, 200, 'Final web image must answer its health URL');
  assert.equal(page.status, 200);
  assert.equal(entry?.status, 200, 'The built HTML must reference a served application bundle');
  assert.match(entry.type, /^text\/javascript/);
  assert.equal(worker.status, 200);
  assert.match(worker.type, /^text\/javascript/);
  assert.match(worker.body, /addEventListener\('install'/);
  assert.equal(version.status, 200);
  assert.ok(JSON.parse(version.body).build);
  assert.equal(manifest.status, 200);
  assert.ok(JSON.parse(manifest.body).icons?.length);
  console.log('Final images: API entrypoint syntax and real web health, bundle and PWA asset smoke passed');
} finally {
  if (cid) { try { docker('stop', cid); } catch { /* best-effort cleanup */ } }
}
