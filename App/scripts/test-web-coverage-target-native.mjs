import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const checker = resolve(import.meta.dirname, '../qa/web-coverage-target.mjs');
const measure = (covered, total) => ({ covered, total, pct: 100 * covered / total });
function withFixture(summary, run) {
  const folder = mkdtempSync(join(tmpdir(), 'ap-target-web-'));
  try {
    const file = join(folder, 'coverage-summary.json');
    writeFileSync(file, JSON.stringify(summary));
    return run(file);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
const source = (ratio) => {
  const metric = measure(ratio, 100);
  return { lines: metric, statements: metric, functions: metric, branches: metric };
};
test('a good global average cannot hide a poorly-covered component', () => withFixture({
  total: source(97), '/fixture/web/src/lib/good.ts': source(100), '/fixture/web/src/views/bad.tsx': source(40),
}, (path) => {
  const run = spawnSync(process.execPath, [checker, path], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /TARGET NOT MET/);
  assert.match(run.stderr, /views\/bad.tsx branches/);
}));
test('all four metrics must meet the threshold independently', () => withFixture({
  '/fixture/web/src/lib/mixed.ts': { lines: measure(100, 100), statements: measure(100, 100), functions: measure(74, 100), branches: measure(100, 100) },
}, (path) => {
  const run = spawnSync(process.execPath, [checker, path], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /mixed.ts functions: 74.00%/);
}));
test('inapplicable zero-total metrics are ignored instead of falsifying coverage', () => withFixture({
  '/fixture/web/src/lib/no-functions.ts': { lines: measure(80, 100), statements: measure(80, 100), functions: { total: 0, covered: 0, pct: 100 }, branches: { total: 0, covered: 0, pct: 100 } },
}, (path) => {
  const output = execFileSync(process.execPath, [checker, path], { encoding: 'utf8' });
  assert.match(output, /TARGET MET/);
}));
test('missing source coverage never silently passes', () => withFixture({ total: source(100) }, (path) => {
  const run = spawnSync(process.execPath, [checker, path], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /No instrumented frontend source files/);
}));
