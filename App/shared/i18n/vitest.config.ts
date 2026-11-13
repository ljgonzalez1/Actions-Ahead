import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 20_000, hookTimeout: 60_000, coverage: { provider: 'v8', include: ['src/**/*.{ts,tsx}', 'messages/*.ts'], exclude: ['src/**/*.d.ts'], reporter: ['text-summary', 'json-summary', 'json', 'html'], reportsDirectory: 'coverage' } } });
