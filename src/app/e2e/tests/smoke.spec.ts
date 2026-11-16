import { expect, request, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';

/**
 * REQ_TEST_E2E smoke tests (Chromium, Firefox, WebKit) of the deployed stack:
 *  · sign-in through the form, and the diagram renders the plan;
 *  · REQ_OFFLINE_OPEN (as far as this revision goes): after a connected load the app opens again
 *    from its cache without network;
 *  · REQ_SHARE_PATH: /shr/{token} opened directly and reloaded, without a session; revoked → gone.
 * The account and its plan are prepared through the API (the same calls any client can make).
 */

const USER = process.env['E2E_USER'] ?? 'ana.perez';
const PASSWORD = process.env['E2E_PASSWORD'] ?? '';
const LINE_NAME = 'Browser test';
const STEP_TITLE = 'Check the plan offline';
const uid = (seed: string): string => (seed.replace(/[^A-Za-z0-9]/g, '') + 'x'.repeat(64)).slice(0, 64);
const LINE = uid('etoeline');
const STEP = uid('etoestep');

async function api(): Promise<APIRequestContext> {
  const ctx = await request.newContext({ baseURL: test.info().project.use.baseURL, extraHTTPHeaders: { 'X-Requested-With': 'plan' } });
  const r = await ctx.post('/api/auth/login', { data: { username: USER, password: PASSWORD } });
  expect(r.status(), 'the API signs the test account in').toBe(200);
  return ctx;
}

/** The plan of the account has the line of the tests, the first steps are done and the language is English */
async function prepareAccount(ctx: APIRequestContext): Promise<void> {
  const op = () => ({ 'X-Op-Id': `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });
  await ctx.put('/api/me/locale', { data: { locale: 'en_US' }, headers: op() });
  await ctx.put('/api/me/prefs', { data: { setup: 'done' }, headers: op() });
  const plan = (await (await ctx.get('/api/plan')).json()) as { rev: number; document: { lines: Array<{ uid: string }> } };
  if (plan.document.lines.some((l) => l.uid === LINE)) return;
  const r = await ctx.post('/api/plan/edit', {
    data: {
      rev: plan.rev,
      ops: [
        { op: 'line.create', uid: LINE, line: { name: LINE_NAME } },
        { op: 'step.create', uid: STEP, line: LINE, step: { title: STEP_TITLE } },
      ],
    },
    headers: op(),
  });
  expect(r.status(), await r.text()).toBe(200);
}

/** The step of the tests drawn on screen (its title is wrapped over lines; <title> and <desc> copies are hidden) */
const stepOnScreen = (page: Page) => page.getByText('Check the plan', { exact: false }).filter({ visible: true }).first();

async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('button.login-reveal').first().click();
  await page.locator('input[name="username"]').fill(USER);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('.diagram-wrap')).toBeVisible();
}

/**
 * WebKit runs with service workers blocked (playwright.config.ts: once a service worker claims the
 * page, Playwright's WebKit on Linux reloads it and stops answering the test driver). The offline
 * specs need a service worker: they run in Chromium and Firefox.
 */

test.beforeAll(async () => {
  const ctx = await api();
  await prepareAccount(ctx);
  await ctx.dispose();
});

test('sign-in through the form, and the diagram renders the plan', async ({ page }) => {
  await signIn(page);
  await expect(page.locator('.diagram-wrap svg.diagram-layer').first()).toBeAttached();
  await expect(stepOnScreen(page)).toBeVisible();
  // The line is there with its full name (its header shows it shortened)
  await expect(page.getByRole('button', { name: new RegExp(LINE_NAME) }).first()).toBeAttached();
});

/** How long the service worker may take to be ready, and to control the page */
const SW_READY_MS = 10_000;
const SW_CONTROL_MS = 20_000;

async function goOfflineAfterConnectedLoad(page: Page, context: BrowserContext, browserName: string): Promise<void> {
  test.skip(browserName === 'webkit', 'WebKit runs with service workers blocked (see playwright.config.ts)');
  await signIn(page);
  await expect(stepOnScreen(page)).toBeVisible();
  // The service worker must control the page before the network goes away. A page loaded before its
  // worker activated is controlled after a reload; a worker that never takes control is a failure
  // (bounded wait), never a silent skip
  const control = () =>
    page.evaluate(async (waitMs) => {
      if (!('serviceWorker' in navigator)) return 'unsupported';
      const ready = await Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), waitMs))]);
      if (!ready) return 'no-worker';
      return navigator.serviceWorker.controller ? 'controlled' : 'not-controlled';
    }, SW_READY_MS);
  if ((await control()) === 'not-controlled') {
    await page.reload();
    await expect(stepOnScreen(page)).toBeVisible();
  }
  await expect.poll(control, { timeout: SW_CONTROL_MS, message: `${browserName}: the service worker controls the page` }).toBe('controlled');
  await context.setOffline(true);
  await page.reload();
}

test('offline: after a connected load, the app itself opens again from the cache of its service worker', async ({ page, context, browserName }) => {
  await goOfflineAfterConnectedLoad(page, context, browserName);
  // The page and its code come from the cache: the app renders (no browser error page)
  await expect(page.locator('#root > *').first()).toBeAttached({ timeout: 30_000 });
  await context.setOffline(false);
});

test('REQ_OFFLINE_OPEN: after a connected load, the plan is visible again without network', async ({ page, context, browserName }) => {
  test.info().annotations.push({ type: 'requirement', description: 'REQ_OFFLINE_OPEN (offline area): passes once the copy of the plan is kept for offline use' });
  await goOfflineAfterConnectedLoad(page, context, browserName);
  await expect(stepOnScreen(page)).toBeVisible({ timeout: 30_000 });
  await context.setOffline(false);
});

test('/shr/{token}: opened directly and reloaded without a session; revoked, it is gone', async ({ browser }) => {
  const ctx = await api();
  const created = (await (await ctx.post('/api/shares', { data: { tabs: ['*'], label: 'E2E' }, headers: { 'X-Op-Id': `e2e-share-${Date.now()}` } })).json()) as { share: { id: number; token: string; url: string | null } };
  const token = created.share.token;
  expect(token).toMatch(/^[a-z0-9]{16}$/);
  const visitor = await browser.newContext();
  const page = await visitor.newPage();
  await page.goto(`/shr/${token}`);
  await expect(page.locator('.share-title')).toBeVisible();
  await expect(stepOnScreen(page)).toBeVisible();
  await page.reload();
  await expect(page.locator('.share-title')).toBeVisible();
  await expect(stepOnScreen(page)).toBeVisible();
  // Revoked: the next check of the open view (or a reload) empties the screen
  await ctx.post(`/api/shares/${created.share.id}/revoke`, { data: {}, headers: { 'X-Op-Id': `e2e-revoke-${Date.now()}` } });
  await page.reload();
  await expect(page.locator('.empty-card h1')).toBeVisible();
  await expect(page.getByText('Check the plan', { exact: false })).toHaveCount(0);
  // A malformed token under /shr/ is a shared view too («not available»), never the sign-in
  await page.goto('/shr/NOT-A-TOKEN');
  await expect(page.locator('.empty-card h1')).toBeVisible();
  await visitor.close();
  await ctx.dispose();
});
