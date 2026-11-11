#!/usr/bin/env node
/**
 * Smoke the two real final runtime images. Without --use-existing, build them
 * from the current source first, so this command also works independently.
 * CI may pass --use-existing after its explicit, gated image builds.
 * No test results are inferred from the local `npm run build` output.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
      '--target', 'app', '--tag', service.image, root,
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
docker('run', '--rm', '--entrypoint', 'node', 'action-plan-api:qa', '--check', '/app/server.mjs');
let cid = '';
try {
  cid = docker('run', '-d', '--rm', '-p', '127.0.0.1::3000', '-e', 'ALLOWED_HOSTS=127.0.0.1,localhost', 'action-plan-web:qa');
  const portOutput = docker('port', cid, '3000/tcp');
  const port = Number(/:(\d+)\s*$/.exec(portOutput)?.[1]);
  assert.ok(Number.isInteger(port) && port > 0, `Invalid docker port ${portOutput}`);
  let response = null;
  for (let i = 0; i < 50; i++) {
    try {
      response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) break;
    } catch { /* container may still start */ }
    await delay(200);
  }
  assert.equal(response?.status, 200, 'Final web image must answer its real health URL');
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.match(body, /<html\b/i);
  console.log('Final images: API entrypoint syntax and real web health/page smoke passed');
} finally {
  if (cid) { try { docker('stop', cid); } catch { /* best-effort cleanup */ } }
}
