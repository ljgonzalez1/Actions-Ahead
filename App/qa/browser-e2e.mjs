#!/usr/bin/env node
/** Real Chromium browser (WebDriver), no mock DOM or JS-only simulation. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
if (process.env.QA_REAL_INFRA !== 'isolated-action-plan-qa-v1' || process.env.QA_SMTP_HOST !== 'qa-smtp') {
  throw Error('Browser QA must run in the isolated Compose fixture');
}
const driver = 'http://qa-browser:4444';
const app = 'http://qa-runner:3000';
const web = spawn('node', ['web/serve/server.mjs', 'web/dist'], {
  env: { ...process.env, PORT: '3000', ALLOWED_HOSTS: 'qa-runner', PUBLIC_URL: app }, stdio: 'inherit',
});
let session = '';
async function call(path, method = 'GET', json) {
  const response = await fetch(driver + path, { method, headers: { 'content-type': 'application/json' }, ...(json === undefined ? {} : { body: JSON.stringify(json) }) });
  // DELETE /session commonly returns HTTP 204 with no JSON body.
  const content = await response.text();
  const data = content ? JSON.parse(content) : { value: null };
  if (!response.ok || data.value?.error) throw Error(`WebDriver ${method} ${path}: ${JSON.stringify(data.value).slice(0, 450)}`);
  return data.value;
}
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const [status, site] = await Promise.all([fetch(driver + '/status'), fetch(app + '/healthz')]);
      ready = status.ok && site.ok && (await status.json()).value?.ready === true;
    } catch { /* services still starting */ }
    if (ready) break;
    await delay(500);
  }
  assert.ok(ready, 'Selenium and the built web server must both respond');
  const created = await call('/session', 'POST', { capabilities: { alwaysMatch: { browserName: 'chrome', 'goog:chromeOptions': { args: ['--headless=new', '--disable-gpu', '--no-sandbox', '--unsafely-treat-insecure-origin-as-secure=http://qa-runner:3000'] } } } });
  session = created.sessionId;
  assert.ok(session, 'WebDriver session ID required');
  const visit = (url) => call(`/session/${session}/url`, 'POST', { url });
  const script = (code) => call(`/session/${session}/execute/sync`, 'POST', { script: code, args: [] });
  const asyncScript = (code) => call(`/session/${session}/execute/async`, 'POST', { script: code, args: [] });
  await visit(app + '/');
  for (let i = 0; i < 20; i++) {
    const hasContent = await script('return document.body && document.body.textContent.length > 10');
    if (hasContent) break;
    await delay(250);
  }
  assert.equal(await script('return document.readyState'), 'complete');
  assert.equal(await script('return Boolean(document.getElementById("root"))'), true);
  // Selenium runs on an isolated HTTP hostname, not on loopback or HTTPS. Without
  // the explicit origin override, Chromium correctly disables service workers.
  assert.equal(await script('return window.isSecureContext'), true, 'QA browser origin must be trusted for Service Workers');
  assert.equal(await script('return "serviceWorker" in navigator'), true);
  let registered = false;
  for (let i = 0; i < 30; i++) {
    registered = await asyncScript('const done = arguments[arguments.length - 1]; navigator.serviceWorker.getRegistration().then(r => done(Boolean(r && r.scope))).catch(() => done(false));');
    if (registered) break;
    await delay(250);
  }
  if (!registered) {
    // Surface the actual underlying problem instead of presenting an opaque false/true result.
    const diagnosis = await asyncScript(`
      const done = arguments[arguments.length - 1];
      Promise.all([
        fetch('/sw.js', { cache: 'no-store' }).then(r => ({ status: r.status, type: r.headers.get('content-type') })).catch(e => ({ error: String(e) })),
        navigator.serviceWorker.getRegistrations().then(r => r.map(x => ({ scope: x.scope, installing: x.installing?.state, active: x.active?.state }))).catch(e => ({ error: String(e) })),
      ]).then(([worker, registrations]) => done({ worker, registrations, secure: window.isSecureContext, url: location.href, root: Boolean(document.getElementById('root')) }));
    `);
    console.error('PWA service-worker registration diagnostics:', JSON.stringify(diagnosis));
  }
  assert.equal(registered, true, 'Built PWA must actually register its service worker');
  const desktopScreenshot = await call(`/session/${session}/screenshot`);
  assert.ok(typeof desktopScreenshot === 'string' && desktopScreenshot.length > 100, 'Desktop screenshot must be real');
  await call(`/session/${session}/window/rect`, 'POST', { width: 375, height: 667 });
  await visit(app + '/');
  assert.equal(await script('return Boolean(document.getElementById("root"))'), true);
  const mobileScreenshot = await call(`/session/${session}/screenshot`);
  assert.ok(typeof mobileScreenshot === 'string' && mobileScreenshot.length > 100, 'Mobile screenshot must be real');
  console.log('Real Chromium smoke passed: desktop, mobile, mounted root and registered service worker');
} finally {
  if (session) await call(`/session/${session}`, 'DELETE').catch((e) => console.error(e.message));
  web.kill('SIGTERM');
}
