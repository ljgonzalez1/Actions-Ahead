import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverFile = resolve(fileURLToPath(new URL('../../web/serve/server.mjs', import.meta.url)));
const reservePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});

async function startWeb(origin) {
  const dir = mkdtempSync(join(tmpdir(), 'action-plan-ha-web-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html lang="en"><body>Action Plan</body></html>');
  writeFileSync(join(dir, 'seo.json'), JSON.stringify({ fallback: 'en_GB', locales: {} }));
  const port = await reservePort();
  const child = spawn(process.execPath, [serverFile, dir], { env: { ...process.env, PORT: String(port), API_PUBLIC_URL: origin, ALLOWED_HOSTS: 'localhost,127.0.0.1', PUBLIC_URL: 'https://plan.example.net' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (child.exitCode !== null) throw Error('Web process exited unexpectedly');
      try { const response = await fetch(`${base}/readyz`, { signal: AbortSignal.timeout(200) }); if (response.ok) return { child, dir, base }; } catch { /* startup */ }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw Error('Web server failed readiness');
  } catch (e) { child.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); throw e; }
}

async function withWeb(origin, test) {
  const srv = await startWeb(origin);
  try { await test(srv.base); }
  finally { srv.child.kill('SIGTERM'); rmSync(srv.dir, { recursive: true, force: true }); }
}

describe('web runtime-origin integration (real HTTP server)', () => {
  it('exposes split HTTPS origin in JS without exposing credentials and permits only that origin in CSP', async () => {
    await withWeb('https://api.example.net', async (base) => {
      const runtime = await fetch(`${base}/runtime-config.js`);
      assert.equal(runtime.status, 200);
      assert.match(runtime.headers.get('content-type'), /javascript/);
      assert.equal(runtime.headers.get('cache-control'), 'no-store');
      assert.equal(await runtime.text(), 'window.__ACTION_PLAN_API_ORIGIN__="https://api.example.net";');
      const page = await fetch(`${base}/`);
      const csp = page.headers.get('content-security-policy');
      assert.match(csp, /connect-src 'self' https:\/\/api\.example\.net;/);
      assert.doesNotMatch(csp, /https:\/\/attacker\.example\.net/);
      assert.equal((await fetch(`${base}/api/plan`)).status, 404);
      assert.equal((await fetch(`${base}/readyz`)).status, 200);
    });
  });
  it('preserves same-origin mode without extending CSP or exposing credentials', async () => {
    await withWeb('', async (base) => {
      assert.equal(await (await fetch(`${base}/runtime-config.js`)).text(), 'window.__ACTION_PLAN_API_ORIGIN__="";');
      assert.match((await fetch(`${base}/`)).headers.get('content-security-policy'), /connect-src 'self';/);
    });
  });
});
