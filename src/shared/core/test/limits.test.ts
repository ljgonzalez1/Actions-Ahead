import { FILE_LIMITS, FORMAT_VERSION, PLAN_LIMITS, PLAN_STEPS_DEFAULT } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { checkPlanNodeLimit, countDeclaredNodes, countPlanNodes, loadPlanParts, loadPlanText } from '../src/file/index.ts';
import { planWith } from './helpers.ts';

const NOW = new Date(2026, 10, 7, 12, 0);

/** A line with `entries` steps, each repeated `times` times (none when 1) */
function plan(entries: number, times: number): string {
  const steps = Array.from({ length: entries }, (_, i) => `{ id: A${i + 1}, title: "Step ${i + 1}"${times > 1 ? `, repeat: { times: ${times}, every: 1 d }` : ''} }`);
  return planWith(`  - { id: A, name: A, goal: A1, steps: [${steps.join(', ')}] }\n`);
}

const nodesIssue = (text: string, maxSteps?: number) => loadPlanText(text, { now: NOW, ...(maxSteps !== undefined ? { maxSteps } : {}) }).issues.find((i) => i.code === 'plan-nodes-exceeded');

/** A document (already as JS) with `plain` steps and `repeated` steps of «repeat: times» */
const doc = (plain: number, repeated: number, times: number) => ({
  format: FORMAT_VERSION,
  plan: { title: 'x' },
  lines: [{ id: 'A', name: 'A', steps: [...Array.from({ length: plain }, (_, i) => ({ id: `P${i}`, title: 'p' })), ...Array.from({ length: repeated }, (_, i) => ({ id: `R${i}`, title: 'r', repeat: { times } }))] }],
});

describe('the limits of nodes (REQ_LIMIT_NODES)', () => {
  it('are 16 384 per file, 1 048 576 per plan, and the assistant writes at most 10 000 per file', async () => {
    expect(FILE_LIMITS.nodesPerFile).toBe(16_384);
    expect(FILE_LIMITS.planNodes).toBe(1_048_576);
    expect(PLAN_STEPS_DEFAULT).toBe(1_048_576);
    const { ASSISTANT_NODES_PER_FILE } = await import('@plan/config');
    expect(ASSISTANT_NODES_PER_FILE).toBe(10_000);
    expect(ASSISTANT_NODES_PER_FILE).toBeLessThan(FILE_LIMITS.nodesPerFile);
  });

  it('one central counter: declared nodes per file (no expansion) and effective nodes per plan (repeat instances + their milestone, groups)', () => {
    const d = { ...doc(3, 2, 4), groups: [{ id: 'G1', name: 'g' }, { id: 'G2', name: 'h' }] };
    expect(countDeclaredNodes(d)).toEqual({ steps: 5, groups: 2, nodes: 7, lines: 1 });
    // 3 plain + 2 × (4 instances + 1 milestone) + 2 groups
    expect(countPlanNodes(d)).toBe(3 + 2 * 5 + 2);
  });

  it('accepts exactly 1 048 576 nodes in the combined plan and refuses 1 048 577 (counted before building)', () => {
    // 1047 × (1000 + 1) + 529 = 1 048 576
    expect(checkPlanNodeLimit(doc(529, 1047, 1000))).toEqual({ ok: true, count: 1_048_576, max: 1_048_576 });
    expect(checkPlanNodeLimit(doc(530, 1047, 1000))).toEqual({ ok: false, count: 1_048_577, max: 1_048_576 });
  });

  it('refuses a plan over the maximum quickly, without building it (and with the exact count)', () => {
    // 1100 steps × (1000 instances + 1) = 1 101 100 > 1 048 576
    const t0 = Date.now();
    const r = loadPlanText(plan(1100, 1000), { now: NOW });
    expect(r.ok).toBe(false);
    expect(r.plan).toBeNull();
    expect(r.issues.find((i) => i.code === 'plan-nodes-exceeded')?.params).toEqual({ count: 1_101_100, max: PLAN_STEPS_DEFAULT });
    expect(Date.now() - t0).toBeLessThan(15_000);
  });

  it('accepts a plan with exactly the maximum and refuses one more node (repeat instances counted)', () => {
    // 3 steps × (4 instances + the milestone of the series) = 15
    expect(nodesIssue(plan(3, 4), 15)).toBeUndefined();
    const r = loadPlanText(plan(3, 4), { now: NOW, maxSteps: 15 });
    expect(r.ok).toBe(true);
    expect(r.definition?.tasks.length).toBe(15);
    expect(nodesIssue(plan(3, 4), 14)).toMatchObject({ severity: 'error', params: { count: 15, max: 14 } });
    expect(nodesIssue(plan(5, 1), 5)).toBeUndefined();
    expect(nodesIssue(plan(5, 1), 4)?.params).toEqual({ count: 5, max: 4 });
  });

  it('accepts exactly 16 384 declared nodes in one file and refuses 16 385, naming the file', () => {
    const exact = plan(FILE_LIMITS.nodesPerFile, 1);
    const ok = loadPlanText(exact, { now: NOW });
    expect(ok.issues.find((i) => i.code === 'file-nodes-exceeded')).toBeUndefined();
    expect(ok.ok).toBe(true);
    const over = loadPlanParts([{ name: 'grande.yaml.txt', text: plan(FILE_LIMITS.nodesPerFile + 1, 1) }], null, { now: NOW });
    expect(over.ok).toBe(false);
    expect(over.plan).toBeNull();
    expect(over.issues.find((i) => i.code === 'file-nodes-exceeded')?.params).toEqual({ file: 'grande.yaml', count: 16_385, max: 16_384 });
  }, 60_000);

  it('caps a series at PLAN_LIMITS.repeatTimes instances', () => {
    const r = loadPlanText(plan(1, PLAN_LIMITS.repeatTimes + 50), { now: NOW });
    expect(r.ok).toBe(true);
    expect(r.definition?.tasks.filter((t) => t.series?.of === 'A1').length).toBe(PLAN_LIMITS.repeatTimes);
    expect(r.definition?.tasks.length).toBe(PLAN_LIMITS.repeatTimes + 1);
  });

  it('a stored plan is always read, even over a lowered maximum', () => {
    expect(loadPlanText(plan(5, 1), { now: NOW, maxSteps: Number.POSITIVE_INFINITY }).ok).toBe(true);
  });
});

