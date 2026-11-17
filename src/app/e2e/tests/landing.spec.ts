import { expect, test } from '@playwright/test';
import { collectErrors } from './support.ts';

/**
 * REQ_LANDING: the page before signing in. Screenshots of the four views follow the theme and the
 * size of the screen; without e-mail settings nobody is offered an account request (an approved
 * account could never be told); the page writes no error.
 */

const VIEWS = ['diagram', 'kanban', 'calendar', 'list'] as const;

/** The picture shown now (the other theme's is hidden by CSS) */
const shownImage = (page: import('@playwright/test').Page) => page.locator('#landing-screen-panel picture img').filter({ visible: true }).first();

for (const scheme of ['light', 'dark'] as const) {
  test(`the screenshots of the four views load, in the ${scheme} theme`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    const tabs = page.locator('#landing-screens [role="tab"]');
    await expect(tabs).toHaveCount(VIEWS.length);
    for (const [i, view] of VIEWS.entries()) {
      await tabs.nth(i).click();
      await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
      const img = shownImage(page);
      await img.scrollIntoViewIfNeeded();
      await expect(img).toHaveAttribute('src', new RegExp(`/screens/${view}-desktop-${scheme}\\.webp$`));
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { message: `${view} (${scheme}) loads` }).toBe(true);
    }
    expect(errors).toEqual([]);
  });
}

test('a phone gets the phone screenshots', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto('/');
  const img = shownImage(page);
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.currentSrc)).toMatch(/\/screens\/diagram-mobile-(light|dark)\.webp$/);
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await context.close();
});

test('without e-mail settings, nobody is offered an account request', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#landing-screens')).toBeAttached();
  await expect(page.getByRole('button', { name: /request a free account/i })).toHaveCount(0);
  const config = await (await page.request.get('/api/config')).json();
  expect(config.registration).toBe(false);
});
