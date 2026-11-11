#!/usr/bin/env node
/** Runs startup/syntax smoke over independently built final images. No production credentials. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
for (const image of ['action-plan-api:qa', 'action-plan-web:qa']) {
  const config = JSON.parse(docker('image', 'inspect', image));
  assert.ok(config[0]?.Config?.Healthcheck, `${image} must retain its HEALTHCHECK`);
}
// Final API bundle is checked for valid JavaScript; real HTTP operations are covered by qa:docker
// with two independently wired Fastify servers on real PostgreSQL and S3.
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
} finally { if (cid) { try { docker('stop', cid); } catch { /* best-effort cleanup */ } } }
