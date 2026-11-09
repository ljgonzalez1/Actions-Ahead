import { PLAN_LIMITS, PLAN_STEPS_DEFAULT } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { loadPlanText } from '../src/file/index.ts';
import { planWith } from './helpers.ts';

const NOW = new Date(2026, 10, 7, 12, 0);

/** A line with `entries` steps, each repeated `times` times (none when 1) */
function plan(entries: number, times: number): string {
  const steps = Array.from({ length: entries }, (_, i) => `{ id: A${i + 1}, title: "Paso ${i + 1}"${times > 1 ? `, repeat: { times: ${times}, every: 1 d }` : ''} }`);
  return planWith(`  - { id: A, name: A, goal: A1, steps: [${steps.join(', ')}] }\n`);
}

const stepsIssue = (text: string, maxSteps?: number) =>
  loadPlanText(text, { now: NOW, ...(maxSteps !== undefined ? { maxSteps } : {}) }).issues.find((i) => i.code === 'limit-exceeded' && i.params['what'] === 'steps');

describe('the limit of steps (APP_LIMITE_NODOS)', () => {
  it('is 1 048 576 by default, counting the instances of «repeat»', () => {
    expect(PLAN_STEPS_DEFAULT).toBe(1_048_576);
    expect(PLAN_LIMITS.steps).toBe(PLAN_STEPS_DEFAULT);
  });

  it('accepts a plan with exactly the maximum and refuses one more step (instances of «repeat» counted)', () => {
    // 3 steps × (4 instances + the milestone of the series) = 15
    expect(stepsIssue(plan(3, 4), 15)).toBeUndefined();
    const r = loadPlanText(plan(3, 4), { now: NOW, maxSteps: 15 });
    expect(r.ok).toBe(true);
    expect(r.definition?.tasks.length).toBe(15);
    expect(stepsIssue(plan(3, 4), 14)).toMatchObject({ severity: 'error', params: { what: 'steps', count: 15, max: 14 } });
    // Without «repeat» too
    expect(stepsIssue(plan(5, 1), 5)).toBeUndefined();
    expect(stepsIssue(plan(5, 1), 4)?.params).toEqual({ what: 'steps', count: 5, max: 4 });
  });

  it('refuses a plan far over the default maximum quickly, without building it (and with the exact count)', () => {
    // 1100 steps × (1000 instances + 1) = 1 101 100 > 1 048 576
    const t0 = Date.now();
    const r = loadPlanText(plan(1100, 1000), { now: NOW });
    expect(r.ok).toBe(false);
    expect(r.plan).toBeNull();
    expect(r.issues.find((i) => i.code === 'limit-exceeded')?.params).toEqual({ what: 'steps', count: 1_101_100, max: PLAN_STEPS_DEFAULT });
    expect(Date.now() - t0).toBeLessThan(15_000);
  });

  it('caps a series at PLAN_LIMITS.repeatTimes instances', () => {
    const r = loadPlanText(plan(1, PLAN_LIMITS.repeatTimes + 50), { now: NOW });
    expect(r.ok).toBe(true);
    // The instances A1_1 … A1_1000, plus the milestone A1 that requires them
    expect(r.definition?.tasks.filter((t) => t.series?.of === 'A1').length).toBe(PLAN_LIMITS.repeatTimes);
    expect(r.definition?.tasks.length).toBe(PLAN_LIMITS.repeatTimes + 1);
  });

  it('a stored plan is always read, even over a lowered maximum', () => {
    expect(loadPlanText(plan(5, 1), { now: NOW, maxSteps: Number.POSITIVE_INFINITY }).ok).toBe(true);
  });
});
