#!/usr/bin/env node
/** Exercise the built web app through nginx and the disposable API in real Chromium. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserReport, readBrowserConsole } from './browser-observability.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const { QA_REAL_INFRA, QA_SMTP_HOST, QA_BROWSER_USER, QA_BROWSER_PASSWORD,
  QA_BROWSER_ADMIN_USER, QA_BROWSER_ADMIN_PASSWORD, QA_BROWSER_SHARE } = process.env;
if (QA_REAL_INFRA !== 'isolated-action-plan-qa-v1' || QA_SMTP_HOST !== 'qa-smtp' ||
    !QA_BROWSER_USER || !QA_BROWSER_PASSWORD || !QA_BROWSER_ADMIN_USER || !QA_BROWSER_ADMIN_PASSWORD ||
    !/^[a-z0-9]{16}$/.test(QA_BROWSER_SHARE ?? '')) {
  throw Error('Browser QA requires the live disposable Compose fixture');
}

const driver = 'http://qa-browser:4444';
const app = 'http://qa-gateway:8080';
const fixture = mkdtempSync(join(tmpdir(), 'ap-qa-web-'));
let web;
let session = '';
const evidence = new BrowserReport({ origin: app, secrets: [QA_BROWSER_PASSWORD, QA_BROWSER_ADMIN_PASSWORD, QA_BROWSER_SHARE], root: 'reports/browser' });
let captureFailure = null;

async function call(path, method = 'GET', json) {
  const response = await fetch(driver + path, {
    method, headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(35_000),
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  });
  const content = await response.text();
  const data = content ? JSON.parse(content) : { value: null };
  if (!response.ok || data.value?.error) {
    throw Error(`WebDriver ${method} ${path}: ${JSON.stringify(data.value).slice(0, 600)}`);
  }
  return data.value;
}

async function waitFor(description, condition, timeout = 15_000) {
  const until = Date.now() + timeout;
  do {
    if (await condition()) return;
    await delay(200);
  } while (Date.now() < until);
  throw Error(`Chromium QA timed out waiting for ${description}`);
}

try {
  cpSync('web/dist', fixture, { recursive: true });
  web = spawn(process.execPath, ['web/serve/server.mjs', fixture], {
    env: { NODE_ENV: 'production', PORT: '38652', ALLOWED_HOSTS: 'qa-gateway', PUBLIC_URL: app, ALLOW_INDEXING: 'false' },
    stdio: 'inherit',
  });
  await once(web, 'spawn');
  await waitFor('Selenium, the web server and the API', async () => {
    if (web.exitCode !== null) throw Error(`QA web server exited with code ${web.exitCode}`);
    try {
      const [selenium, site, api] = await Promise.all(['/status', '/healthz', '/api/health'].map((path) =>
        fetch((path === '/status' ? driver : app) + path, { signal: AbortSignal.timeout(2_000) })));
      return selenium.ok && site.ok && api.ok && (await selenium.json()).value?.ready === true;
    } catch {
      return false;
    }
  }, 30_000);

  const created = await call('/session', 'POST', { capabilities: { alwaysMatch: {
    browserName: 'chrome',
    'goog:chromeOptions': {
      args: ['--headless=new', '--disable-gpu', '--no-sandbox', '--force-prefers-reduced-motion',
        `--unsafely-treat-insecure-origin-as-secure=${app}`],
      prefs: { 'intl.accept_languages': 'es-CL,es' },
    },
    'goog:loggingPrefs': { browser: 'ALL' },
  } } });
  session = created.sessionId;
  assert.ok(session, 'WebDriver session ID required');
  const browser = (path, method, json) => call(`/session/${session}${path}`, method, json);
  const visit = (url) => browser('/url', 'POST', { url });
  const script = (code) => browser('/execute/sync', 'POST', { script: code, args: [] });
  const asyncScript = (code) => browser('/execute/async', 'POST', { script: code, args: [] });
  const find = async (selector) => (await browser('/element', 'POST', { using: 'css selector', value: selector }))['element-6066-11e4-a52e-4f735466cecf'];
  const type = (element, value) => browser(`/element/${element}/value`, 'POST', { text: value });
  const cdp = (cmd, params = {}) => browser('/goog/cdp/execute', 'POST', { cmd, params });
  const consoleLogs = () => readBrowserConsole(browser);

  await cdp('Profiler.enable');
  await cdp('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  let viewStartedAt = Date.now();
  const beginView = () => { viewStartedAt = Date.now(); };
  const captureView = async (name) => {
    const metrics = await script(`
      const nav = performance.getEntriesByType('navigation')[0];
      const resources = performance.getEntriesByType('resource');
      return {
        loadMs: Math.max(0, nav?.loadEventEnd || nav?.duration || 0),
        navigationStartMs: performance.timeOrigin,
        resourceCount: resources.length,
        resourceTransferBytes: resources.reduce((n,r) => n + (r.transferSize || 0), 0),
        documentUrl: location.href,
      };
    `);
    const coverage = await cdp('Profiler.takePreciseCoverage');
    evidence.addCoverage(coverage.result);
    const logs = await consoleLogs();
    evidence.addConsole(logs);
    evidence.screenshot(name, await browser('/screenshot'));
    evidence.record(name, metrics, Math.max(0, Date.now() - viewStartedAt));
    console.log(`[browser-qa] ${name}: ready=${evidence.views.at(-1).viewReadyMs}ms resources=${metrics.resourceCount}`);
  };
  captureFailure = async () => {
    const logs = await consoleLogs().catch(() => []);
    evidence.addConsole(logs);
    // A failure after login must not overwrite the successful login screenshot.
    try { evidence.failureScreenshot(await browser('/screenshot')); } catch { /* diagnostic only */ }
  };

  const mounted = (selector) => script(`return Boolean(document.querySelector(${JSON.stringify('#root ' + selector)}));`);
  const hasWorker = () => asyncScript(`
    const done = arguments[arguments.length - 1];
    navigator.serviceWorker.getRegistration().then(reg =>
      done(reg?.scope === location.origin + '/' && reg.active?.state === 'activated' &&
        navigator.serviceWorker.controller?.scriptURL === location.origin + '/sw.js')
    ).catch(() => done(false));
  `);

  await browser('/window/rect', 'POST', { width: 1366, height: 900 });
  await visit(app + '/');
  assert.equal(await script('return window.isSecureContext'), true);
  assert.equal(await script('return "serviceWorker" in navigator'), true);
  await waitFor('the React sign-in view and the splash to close', async () =>
    await mounted('main.login .login-card') && await script('return !document.getElementById("splash")'));
  assert.equal(await script('return document.documentElement.lang'), 'es-CL');
  await waitFor('an activated service worker controlling the production page', hasWorker);
  await captureView('login');
  beginView();

  const signIn = await find('.login-reveal[aria-controls]');
  await browser(`/element/${signIn}/click`, 'POST', {});
  await waitFor('focus on the username field', () => script('return document.activeElement?.name === "username"'));
  const username = await find('.login-form [name="username"]');
  const password = await find('.login-form [name="password"]');
  await type(username, QA_BROWSER_USER + '\uE004'); // WebDriver Tab.
  assert.equal(await script('return document.activeElement?.name'), 'password');
  await type(password, 'wrong-qa-password\uE007'); // WebDriver Enter.
  await waitFor('the localized invalid-credentials error', () =>
    script('return document.querySelector(".login-form [role=alert]")?.textContent.includes("Usuario o contraseña incorrectos.")'));
  await browser(`/element/${password}/clear`, 'POST', {});
  await type(password, QA_BROWSER_PASSWORD + '\uE007');
  await waitFor('the authenticated plan rendered by React', () => mounted('.app-shell.is-wide'));
  const title = await script('return document.querySelector(".app-main h1")?.textContent');
  assert.ok(title, 'The signed-in plan has a title');
  await captureView('desktop');
  beginView();

  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 667, deviceScaleFactor: 1, mobile: true });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await waitFor('the compact plan at a phone viewport', () => mounted('.app-shell.is-compact'));
  assert.equal(await script('return window.innerWidth'), 375);
  assert.equal(await script('return navigator.maxTouchPoints'), 1);
  assert.equal(await script('return document.querySelector(\'meta[name="viewport"]\')?.content.includes("viewport-fit=cover")'), true);
  await captureView('mobile');
  beginView();

  // Wait for the actual persisted snapshot before starting a fresh navigation offline.
  await waitFor('the signed-in account snapshot in IndexedDB', () => asyncScript(`
    const done = arguments[arguments.length - 1];
    const uid = localStorage.getItem('ap:authorized-offline-account');
    const request = indexedDB.open('action-plan-private-v8');
    request.onerror = () => done(false);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('snapshots') || !uid) { db.close(); done(false); return; }
      const snapshot = db.transaction('snapshots').objectStore('snapshots').get(uid);
      snapshot.onsuccess = () => { db.close(); done(snapshot.result?.user?.uid === uid); };
      snapshot.onerror = () => { db.close(); done(false); };
    };
  `));
  await cdp('Network.enable');
  await cdp('Network.setCacheDisabled', { cacheDisabled: true });
  const network = (offline) => cdp('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const onlineTimeOrigin = await script('return performance.timeOrigin');
  try {
    await network(true);
    await visit(app + '/?qa=offline');
    assert.notEqual(await script('return performance.timeOrigin'), onlineTimeOrigin);
    assert.equal(await script('return navigator.onLine'), false);
    await waitFor('a new offline page with the cached authenticated plan', () => mounted('.app-shell.is-compact'));
    assert.equal(await script('return document.querySelector(".app-main h1")?.textContent'), title);
    assert.equal(await hasWorker(), true);
    await captureView('offline');
  } finally {
    await network(false);
  }

  // Change the worker bytes in the disposable copy and verify activation and cache replacement.
  const path = join(fixture, 'sw.js');
  const worker = readFileSync(path, 'utf8');
  const oldBuild = JSON.parse(readFileSync(join(fixture, 'version.json'), 'utf8')).build;
  const oldCache = `action-plan-app-${oldBuild}`;
  const newCache = `${oldCache}-qa-update`;
  const changed = worker.replace(`'-app-${oldBuild}'`, `'-app-${oldBuild}-qa-update'`)
    .replace(`'-runtime-${oldBuild}'`, `'-runtime-${oldBuild}-qa-update'`);
  assert.notEqual(changed, worker);
  writeFileSync(path, changed);
  for (const suffix of ['.br', '.gz']) rmSync(path + suffix, { force: true });
  await script('void navigator.serviceWorker.getRegistration().then(reg => reg.update()).catch(console.error);');
  await waitFor('the updated worker to take over and remove the prior app cache', () => asyncScript(`
    const done = arguments[arguments.length - 1];
    caches.keys().then(keys => done(keys.includes(${JSON.stringify(newCache)}) &&
      !keys.includes(${JSON.stringify(oldCache)}) && navigator.serviceWorker.controller?.state === 'activated')).catch(() => done(false));
  `));

  // Exercise a real cookie-based logout and login against the disposable gateway.
  // A successful initial sign-in does not establish that later authentication still works.
  const logoutStatus = await asyncScript(`
    const done = arguments[arguments.length - 1];
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
      .then(res => done(res.status)).catch(() => done(-1));
  `);
  assert.equal(logoutStatus, 204, 'The gateway must accept same-origin logout and clear the server cookie');
  await visit(app + '/');
  await waitFor('the actual sign-in view after cookie-based logout', async () =>
    await mounted('main.login .login-card') && await script('return !document.getElementById("splash")'));
  const again = await find('.login-reveal[aria-controls]');
  await browser(`/element/${again}/click`, 'POST', {});
  const newUsername = await find('.login-form [name="username"]');
  const newPassword = await find('.login-form [name="password"]');
  await type(newUsername, QA_BROWSER_USER);
  await type(newPassword, QA_BROWSER_PASSWORD + '\uE007');
  await waitFor('re-authentication after a successful logout', () => mounted('.app-shell.is-compact'));
  assert.equal(await script('return document.querySelector(".app-main h1")?.textContent'), title);

  // Regression: switching between two distinct accounts must keep working after logout,
  // including after a second switch back to the administrator. Exercise real cookie
  // replacement through the same-origin gateway; neither password is printed to logs.
  const switching = await asyncScript(`
    const done = arguments[arguments.length - 1];
    const admin = ${JSON.stringify({ username: QA_BROWSER_ADMIN_USER, password: QA_BROWSER_ADMIN_PASSWORD })};
    const user = ${JSON.stringify({ username: QA_BROWSER_USER, password: QA_BROWSER_PASSWORD })};
    const actual = [];
    async function logout() {
      const res = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      if (res.status !== 204) throw Error('logout:' + res.status);
    }
    async function login(person) {
      const response = await fetch('/api/auth/login', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(person),
      });
      if (response.status !== 200) throw Error('login:' + response.status);
      const session = await fetch('/api/auth/me', { credentials: 'same-origin' });
      if (session.status !== 200) throw Error('session:' + session.status);
      const body = await session.json();
      if (body.user?.username !== person.username) throw Error('wrong-session-owner');
      actual.push(body.user.username);
    }
    (async () => {
      await logout();
      await login(admin);
      await logout();
      await login(user);
      await logout();
      await login(admin);
      await logout();
      await login(user); // Restore the browser fixture for subsequent checks.
      return actual;
    })().then(done).catch((e) => done({ error: e.message }));
  `);
  assert.deepEqual(switching, [QA_BROWSER_ADMIN_USER, QA_BROWSER_USER, QA_BROWSER_ADMIN_USER, QA_BROWSER_USER],
    'Admin/user/admin/user account switching must retain the requested authenticated identity');

  // Clear the session cookie before opening the public read-only view.
  await browser('/cookie', 'DELETE');
  beginView();
  await visit(`${app}/shr/${QA_BROWSER_SHARE}`);
  await waitFor('a shared plan rendered without a session cookie', () => mounted('.share-app .share-title'));
  assert.equal(await script('return document.querySelector(".share-title")?.textContent'), title);
  await captureView('shared');
  const browserReport = evidence.finish();
  mkdirSync('reports', { recursive: true });
  writeFileSync('reports/coverage-browser.json', JSON.stringify(browserReport, null, 2) + '\n');
  console.log('[browser-qa] Chromium function execution coverage:', JSON.stringify(browserReport.coverage));
  console.log('Chromium passed: React sign-in, keyboard focus, localized errors, desktop/compact, offline plan, worker activation/update, logout/relogin, admin/user/admin account switching and public share');
 } catch (error) {
  if (session && captureFailure) await captureFailure().catch(() => {});
  mkdirSync('reports', { recursive: true });
  const diagnostic = evidence.partial(error);
  writeFileSync('reports/coverage-browser.json', JSON.stringify(diagnostic, null, 2) + '\n');
  mkdirSync('reports/browser', { recursive: true });
  writeFileSync('reports/browser/failure-console.json', JSON.stringify({
    error: diagnostic.error, console: diagnostic.console,
  }, null, 2) + '\n');
  // WebDriver errors may contain private URLs or bearer values. The raw error is
  // already captured in a redacted report; never print it in CI stack traces.
  throw new Error(diagnostic.error);
} finally {
  if (session) await call(`/session/${session}`, 'DELETE').catch((error) => console.error(evidence.partial(error).error));
  if (web?.pid && web.exitCode === null && web.signalCode === null) {
    const stopped = once(web, 'exit');
    web.kill('SIGTERM');
    await stopped;
  }
  rmSync(fixture, { recursive: true, force: true });
}
