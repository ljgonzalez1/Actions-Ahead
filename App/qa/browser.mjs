import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { credentials, ids } from './fixture.mjs';

const playwright = createRequire(import.meta.url)('playwright');
const origin = process.env.QA_ORIGIN ?? 'http://127.0.0.1:8080';
const results = process.env.QA_RESULTS_DIR ?? 'qa-results';
const smoke = process.argv.includes('--smoke');
const summary = [];

const signInButton = (page) => page.locator('.login-quick-signin:visible, .login-reveal:visible').first();

async function signIn(page) {
  const reveal = signInButton(page);
  await reveal.click();
  await page.locator('input[name="username"]').fill(credentials.username);
  await page.locator('input[name="password"]').fill(credentials.password);
  await page.locator('form.login-form button[type="submit"]').click();
  const chooser = page.getByRole('button', { name: 'Everything', exact: true });
  await chooser.click();
  await page.locator('.topbar-title').waitFor({ state: 'visible' });
}

async function snapshot(page) {
  const response = await page.request.get(`${origin}/api/plan`);
  assert.equal(response.status(), 200);
  return response.json();
}

async function waitForLocalSnapshot(page) {
  await page.waitForFunction(async () => {
    if (!navigator.serviceWorker?.controller) return false;
    const uid = localStorage.getItem('ap:authorized-offline-account');
    if (!uid) return false;
    return new Promise((resolve) => {
      const open = indexedDB.open('action-plan-private-v8');
      open.onerror = () => resolve(false);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('snapshots')) {
          db.close();
          resolve(false);
          return;
        }
        const get = db.transaction('snapshots').objectStore('snapshots').get(uid);
        get.onsuccess = () => { db.close(); resolve(!!get.result?.plan?.offlineAnchor); };
        get.onerror = () => { db.close(); resolve(false); };
      };
    });
  }, undefined, { timeout: 20_000 });
}

async function checkShortcuts(page) {
  for (const row of ['Digit', 'Numpad']) {
    for (const [index, view] of ['diagram', 'board', 'calendar'].entries()) {
      await page.keyboard.press(`Alt+${row}${index + 1}`);
      await page.locator(`.rail [data-section="${view}"][aria-pressed="true"]`).waitFor({ state: 'visible' });
    }
  }
  await page.keyboard.press('Control+Shift+s');
  const settings = page.locator('.rail [data-section="settings"][aria-pressed="true"]');
  await settings.waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  await page.keyboard.press('Control+Shift+e');
  const importDialog = page.getByRole('dialog', { name: 'Upload a plan (YAML)' });
  await importDialog.waitFor({ state: 'visible' });
  page.once('dialog', (dialog) => dialog.accept());
  await page.keyboard.press('Escape');
  await importDialog.waitFor({ state: 'hidden' });
  await page.keyboard.press('Alt+Digit1');
  await page.locator('[data-node="OFFLINE"]').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menu').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });
}

async function checkPublicShare(browser, owner) {
  const response = await owner.request.post(`${origin}/api/shares`, { data: { tabs: ['*'], label: 'Browser QA' } });
  assert.equal(response.status(), 200);
  const { share } = await response.json();
  const visitor = await browser.newContext({ locale: 'en-GB', reducedMotion: 'reduce' });
  const viewer = await visitor.newPage();
  try {
    await viewer.goto(`${origin}/shr/${share.token}`);
    await viewer.locator('.share-title').waitFor({ state: 'visible' });
    assert.equal(await viewer.locator('.share-title').innerText(), 'QA Fixture');
    assert.equal((await viewer.request.get(`${origin}/api/auth/me`)).status(), 401);
    await viewer.reload();
    await viewer.locator('.share-app').waitFor({ state: 'visible' });
    assert.equal(await viewer.locator('.rail').count(), 0);
    assert.equal((await owner.request.delete(`${origin}/api/shares/${share.id}`)).status(), 204);
    await viewer.reload();
    await viewer.locator('.share-app').waitFor({ state: 'hidden' });
    await viewer.locator('.center-screen .empty-card').waitFor({ state: 'visible' });
  } finally {
    await visitor.close();
  }
}

