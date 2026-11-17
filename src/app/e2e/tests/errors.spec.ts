import { expect, test } from '@playwright/test';
import { ADMIN, ADMIN_PASSWORD, apiAs, collectErrors } from './support.ts';

/**
 * Error handling of the real site: a report from a browser is accepted and gets a reference (the
 * API logs it, and e-mails the administrator when it is important and e-mail is set up); the
 * administration sees the daily limit of error e-mails and can change it and restore it; an
 * address that does not exist shows the app's own page, not a server error.
 */

test('a browser can report an error and gets its reference', async ({ request }) => {
  const r = await request.post('/api/client-errors', {
    headers: { 'X-Requested-With': 'plan' },
    data: { name: 'TypeError', message: 'QA: a reported error', stack: 'at qa (qa.js:1:1)', scope: 'view', where: '/qa', build: 'qa' },
  });
  expect(r.status()).toBe(202);
  expect(((await r.json()) as { ref?: string }).ref).toMatch(/^[A-Za-z0-9-]{6,}$/);
});

test('the administration sees and changes the daily limit of error e-mails', async () => {
  const ctx = await apiAs(ADMIN, ADMIN_PASSWORD);
  const view = (await (await ctx.get('/api/admin/error-reports')).json()) as { dailyMax: number; source: string; envDailyMax: number };
  expect(view.source).toBe('env');
  expect(view.dailyMax).toBe(view.envDailyMax);
  const saved = (await (await ctx.put('/api/admin/error-reports', { data: { dailyMax: 3 } })).json()) as { dailyMax: number; source: string };
  expect(saved).toMatchObject({ dailyMax: 3, source: 'admin' });
  const restored = (await (await ctx.put('/api/admin/error-reports', { data: { dailyMax: null } })).json()) as { dailyMax: number; source: string };
  expect(restored.source).toBe('env');
  await ctx.dispose();
});

test('an account that is not the administrator cannot read the limit', async () => {
  const ctx = await apiAs();
  expect((await ctx.get('/api/admin/error-reports')).status()).toBe(403);
  await ctx.dispose();
});

test('an unknown address of the site opens the app, without errors', async ({ page }) => {
  const errors = collectErrors(page);
  const r = await page.goto('/no/such/page');
  expect(r?.status()).toBeLessThan(500);
  await expect(page.locator('#root > *').first()).toBeAttached();
  expect(errors).toEqual([]);
});
