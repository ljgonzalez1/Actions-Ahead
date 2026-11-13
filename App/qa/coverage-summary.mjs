#!/usr/bin/env node
/** Weighted Istanbul coverage across all five independently measured workspaces. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const workspaces = ['shared/config', 'shared/core', 'shared/i18n', 'api', 'web'];
const metrics = ['lines', 'statements', 'functions', 'branches'];
const result = { schema: 1, status: 'passed', workspaces: {}, total: {} };
const sum = Object.fromEntries(metrics.map((metric) => [metric, { total: 0, covered: 0 }]));
try {
  for (const workspace of workspaces) {
    const summary = JSON.parse(readFileSync(`${workspace}/coverage/coverage-summary.json`, 'utf8'));
    const total = summary.total;
    if (!total) throw Error(`Missing summary.total for ${workspace}`);
    result.workspaces[workspace] = {};
    for (const metric of metrics) {
      const value = total[metric];
      if (!Number.isSafeInteger(value?.total) || value.total <= 0 ||
          !Number.isSafeInteger(value?.covered) || value.covered < 0 || value.covered > value.total ||
          !Number.isFinite(value.pct) || value.pct < 0 || value.pct > 100 ||
          Math.abs(value.pct - value.covered / value.total * 100) > 0.02)
        throw Error(`Incomplete or contradictory ${metric} coverage for ${workspace}`);
      result.workspaces[workspace][metric] = { total: value.total, covered: value.covered, pct: value.pct };
      sum[metric].total += value.total;
      sum[metric].covered += value.covered;
    }
    console.log(`[coverage] ${workspace}: ${metrics.map((key) => `${key}=${total[key].pct}%`).join(' ')}`);
  }
  for (const metric of metrics) result.total[metric] = { ...sum[metric],
    pct: Number((sum[metric].covered / sum[metric].total * 100).toFixed(2)) };
  console.log(`[coverage] WEIGHTED TOTAL: ${metrics.map((key) => `${key}=${result.total[key].pct}%`).join(' ')}`);
} catch (error) {
  result.status = 'failed'; result.error = error.message;
  console.error('[coverage]', error.message); process.exitCode = 1;
} finally {
  mkdirSync('reports', { recursive: true });
  writeFileSync('reports/coverage-summary.json', JSON.stringify(result, null, 2) + '\n');
}
