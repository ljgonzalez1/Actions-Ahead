import { defineConfig } from 'vitest/config';
export default defineConfig({ define: { __BUILD_ID__: JSON.stringify('test') }, test: { include: ['test/**/*.test.ts'], testTimeout: 20_000, hookTimeout: 60_000, coverage: { provider: 'v8', include: ['src/**/*.{ts,tsx}'], exclude: ['src/**/*.d.ts'], reporter: ['text-summary', 'json-summary', 'json', 'html'], reportsDirectory: 'coverage' } } });
