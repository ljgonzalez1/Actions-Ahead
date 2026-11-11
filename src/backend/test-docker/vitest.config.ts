import { defineConfig } from 'vitest/config';

/**
 * Integration tests against real services (npm run test:docker, test-docker/run.sh): PostgreSQL
 * (TEST_PG_URL, TEST_PG_BACKUP_URL) and the S3-compatible storage (TEST_S3_*). One file at a time:
 * they share the two databases (every file uses its own schema of data, see harness.ts).
 */
export default defineConfig({
  test: {
    include: ['test-docker/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    coverage: { provider: 'v8', include: ['src/**/*.{ts,tsx}'], exclude: ['src/**/*.d.ts'], reporter: ['text-summary', 'json-summary', 'html'], reportsDirectory: 'coverage-docker' },
  },
});
