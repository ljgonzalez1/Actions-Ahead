import { expect, test } from '@playwright/test';
import { apiAs, collectErrors, loadExample, settle, signIn } from './support.ts';

/**
 * The views of a real plan (an example of examples/en loaded through the upload route): the
 * diagram, the Kanban, the board by line, the calendar and the panels open with the plan in them,
 * in the light and in the dark theme, and nothing writes an error to the console.
 */

const EXAMPLE = 'kitchen-renovation';

test.beforeAll(async () => {
  const ctx = await apiAs();
  await settle(ctx);
  await loadExample(ctx, EXAMPLE);
  await ctx.dispose();
});

test.afterAll(async () => {
  // The other tests expect the plan of their own (smoke.spec.ts adds its line again)
  const ctx = await apiAs();
  await ctx.post('/api/plan/restore', { data: {}, headers: { 'X-Op-Id': `e2e-restore-${Date.now()}` } }).catch(() => undefined);
  await ctx.dispose();
});

const VIEWS = [
  ['diagram', '.diagram-wrap svg.diagram-layer'],
  ['kanban', '.kanban'],
  ['board', '.board-lines'],
  ['calendar', '.agenda'],
] as const;

for (const scheme of ['light', 'dark'] as const) {
  test(`every view shows the plan without errors (${scheme} theme)`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page);
    for (const [view, selector] of VIEWS) {
      await page.locator(`button.rail-btn[data-section="${view}"]`).click();
      await expect(page.locator(selector).first(), view).toBeVisible();
    }
    for (const section of ['next', 'dates', 'legend', 'archive', 'files', 'notes']) {
      await page.locator(`button.rail-btn[data-section="${section}"]`).click();
      await expect(page.locator(`button.rail-btn[data-section="${section}"]`)).toHaveAttribute('aria-pressed', 'true');
    }
    expect(errors).toEqual([]);
  });
}

test('the search finds a step of the plan (REQ_SEARCH_UI, also Ctrl+Shift+F)', async ({ page }) => {
  const errors = collectErrors(page);
  await signIn(page);
  await page.keyboard.press('Control+Shift+F');
  const box = page.locator('.search-dialog [role="combobox"]');
  await expect(box).toBeVisible();
  await box.fill('kitchen');
  await expect(page.locator('.search-dialog [role="listbox"] [role="option"]').first()).toBeVisible();
  expect(errors).toEqual([]);
});
