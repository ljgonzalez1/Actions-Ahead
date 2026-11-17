import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Shared helpers of the browser tests: the accounts of the throw-away stack, calls to the API as
 * any client makes them, an example plan loaded through the upload route, and the errors a page
 * writes to its console (the real site must not have any).
 */

export const USER = process.env['E2E_USER'] ?? 'ana.perez';
export const PASSWORD = process.env['E2E_PASSWORD'] ?? '';
export const ADMIN = process.env['E2E_ADMIN'] ?? 'admin';
export const ADMIN_PASSWORD = process.env['E2E_ADMIN_PASSWORD'] ?? '';
/** examples/ of the repository (the Docker QA mounts the checkout; the e2e image copies it to /e2e/examples) */
export const EXAMPLES = process.env['E2E_EXAMPLES'] ?? join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..', 'examples');

export const opId = (what = 'e2e') => ({ 'X-Op-Id': `${what}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });

/** An API session of an account (cookie kept by the context) */
export async function apiAs(username = USER, password = PASSWORD): Promise<APIRequestContext> {
  const ctx = await request.newContext({ baseURL: test.info().project.use.baseURL, extraHTTPHeaders: { 'X-Requested-With': 'plan' } });
  const r = await ctx.post('/api/auth/login', { data: { username, password } });
  expect(r.status(), `the API signs ${username} in`).toBe(200);
  return ctx;
}

/** English, the first steps done, no tutorial: the account opens straight on its plan */
export async function settle(ctx: APIRequestContext): Promise<void> {
  await ctx.put('/api/me/locale', { data: { locale: 'en_US' }, headers: opId() });
  await ctx.put('/api/me/prefs', { data: { setup: 'done' }, headers: opId() });
}

/** Replaces the plan of the account with an example of examples/en (through the upload route) */
export async function loadExample(ctx: APIRequestContext, name: string): Promise<void> {
  const text = readFileSync(join(EXAMPLES, 'en', name, 'tasks.yaml'), 'utf8');
  const body = { fileName: 'tasks.yaml', text, intent: 'replace' };
  const preview = await ctx.post('/api/plan/upload/preview', { data: body, headers: opId('preview') });
  expect(preview.status(), await preview.text()).toBe(200);
  const { token } = (await preview.json()) as { token: string };
  // Replacing a plan with content asks for both confirmations (the person ticks them in the app)
  const apply = await ctx.post('/api/plan/upload/apply', { data: { ...body, token, confirmations: ['replace-plan', 'lose-content'] }, headers: opId('apply') });
  expect(apply.status(), await apply.text()).toBe(200);
}

/** Everything a page writes as an error: console errors and uncaught exceptions */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`exception: ${e.message}`));
  return errors;
}

export async function signIn(page: Page, username = USER, password = PASSWORD): Promise<void> {
  await page.goto('/');
  await page.locator('button.login-reveal').first().click();
  await page.locator('input[name="username"]').fill(username);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await chooseWholePlan(page);
  await expect(page.locator('.diagram-wrap')).toBeVisible();
}

/** After a new sign-in, a plan with tabs asks which one to open (REQ_TABS_START): the whole plan */
export async function chooseWholePlan(page: Page): Promise<void> {
  const whole = page.locator('.tab-chooser .tab-chooser-item.is-main');
  await expect(page.locator('.diagram-wrap, .board, .agenda, .tab-chooser').first()).toBeAttached();
  // The chooser comes with the plan, right after the shell: a plan without tabs has none
  const shown = await whole.waitFor({ state: 'visible', timeout: 4000 }).then(
    () => true,
    () => false,
  );
  if (shown) {
    await whole.click();
    await expect(page.locator('.tab-chooser')).toHaveCount(0);
  }
}
