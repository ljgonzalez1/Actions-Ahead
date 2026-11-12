import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlanText, type LoadResult } from '../src/file/index.ts';
import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type Intent, type LineStateMap, type NodeRecord, type StateMap } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Folders above the tests where the project's data/ folder may be */
const SEARCH_DEPTH = 6;

/** The project's data/ folder (when present: inside the Docker image the tests do not need it) */
export function dataDir(): string | null {
  if (process.env['PLAN_DATA_DIR']) return process.env['PLAN_DATA_DIR'];
  let dir = here;
  for (let i = 0; i < SEARCH_DEPTH; i++, dir = dirname(dir)) if (existsSync(join(dir, 'data', 'examples'))) return join(dir, 'data');
  return null;
}

export function fixtureText(name: string): string {
  return readFileSync(join(here, 'fixtures', name), 'utf8');
}

export function loadFixture(name: string, now?: Date): LoadResult {
  return loadPlanText(fixtureText(name), { now });
}

export const describeIssues = (r: LoadResult): string => r.issues.map((i) => `${i.line ?? '?'}: ${i.severity} ${i.code} ${JSON.stringify(i.params)}`).join('\n');

export function fixturePlan(name: string): CompiledPlan {
  const r = loadFixture(name);
  if (!r.plan) throw new Error(describeIssues(r));
  return r.plan;
}

export function loadYaml(text: string, now?: Date): LoadResult {
  return loadPlanText(text, { now });
}

/** Smallest plan with the given lines (YAML text of the «lines» list) */
export function planWith(lines: string, extra = ''): string {
  return `format: 0.8.3\nplan:\n  title: Test\n  start: "2026-11-04"\n${extra}lines:\n${lines}`;
}

export function run(plan: CompiledPlan, state: StateMap, now: Date, intents: Intent[], lines: LineStateMap = {}): Record<string, NodeRecord> {
  let s = { ...state } as Record<string, NodeRecord>;
  for (const intent of intents) {
    const ev = evaluatePlan(plan, s, now, lines);
    const r = planIntent(plan, ev, intent);
    if (r.rejected) throw new Error(`Rejected ${intent.nodeId}: ${r.msg.code}`);
    s = applyOps(s, r.ops, now.toISOString());
  }
  return s;
}

export const check = (...ids: string[]): Intent[] => ids.map((nodeId) => ({ type: 'check' as const, nodeId }));

export const at = (s: string): Date => new Date(s);

export const done = (doneAt = '2026-11-04T10:00:00.000Z'): NodeRecord => ({
  checked: true,
  choice: null,
  value: null,
  iteration: 0,
  doneAt,
  failedAck: null,
  updatedAt: doneAt,
});