async function checkCalendar(page, name) {
  await page.keyboard.press('Alt+Digit3');
  const bar = page.locator('.agenda-bar');
  await bar.waitFor({ state: 'visible' });
  const year = new Date().getUTCFullYear() + 1;
  await bar.locator('input[type="date"]').fill(`${year}-12-15`);
  await bar.getByRole('button', { name: 'Next month' }).click();
  const date = `${year + 1}-01-17`;
  await page.locator(`[data-agenda-date="${date}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^(Create event|New step)$/ }).click();
  const wizard = page.locator('[role="dialog"].wizard');
  await wizard.waitFor({ state: 'visible' });
  const title = `Calendar fixture (${name})`;
  await wizard.getByLabel('Title', { exact: true }).fill(title);
  await wizard.locator('.wizard-step').filter({ hasText: 'When' }).click();
  assert.equal(await wizard.locator('input[type="date"]').first().inputValue(), date);
  assert.equal(await wizard.locator('input[type="time"]').first().inputValue(), '');
  await wizard.getByRole('button', { name: 'Create', exact: true }).click();
  await wizard.waitFor({ state: 'hidden' });
  const plan = await snapshot(page);
  const created = plan.document.lines.flatMap((line) => line.steps).filter((step) => step.title === title);
  assert.equal(created.length, 1);
  assert.equal(created[0].date, date);
}

async function checkSaveShortcut(page) {
  await page.locator('.rail [data-section="notes"]').click();
  await page.getByRole('button', { name: 'New note', exact: true }).click();
  const field = page.locator('.notes .note-text').first();
  await field.fill('One save from Command-S');
  await page.evaluate(() => {
    window.addEventListener('keydown', (event) => {
      if (event.metaKey && event.key.toLowerCase() === 's') {
        document.documentElement.dataset.qaSavePrevented = String(event.defaultPrevented);
      }
    });
  });
  const isSave = (request) => request.method() === 'POST' && /\/api\/notes\/[A-Za-z0-9]{64}$/.test(new URL(request.url()).pathname);
  let saves = 0;
  page.on('request', (request) => { if (isSave(request)) saves++; });
  const saved = page.waitForResponse((response) => isSave(response.request()) && response.ok());
  await field.press('Meta+s');
  await saved;
  await page.locator('.notes .note-card.is-dirty').waitFor({ state: 'hidden' });
  assert.equal(saves, 1);
  assert.equal(await page.locator('html').getAttribute('data-qa-save-prevented'), 'true');
  const response = await page.request.get(`${origin}/api/notes`);
  assert.equal(response.status(), 200);
  assert.equal((await response.json()).notes.filter((note) => note.body === 'One save from Command-S').length, 1);
}

async function checkDelayedLogout(page) {
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/auth/logout', async (route) => {
    held.resolve();
    await release.promise;
    await route.continue();
  });
  const started = page.waitForRequest('**/api/auth/logout');
  await page.locator('.rail button[title="Account"]').click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  const reveal = signInButton(page);
  try {
    await started;
    await held.promise;
    await reveal.waitFor({ state: 'visible' });
    assert.equal(await reveal.isDisabled(), true, 'new sign-in waits for the held logout');
  } finally {
    release.resolve();
  }
  await signIn(page);
  assert.equal((await page.request.get(`${origin}/api/auth/me`)).status(), 200);
}

async function openColdOffline(context, page) {
  await waitForLocalSnapshot(page);
  await context.setOffline(true);
  await page.close();
  const cold = await context.newPage();
  await cold.goto(origin);
  await cold.locator('.topbar-title').waitFor({ state: 'visible' });
  assert.match(await cold.locator('.topbar-title').innerText(), /QA Fixture/);
  await cold.locator('.conn-notice-lost').waitFor({ state: 'visible' });
  return cold;
}

async function queueProgress(page, title) {
  await page.locator('.bnav [data-section="next"]').click();
  await page.locator('.step-row-main').filter({ hasText: title }).click();
  await page.getByRole('button', { name: 'Mark as done', exact: true }).click();
  await page.getByRole('button', { name: 'Mark as not done', exact: true }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('.conn-notice-slot')?.textContent.includes('(1)'));
}

async function checkSessionExpiry(context, page) {
  // Use the real IndexedDB queue, then expire the browser cookie while it is disconnected.
  await queueProgress(page, 'Offline task');
  await context.clearCookies();
  await context.setOffline(false);
  await signInButton(page).waitFor({ state: 'visible' });
  assert.equal(await page.locator('.topbar-title').count(), 0);
  const replay = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/state/intent') && response.ok());
  await signIn(page);
  await replay;
  assert.equal((await snapshot(page)).nodes[ids.offline].checked, true);
  await page.waitForFunction(() => !document.querySelector('.conn-notice-slot')?.textContent.includes('(1)'));
}

async function checkExpiredReplay(context, page) {
  await context.setOffline(true);
  await queueProgress(page, 'Expired replay task');
  const serverNow = Date.now() + 6 * 60 * 60 * 1000 + 60_000;
  const planRequest = (url) => url.pathname === '/api/plan' && url.searchParams.has('device');
  await page.route(planRequest, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), serverNow } });
  });
  let replayRequests = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/state/intent')) replayRequests++;
  });
  await context.setOffline(false);
  const review = page.locator('.conn-notice-slot').getByText(/^Changes to review \(1\)/);
  await review.waitFor({ state: 'visible' });
  assert.equal(replayRequests, 0);
  assert.notEqual((await snapshot(page)).nodes[ids.expired]?.checked, true);
}

async function runProfile(browserName, mobile = false) {
  const profile = `${browserName}-${mobile ? 'mobile-emulation' : 'desktop'}`;
  const browser = await playwright[browserName].launch({ timeout: 30_000 });
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile,
    hasTouch: mobile,
    locale: 'en-GB',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(15_000);
  const errors = [];
  context.on('page', (tab) => tab.on('pageerror', (error) => errors.push(error.message)));
  await context.tracing.start({ screenshots: true, snapshots: true });
  let page;
  try {
    page = await context.newPage();
    await page.goto(origin);
    if (smoke) {
      await page.locator('.login-tour-link').click();
      const images = page.locator('.login-tour img');
      assert.equal(await images.count(), 3);
      for (const img of await images.all()) {
        await img.scrollIntoViewIfNeeded();
        await img.evaluate((image) => image.decode());
      }
      await signInButton(page).waitFor({ state: 'visible' });
    }
    await signIn(page);
    await page.locator(mobile ? '.bnav' : '.rail').waitFor({ state: 'visible' });
    await page.keyboard.down('Control');
    if (mobile) {
      // The help's hold threshold is 450 ms. Wait past it in the mobile presentation.
      await page.waitForTimeout(700);
      assert.equal(await page.locator('.hotkey-map').count(), 0);
    } else {
      await page.locator('.hotkey-map').waitFor({ state: 'visible' });
    }
    await page.keyboard.up('Control');
    await page.locator('.hotkey-map').waitFor({ state: 'hidden' });
    if (!mobile && !smoke) {
      if (browserName === 'chromium') await checkShortcuts(page);
      await checkCalendar(page, browserName);
      if (browserName === 'chromium') {
        await checkSaveShortcut(page);
        await checkDelayedLogout(page);
      }
    }
    if (browserName === 'chromium') {
      if (!mobile) await checkPublicShare(browser, page);
      await page.locator(mobile ? '.bnav [data-section="diagram"]' : '.rail [data-section="diagram"]').click();
      page = await openColdOffline(context, page);
      if (mobile && !smoke) {
        await checkSessionExpiry(context, page);
        await checkExpiredReplay(context, page);
      }
    }
    assert.deepEqual(errors, []);
    summary.push({ profile, browserVersion: browser.version(), result: 'passed' });
    console.log(`${profile} ${browser.version()}: passed`);
    await context.tracing.stop();
  } catch (error) {
    if (page && !page.isClosed()) await page.screenshot({ path: join(results, `${profile}.png`), timeout: 3_000 }).catch(() => undefined);
    await context.tracing.stop({ path: join(results, `${profile}.zip`) });
    summary.push({ profile, browserVersion: browser.version(), result: 'failed', error: error.message, pageErrors: errors });
    throw error;
  } finally {
    await browser.close();
  }
}

async function captureLandingDemo() {
  const browser = await playwright.chromium.launch({ timeout: 30_000 });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-GB', timezoneId: 'UTC', colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(origin);
    await signIn(page);
    const future = new Date();
    future.setUTCMonth(future.getUTCMonth() + 1, 1);
    const month = future.toISOString().slice(0, 7);
    const text = `format: 8
plan: { title: Community garden, timezone: UTC }
lines:
  - id: SITE
    name: Garden site
    color: teal
    steps:
      - { id: SITE_MAP, title: Map the garden, requires: none, state: done }
      - { id: SITE_ACCESS, title: Confirm access, requires: SITE_MAP, state: { phase: doing }, date: "${month}-07" }
  - id: TOOLS
    name: Tools and plants
    color: blue
    steps:
      - { id: TOOLS_LIST, title: List tools and seedlings, requires: SITE_MAP, state: done }
      - { id: TOOLS_ORDER, title: Order seedlings, requires: TOOLS_LIST, date: "${month}-10" }
  - id: CREW
    name: Volunteers
    color: orange
    steps:
      - { id: CREW_CALL, title: Invite volunteers, requires: SITE_MAP, state: { phase: doing } }
      - { id: CREW_DAY, title: Planting day, requires: SITE_ACCESS and TOOLS_ORDER and CREW_CALL, date: "${month}-20" }
`;
    const preview = await page.request.post(`${origin}/api/plan/upload/preview`, { data: { text, intent: 'replace' } });
    assert.equal(preview.status(), 200, await preview.text());
    const { token } = await preview.json();
    const applied = await page.request.post(`${origin}/api/plan/upload/apply`, { data: { text, intent: 'replace', token, confirmations: ['replace-plan', 'lose-content'] } });
    assert.equal(applied.status(), 200, await applied.text());
    await page.reload();
    await page.locator('.topbar-title').filter({ hasText: 'Community garden' }).waitFor();
    const directory = join(results, 'landing');
    await mkdir(directory, { recursive: true });
    for (const [index, view] of ['diagram', 'board', 'calendar'].entries()) {
      await page.keyboard.press(`Alt+Digit${index + 1}`);
      await page.locator(`.rail [data-section="${view}"][aria-pressed="true"]`).waitFor();
      if (view === 'diagram') await page.locator('[data-node="SITE_MAP"]').waitFor();
      if (view === 'board') await page.locator('.board-step-title').filter({ hasText: 'Planting day' }).waitFor();
      if (view === 'calendar') {
        await page.locator('.agenda-bar input[type="date"]').fill(`${month}-15`);
        await page.locator(`[data-agenda-date="${month}-20"]`).waitFor();
      }
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.screenshot({ path: join(directory, `${view}.jpg`), quality: 88, animations: 'disabled' });
    }
  } finally {
    await browser.close();
  }
}

await mkdir(results, { recursive: true });
try {
  for (const browserName of smoke ? ['chromium'] : ['chromium', 'firefox', 'webkit']) await runProfile(browserName);
  if (!smoke) {
    await runProfile('chromium', true);
    await captureLandingDemo();
  }
} finally {
  await writeFile(join(results, 'browsers.json'), `${JSON.stringify(summary, null, 2)}\n`);
}
