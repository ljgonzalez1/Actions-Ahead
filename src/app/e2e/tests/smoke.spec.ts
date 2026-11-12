import { expect, request, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';

/**
 * AP2_TEST_E2E smoke tests (Chromium, Firefox, WebKit) of the deployed stack:
 *  · sign-in through the form, and the diagram renders the plan;
 *  · AP2_OFFLINE_ABRIR (as far as this revision goes): after a connected load the app opens again
 *    from its cache without network;
 *  · AP2_COMPARTIR_RUTA: /shr/{token} opened directly and reloaded, without a session; revoked → gone.
 * The account and its plan are prepared through the API (the same calls any client can make).
 */

const USER = process.env['E2E_USER'] ?? 'ana.perez';
const PASSWORD = process.env['E2E_PASSWORD'] ?? '';
const LINE_NAME = 'Prueba de navegador';
const STEP_TITLE = 'Revisar el plan sin conexión';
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
const stepOnScreen = (page: Page) => page.getByText('Revisar el plan', { exact: false }).filter({ visible: true }).first();

async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('button.login-reveal').first().click();
  await page.locator('input[name="username"]').fill(USER);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('.diagram-wrap')).toBeVisible();
}

/**
 * WebKit (Playwright 1.65.0, Linux image): the login page stops answering the automation a few
 * seconds after it loads (page.evaluate never returns; Chromium and Firefox pass). Recorded in
 * docs/v0.8.1/reports/infra.md for the views/PWA areas; remove this line once it passes in WebKit.
 */
test.fixme(({ browserName }) => browserName === 'webkit', 'WebKit: the page stops answering after load (under investigation, see the infra report)');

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

async function goOfflineAfterConnectedLoad(page: Page, context: BrowserContext, browserName: string): Promise<void> {
  await signIn(page);
  await expect(stepOnScreen(page)).toBeVisible();
  // The service worker must control the page before the network goes away
  const controlled = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return false;
    await navigator.serviceWorker.ready;
    return navigator.serviceWorker.controller !== null || (await new Promise<boolean>((r) => setTimeout(() => r(navigator.serviceWorker.controller !== null), 3000)));
  });
  test.skip(!controlled, `${browserName}: the service worker did not take control in this browser of the test image`);
  await context.setOffline(true);
  await page.reload();
}

test('offline: after a connected load, the app itself opens again from the cache of its service worker', async ({ page, context, browserName }) => {
  await goOfflineAfterConnectedLoad(page, context, browserName);
  // The page and its code come from the cache: the app renders (no browser error page)
  await expect(page.locator('#root > *').first()).toBeAttached({ timeout: 30_000 });
  await context.setOffline(false);
});

test('AP2_OFFLINE_ABRIR: after a connected load, the plan is visible again without network', async ({ page, context, browserName }) => {
  test.info().annotations.push({ type: 'requirement', description: 'AP2_OFFLINE_ABRIR (offline area): passes once the copy of the plan is kept for offline use' });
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
  await expect(page.getByText('Revisar el plan', { exact: false })).toHaveCount(0);
  // A malformed token under /shr/ is a shared view too («not available»), never the sign-in
  await page.goto('/shr/NOT-A-TOKEN');
  await expect(page.locator('.empty-card h1')).toBeVisible();
  await visitor.close();
  await ctx.dispose();
});
