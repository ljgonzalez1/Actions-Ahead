import { defineConfig, devices } from '@playwright/test';

/**
 * REQ_TEST_E2E: browser tests of a running stack, in the pinned Playwright image (its browsers come
 * with it: nothing is downloaded at run time): the FINAL images (run.sh, npm run qa:e2e) or the stack
 * built from the sources (qa/docker.mjs, npm run qa:docker).
 * The tests share one seeded account, so they run one at a time. Traces, screenshots and videos
 * are kept only when a test fails (out/), with an HTML report.
 */
/** Where the reports go: out/ next to this file, or E2E_OUT (the Docker QA writes them to src/qa/out/e2e) */
const OUT = process.env['E2E_OUT'] ?? 'out';

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: `${OUT}/results`,
  reporter: [['list'], ['html', { outputFolder: `${OUT}/report`, open: 'never' }], ['json', { outputFile: `${OUT}/results.json` }]],
  use: {
    // localhost (the network of the gateway's container): a secure context, so the service worker works
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:8080',
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  // E2E_SCREENS=1 (npm run screenshots): only the screenshots of the landing page and the README
  projects: process.env['E2E_SCREENS']
    ? [{ name: 'screens', testDir: './screens', use: { ...devices['Desktop Chrome'] } }]
    : [
        { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 587 } } },
        { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1366, height: 587 } } },
        // Playwright's WebKit on Linux: once the service worker claims the page, the page reloads and
        // stops answering the test driver (with service workers blocked every spec passes). WebKit runs
        // without them; the offline specs (which need one) run in Chromium and Firefox.
        { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1366, height: 587 }, serviceWorkers: 'block' } },
      ],
});
