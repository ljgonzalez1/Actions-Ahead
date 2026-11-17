#!/usr/bin/env node
/**
 * Coverage floors and evidence (`npm run coverage:check`, the last step of `npm run coverage`).
 *
 * Reads the coverage-summary.json that `vitest run --coverage` wrote in every workspace, compares
 * lines, statements, functions and branches with the floors of scripts/coverage-floors.json, prints
 * a table and keeps the evidence in src/coverage/ (summary.json and summary.md: the date, the commit
 * when there is one, Node, the measured values and the floors). Any value below its floor fails.
 * The integration suite on real services (npm run qa:docker -- --coverage) leaves
 * qa/out/coverage-docker/: it is shown too, for information (it has no floor).
 *
 *   node scripts/coverage.mjs           check (exit 1 below a floor or with a missing report)
 *   node scripts/coverage.mjs --raise   also raise every floor to the measured value minus the
 *                                       margin of the file (floors are never lowered)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));
export const FLOORS_FILE = join(SRC, 'scripts', 'coverage-floors.json');
export const METRICS = ['lines', 'statements', 'functions', 'branches'];

/** The measured totals of a workspace (null when it has no report) */
export function readSummary(dir) {
  const p = join(dir, 'coverage-summary.json');
  if (!existsSync(p)) return null;
  const total = JSON.parse(readFileSync(p, 'utf8')).total;
  return Object.fromEntries(METRICS.map((m) => [m, Number(total?.[m]?.pct ?? 0)]));
}

/** Compares measured values with floors: the rows of the table and the failures */
export function compare(floors, measured) {
  const rows = [];
  const failures = [];
  for (const [ws, floor] of Object.entries(floors.workspaces)) {
    const got = measured[ws];
    if (!got) {
      failures.push(`${ws}: no coverage report (run npm run coverage -w ${ws})`);
      rows.push({ workspace: ws, missing: true, floor });
      continue;
    }
    const below = METRICS.filter((m) => got[m] < floor[m]);
    for (const m of below) failures.push(`${ws}: ${m} ${got[m].toFixed(2)} % is below its floor of ${floor[m]} %`);
    rows.push({ workspace: ws, measured: got, floor, ok: below.length === 0 });
  }
  return { rows, failures };
}

/** New floors: each one raised to (measured − margin), rounded down; never lowered */
export function raise(floors, measured) {
  const next = structuredClone(floors);
  for (const [ws, floor] of Object.entries(next.workspaces)) {
    const got = measured[ws];
    if (!got) continue;
    for (const m of METRICS) floor[m] = Math.max(floor[m], Math.floor(got[m] - floors.margin));
  }
  return next;
}

/** The Markdown table of the evidence */
export function table(rows, extra = []) {
  const head = `| Workspace | ${METRICS.map((m) => `${m[0].toUpperCase()}${m.slice(1)} (floor)`).join(' | ')} | Result |`;
  const sep = `|---|${METRICS.map(() => '---:').join('|')}|---|`;
  const cell = (got, floor) => `${got.toFixed(2)} % (${floor} %)`;
  const body = rows.map((r) =>
    r.missing
      ? `| ${r.workspace} | ${METRICS.map(() => '—').join(' | ')} | no report |`
      : `| ${r.workspace} | ${METRICS.map((m) => cell(r.measured[m], r.floor[m])).join(' | ')} | ${r.ok ? 'pass' : 'BELOW FLOOR'} |`,
  );
  const info = extra.map((e) => `| ${e.workspace} | ${METRICS.map((m) => `${e.measured[m].toFixed(2)} %`).join(' | ')} | information |`);
  return [head, sep, ...body, ...info].join('\n');
}

function commit() {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: SRC, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const floors = JSON.parse(readFileSync(FLOORS_FILE, 'utf8'));
  const measured = Object.fromEntries(Object.keys(floors.workspaces).map((ws) => [ws, readSummary(join(SRC, ws, 'coverage'))]));
  const docker = readSummary(join(SRC, 'qa', 'out', 'coverage-docker'));
  const extra = docker ? [{ workspace: 'backend (real services, qa:docker)', measured: docker }] : [];
  const { rows, failures } = compare(floors, measured);
  const md = table(rows, extra);
  console.log(md);
  const evidence = {
    date: new Date().toISOString(),
    commit: commit(),
    node: process.version,
    floors: floors.workspaces,
    measured,
    ...(docker ? { realServices: docker } : {}),
    failures,
  };
  mkdirSync(join(SRC, 'coverage'), { recursive: true });
  writeFileSync(join(SRC, 'coverage', 'summary.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  writeFileSync(
    join(SRC, 'coverage', 'summary.md'),
    `# Coverage of Action Plan\n\n${evidence.date}${evidence.commit ? ` · commit ${evidence.commit}` : ''} · Node ${evidence.node}\n\n${md}\n`,
  );
  if (process.argv.includes('--raise') && failures.length === 0) {
    writeFileSync(FLOORS_FILE, `${JSON.stringify(raise(floors, measured), null, 2)}\n`);
    console.log('coverage: floors raised to the measured values minus the margin (scripts/coverage-floors.json)');
  }
  if (failures.length) {
    console.error(`coverage: ${failures.length} problem(s)\n${failures.join('\n')}`);
    process.exitCode = 1;
  } else console.log('coverage: every workspace is at or above its floors (evidence in src/coverage/summary.md)');
}
