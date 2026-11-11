import { describe, expect, it } from 'vitest';
import { analyzeRequirements, explainBlock } from '../src/engine/diagnose.ts';
import { evaluatePlan } from '../src/index.ts';
import { describeIssues, done, loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-10T12:00:00');

function evalOf(lines: string, state: Record<string, ReturnType<typeof done>> = {}) {
  const r = loadYaml(planWith(lines), NOW);
  if (!r.plan) throw new Error(describeIssues(r));
  return { plan: r.plan, ev: evaluatePlan(r.plan, state, NOW) };
}

describe('AP2_ANALIZAR_REQUISITOS / AP2_EXPLICAR_BLOQUEOS: A ← B ← {C, D overdue}', () => {
  const lines = `  - id: L
    name: Línea
    goal: A
    steps:
      - { id: A, title: Paso A, requires: B }
      - { id: B, title: Paso B, requires: C and D }
      - { id: C, title: Paso C }
      - { id: D, title: Paso D, deadline: "2026-11-05" }
`;

  it('finds D (its deadline passed) and C (pending) as the causes, with their chains', () => {
    const { plan, ev } = evalOf(lines);
    const a = analyzeRequirements(plan, ev, 'A');
    expect(a.actionable).toBe(false);
    const byNode = Object.fromEntries(a.causes.map((c) => [c.node, c]));
    expect(byNode['D']).toMatchObject({ kind: 'overdue', chain: ['A', 'B', 'D'], resolutions: ['reschedule', 'confirm-exception'] });
    expect(byNode['C']).toMatchObject({ kind: 'pending', chain: ['A', 'B', 'C'], resolutions: ['complete'] });
    expect(a.causes).toHaveLength(2);
  });

  it('plans C and the fix of D in parallel, then B, then A', () => {
    const { plan, ev } = evalOf(lines);
    const x = explainBlock(plan, ev, 'A');
    expect(x.rule).toBe('requirements');
    expect(x.stages.map((s) => s.steps.map((st) => `${st.node}:${st.action}${st.alternatives.length ? `|${st.alternatives.join('|')}` : ''}`))).toEqual([['C:complete', 'D:reschedule|confirm-exception'], ['B:complete'], ['A:complete']]);
    expect(x.impossible).toBe(false);
  });

  it('once C is done only D remains, and an available step has nothing to explain', () => {
    const { plan, ev } = evalOf(lines, { C: done('2026-11-09T10:00:00.000Z') });
    expect(analyzeRequirements(plan, ev, 'A').causes.map((c) => c.node)).toEqual(['D']);
    const c2 = evalOf(lines);
    expect(explainBlock(c2.plan, c2.ev, 'C')).toMatchObject({ rule: null, stages: [] });
  });
});
