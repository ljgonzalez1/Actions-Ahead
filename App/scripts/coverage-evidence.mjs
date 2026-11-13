/** Summarizes measured Istanbul/V8 coverage. Fails closed on missing data and enforced floors. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
const workspaces = ['shared/config', 'shared/core', 'shared/i18n', 'api', 'web'];
const thresholds = JSON.parse(readFileSync('qa/coverage-thresholds.json', 'utf8'));
const report = { schema: 2, generatedAt: new Date().toISOString(), revision: process.env.GITHUB_SHA || null, thresholds, workspaces: {} };
try { report.revision ||= execFileSync('git', ['rev-parse', 'HEAD'], { encoding:'utf8', stdio:['ignore','pipe','ignore'] }).trim(); } catch { /* unpacked ZIP has no Git metadata */ }
let bad = false;
for (const workspace of workspaces) {
  const summaryPath = join(workspace, 'coverage', 'coverage-summary.json');
  const detailPath = join(workspace, 'coverage', 'coverage-final.json');
  let summary, detail;
  try {
    summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
    detail = JSON.parse(readFileSync(detailPath, 'utf8'));
  } catch (e) { console.error(`Missing or corrupt measured coverage (${workspace}): ${e.message}`); bad = true; continue; }
  const total = summary.total;
  if (!total || !['lines', 'functions', 'branches', 'statements'].every((metric) => {
    const value = total[metric];
    return Number.isSafeInteger(value?.total) && value.total > 0 &&
      Number.isSafeInteger(value?.covered) && value.covered >= 0 && value.covered <= value.total &&
      Number.isFinite(value.pct) && value.pct >= 0 && value.pct <= 100 &&
      Math.abs(value.pct - value.covered / value.total * 100) <= 0.02;
  })) {
    console.error(`Incomplete coverage (${workspace})`); bad = true; continue;
  }
  const floor = thresholds[workspace];
  if (!floor) { console.error(`Missing threshold (${workspace})`); bad = true; continue; }
  const below = ['lines', 'functions', 'branches'].filter((metric) =>
    !Number.isFinite(floor[metric]) || floor[metric] <= 0 || floor[metric] > 100 ||
    total[metric].pct < floor[metric]);
  const zeroHitFiles = [];
  const uncoveredLines = {};
  const uncoveredBranchLocations = [];
  for (const [path, data] of Object.entries(detail)) {
    const file = relative(process.cwd(), data.path ?? path);
    if (!Object.values(data.s ?? {}).some((count) => count > 0) && !Object.values(data.f ?? {}).some((count) => count > 0)) zeroHitFiles.push(file);
    // Istanbul counts a line as exercised when any statement starting on it has hits.
    const lineHits = new Map();
    for (const [id, hits] of Object.entries(data.s ?? {})) {
      const line = data.statementMap?.[id]?.start?.line;
      if (Number.isInteger(line)) lineHits.set(line, Math.max(hits, lineHits.get(line) ?? 0));
    }
    const missedLines = [...lineHits].filter(([, hits]) => hits === 0).map(([line]) => line).sort((a, b) => a - b);
    if (missedLines.length) uncoveredLines[file] = missedLines;
    for (const [id, hits] of Object.entries(data.b ?? {})) {
      if (!Array.isArray(hits) || !hits.some((n) => n === 0)) continue;
      const at = data.branchMap?.[id];
      const arms = hits.flatMap((n, index) => n === 0 ? [{ index, location: at?.locations?.[index] ?? null }] : []);
      uncoveredBranchLocations.push({ file, line: at?.line ?? at?.loc?.start?.line ?? null, type: at?.type ?? null, missed: arms.length, arms });
    }
  }
  report.workspaces[workspace] = {
    total, source: { summary: summaryPath, details: detailPath }, below, zeroHitFiles, uncoveredLines,
    uncoveredBranchLocations, missedBranchesTotal: uncoveredBranchLocations.reduce((total, branch) => total + branch.missed, 0),
  };
  console.log(`${workspace}: lines=${total.lines.pct}% functions=${total.functions.pct}% branches=${total.branches.pct}%; floors ${JSON.stringify(floor)}; untouched files=${zeroHitFiles.length}`);
  if (below.length) { bad = true; console.error(`${workspace} fails coverage floors: ${below.join(', ')}`); }
}
mkdirSync('reports', { recursive: true });
writeFileSync('reports/coverage-evidence.json', JSON.stringify(report, null, 2) + '\n');
if (bad) {
  console.error('Coverage evidence is incomplete. Run `npm run coverage` successfully in App/ before `npm run qa:coverage:evidence`.');
  process.exitCode = 1;
}
