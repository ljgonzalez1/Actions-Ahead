#!/usr/bin/env node
// Deliberately separate from the production regression floors: this measures
// the requested quality GOAL without pretending that an unmet target passed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, relative, sep } from 'node:path';

const worktree = fileURLToPath(new URL('../', import.meta.url));
const file = process.argv[2] ?? resolve(worktree, 'web/coverage/coverage-summary.json');
const threshold = Number(process.argv[3] ?? 75);
if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 100) {
  console.error('Expected a coverage target between 0 and 100');
  process.exitCode = 2;
} else {
  let summary;
  try { summary = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { console.error(`Cannot read coverage summary ${file}: ${e instanceof Error ? e.message : e}`); process.exit(2); }
  const keys = Object.keys(summary).filter((key) => key !== 'total' && key.includes('/src/'));
  if (!keys.length) { console.error('No instrumented frontend source files found; refusing to report passing coverage'); process.exit(2); }
  const metrics = ['lines', 'statements', 'functions', 'branches'];
  const failed = [];
  for (const key of keys) {
    const measured = summary[key];
    for (const metric of metrics) {
      const m = measured?.[metric];
      if (!m || typeof m.total !== 'number' || typeof m.covered !== 'number') {
        failed.push({ path: key, metric, reason: 'missing' });
        continue;
      }
      // No expressions of this type means that metric is not applicable here;
      // it must not count as a 0% failure or an artificial 100% success.
      if (!m.total) continue;
      const ratio = 100 * m.covered / m.total;
      if (ratio + 1e-8 < threshold) failed.push({ path: key, metric, ratio, reason: `${ratio.toFixed(2)}% (${m.covered}/${m.total})` });
    }
  }
  const base = resolve(worktree, 'web');
  const display = (name) => name.startsWith(base + sep) ? relative(base, name) : name;
  console.log(`Frontend per-file target: ${threshold}% for each applicable lines/statements/functions/branches metric; files=${keys.length}`);
  if (failed.length) {
    for (const entry of failed.slice(0, 100)) console.error(`LOW ${display(entry.path)} ${entry.metric}: ${entry.reason}`);
    if (failed.length > 100) console.error(`... and ${failed.length - 100} additional gaps`);
    console.error(`TARGET NOT MET: ${failed.length} file/metric gaps`);
    process.exitCode = 1;
  } else console.log(`TARGET MET: all ${keys.length} frontend source files satisfy all applicable metrics`);
}
