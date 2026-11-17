import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { EXAMPLES, apiAs, opId, settle, signIn } from '../tests/support.ts';

/**
 * npm run screenshots (src/qa/docker.mjs --only=screens): the screenshots of the landing page and
 * of the README. A small English example plan, its dates moved so that it started a week ago, in
 * each view (diagram, Kanban, calendar, list of the next steps), on a desktop and on a phone, in
 * the light and in the dark theme. PNG files go to <E2E_OUT>/screens; qa/screens.mjs turns them
 * into WebP and the QA copies them to src/app/public/screens and assets/screens.
 */

const EXAMPLE = 'moving-house';
const OUT = join(process.env['E2E_OUT'] ?? 'out', 'screens');
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
} as const;
const DAY_MS = 86_400_000;

/** Every date of the plan moved by `days` (the plan stays the same, only nearer to today) */
export function shiftDates(text: string, days: number): string {
  return text.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y: string, m: string, d: string) => new Date(Date.UTC(+y, +m - 1, +d) + days * DAY_MS).toISOString().slice(0, 10));
}

test.beforeAll(async () => {
  const text = readFileSync(join(EXAMPLES, 'en', EXAMPLE, 'tasks.yaml'), 'utf8');
  const start = /\n {2}start: (\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
  expect(start, 'the example has a start date').toBeTruthy();
  const today = new Date(new Date().toISOString().slice(0, 10)).getTime();
  const days = Math.round((today - 7 * DAY_MS - new Date(`${start}T00:00:00Z`).getTime()) / DAY_MS);
  const moved = shiftDates(text, days);
  const ctx = await apiAs();
  await settle(ctx);
  const body = { fileName: 'tasks.yaml', text: moved, intent: 'replace' };
  const preview = await ctx.post('/api/plan/upload/preview', { data: body, headers: opId('screens') });
  expect(preview.status(), await preview.text()).toBe(200);
  const { token } = (await preview.json()) as { token: string };
  const apply = await ctx.post('/api/plan/upload/apply', { data: { ...body, token, confirmations: ['replace-plan', 'lose-content'] }, headers: opId('screens') });
  expect(apply.status(), await apply.text()).toBe(200);
  await ctx.dispose();
  mkdirSync(OUT, { recursive: true });
});

/** Opens a view (the list is the panel of the next steps) on the layout of the device */
async function open(page: Page, view: 'diagram' | 'kanban' | 'calendar' | 'list', device: keyof typeof DEVICES): Promise<void> {
  if (view === 'list') {
    if (device === 'mobile') await page.locator('button[data-menu]').first().click();
    await page.locator('[data-section="next"]').filter({ visible: true }).first().click();
    await expect(page.locator('.step-row-main').first()).toBeVisible();
    return;
  }
  const nav = device === 'mobile' ? `button.bnav-item[data-section="${view}"]` : `button.rail-btn[data-section="${view}"]`;
  await page.locator(nav).click();
  const root = { diagram: '.diagram-wrap svg.diagram-layer', kanban: '.kanban', calendar: '.agenda' }[view];
  await expect(page.locator(root).first()).toBeVisible();
  // On a phone the Kanban opens on «Doing», empty in a plan just started: the picture shows «To do»
  if (view === 'kanban' && device === 'mobile') await page.locator('.kanban-phone-tabs [role="radio"]').first().click();
}

for (const device of Object.keys(DEVICES) as Array<keyof typeof DEVICES>) {
  for (const theme of ['light', 'dark'] as const) {
    test(`screenshots: ${device}, ${theme}`, async ({ browser }) => {
      const context = await browser.newContext({ ...DEVICES[device], colorScheme: theme, locale: 'en-US', timezoneId: 'UTC' });
      const page = await context.newPage();
      await signIn(page);
      for (const view of ['diagram', 'kanban', 'calendar', 'list'] as const) {
        await open(page, view, device);
        // Animations and late images settle; a passing notice (the profile to complete) is closed
        await page.waitForTimeout(900);
        const snack = page.locator('.snack-close');
        if (await snack.isVisible()) {
          await snack.click();
          await page.waitForTimeout(400);
        }
        await page.screenshot({ path: join(OUT, `${view}-${device}-${theme}.png`), animations: 'disabled', caret: 'hide' });
        if (view === 'list') await page.keyboard.press('Escape');
      }
      await context.close();
    });
  }
}
