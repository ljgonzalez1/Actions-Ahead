import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { FLOORS_FILE, METRICS, compare, raise, readSummary, table } from '../coverage.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'ap-cov-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const pct = (lines, statements, functions, branches) => ({ lines, statements, functions, branches });
const floors = { margin: 1, workspaces: { a: pct(80, 80, 70, 60), b: pct(50, 50, 50, 50) } };

describe('coverage floors', () => {
  it('reads the totals of a coverage-summary.json', () => {
    writeFileSync(join(tmp, 'coverage-summary.json'), JSON.stringify({ total: Object.fromEntries(METRICS.map((m, i) => [m, { pct: 90 + i }])) }));
    assert.deepEqual(readSummary(tmp), pct(90, 91, 92, 93));
    assert.equal(readSummary(join(tmp, 'none')), null);
  });

  it('fails below a floor and without a report', () => {
    const { rows, failures } = compare(floors, { a: pct(85, 79.5, 70, 61) });
    assert.deepEqual(failures, ['a: statements 79.50 % is below its floor of 80 %', 'b: no coverage report (run npm run coverage -w b)']);
    assert.equal(rows[0].ok, false);
    assert.equal(rows[1].missing, true);
  });

  it('raises floors to the measured value minus the margin, never lowers them', () => {
    const next = raise(floors, { a: pct(95.7, 79, 70.2, 90), b: pct(10, 10, 10, 10) });
    assert.deepEqual(next.workspaces.a, pct(94, 80, 70, 89));
    assert.deepEqual(next.workspaces.b, floors.workspaces.b);
    assert.deepEqual(floors.workspaces.a, pct(80, 80, 70, 60), 'the input is not changed');
  });

  it('writes a Markdown table with one row per workspace', () => {
    const { rows } = compare(floors, { a: pct(85, 85, 75, 65), b: pct(55, 55, 55, 55) });
    const md = table(rows, [{ workspace: 'extra', measured: pct(1, 2, 3, 4) }]);
    assert.equal(md.split('\n').length, 5);
    assert.match(md, /\| a \| 85\.00 % \(80 %\)/);
    assert.match(md, /\| extra \| 1\.00 % \| 2\.00 % \| 3\.00 % \| 4\.00 % \| information \|/);
  });

  it('keeps a floor for every metric of every workspace, inside 0–100', () => {
    const f = JSON.parse(readFileSync(FLOORS_FILE, 'utf8'));
    assert.deepEqual(Object.keys(f.workspaces).sort(), ['app', 'backend', 'shared/config', 'shared/core', 'shared/i18n']);
    for (const [ws, v] of Object.entries(f.workspaces)) {
      for (const m of METRICS) assert.ok(v[m] > 0 && v[m] <= 100, `${ws} ${m}`);
    }
  });
});
