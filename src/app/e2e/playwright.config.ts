import { defineConfig, devices } from '@playwright/test';

/**
 * AP2_TEST_E2E: browser tests of the FINAL images (gateway, app, backend, s3, db), run by run.sh
 * in the pinned Playwright image (its browsers come with it: nothing is downloaded at run time).
 * The tests share one seeded account, so they run one at a time. Traces, screenshots and videos
 * are kept only when a test fails (out/), with an HTML report.
 */
export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: 'out/results',
  reporter: [['list'], ['html', { outputFolder: 'out/report', open: 'never' }], ['json', { outputFile: 'out/results.json' }]],
  use: {
    // localhost (the network of the gateway's container): a secure context, so the service worker works
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:8080',
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 587 } } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1366, height: 587 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1366, height: 587 } } },
  ],
});
