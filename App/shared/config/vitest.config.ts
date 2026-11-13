import { defineConfig } from 'vitest/config';

// Bound parallel Vitest executors across all workspaces. A low-memory run sets
// AP_TEST_MAX_WORKERS=2; normal runs are capped at 8 even on very large hosts.
const requestedWorkers = Number(process.env['AP_TEST_MAX_WORKERS'] ?? 8);
const maxWorkers = Number.isInteger(requestedWorkers) && requestedWorkers >= 1 && requestedWorkers <= 8
  ? requestedWorkers : 8;

export default defineConfig({
  test: {
    maxWorkers,
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text-summary', 'json-summary', 'json', 'html'],
      reportsDirectory: 'coverage',
    },
  },
});