describe('the limit of YAML bytes (REQ_LIMIT_YAML)', () => {
  it('is 64 MiB (67 108 864 bytes) for the whole delivery, measured in UTF-8 before parsing', () => {
    expect(FILE_LIMITS.yamlBytes).toBe(67_108_864);
    const text = plan(2, 1);
    const bytes = new TextEncoder().encode(text).length;
    expect(loadPlanText(text, { now: NOW, maxBytes: bytes }).issues.find((i) => i.code === 'yaml-bytes-exceeded')).toBeUndefined();
    const over = loadPlanText(text, { now: NOW, maxBytes: bytes - 1 });
    expect(over.issues.find((i) => i.code === 'yaml-bytes-exceeded')).toMatchObject({ severity: 'fatal', params: { bytes, max: bytes - 1 } });
    expect(over.plan).toBeNull();
  });

  it('counts multibyte characters by their bytes and sums every part', () => {
    const accented = plan(1, 1).replace('Step 1', 'Sign € 😀');
    const bytes = new TextEncoder().encode(accented).length;
    expect(bytes).toBeGreaterThan(accented.length);
    expect(loadPlanText(accented, { now: NOW, maxBytes: bytes }).issues.some((i) => i.code === 'yaml-bytes-exceeded')).toBe(false);
    expect(loadPlanText(accented, { now: NOW, maxBytes: accented.length }).issues.some((i) => i.code === 'yaml-bytes-exceeded')).toBe(true);
    const parts = loadPlanParts(
      [
        { name: 'p.part1.yaml', text: accented },
        { name: 'p.part2.yaml', text: accented },
      ],
      null,
      { now: NOW, maxBytes: 2 * bytes - 1 },
    );
    expect(parts.issues[0]).toMatchObject({ code: 'yaml-bytes-exceeded', params: { bytes: 2 * bytes } });
  });
});
