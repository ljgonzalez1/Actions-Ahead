import { FORMAT_VERSION, PRIORITY_WINDOW_HOURS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { applyOps, classifyEvent, evaluatePlan, OFFLINE_REPLAY_LIMIT_MS, planIntent, withinReplayWindow } from '../src/index.ts';
import { buildJsonSchema, loadPlanText, normalizeYamlName, orderParts } from '../src/file/index.ts';

const now = new Date('2026-11-09T10:00:00');
const yaml = `format: ${FORMAT_VERSION}
plan: { title: Ensayo, start: 2026-11-09 }
lines:
  - id: A
    name: Tareas
    priority: low
    steps:
      - { id: PASO, title: Confirmar sala, date: 2026-11-10 10:00, priority: normal }
      - { id: RETIRO, title: Retirar llaves, requires: PASO }
      - { id: FUTURO, title: Entregar equipo, not_before: 2026-11-13 }
`;

describe('v8 contracts', () => {
  it('keeps the schema and import format aligned and normalizes only the final .txt', () => {
    expect(buildJsonSchema()).toMatchObject({ properties: { format: { minimum: 8, maximum: 8 } } });
    expect(loadPlanText(yaml.replace('format: 8', 'format: 5'), { now }).ok).toBe(false);
    expect(normalizeYamlName('Plan.PART1.YAML.TXT')).toBe('Plan.PART1.YAML');
    expect(orderParts([{ name: 'plan.part1.yaml' }, { name: 'PLAN.PART1.YAML.TXT' }]).ok).toBe(false);
  });

  it('starts doing only when eligible and completes through the same progress rules', () => {
    const plan = loadPlanText(yaml, { now }).plan!;
    const before = evaluatePlan(plan, {}, now);
    expect(before.nodes.PASO!.timing.upcoming).toBe(true);
    expect(classifyEvent(before.nodes.FUTURO!)).toBe('waiting');
    expect(planIntent(plan, before, { type: 'check', nodeId: 'FUTURO' }).rejected).toBe(true);
    const start = planIntent(plan, before, { type: 'phase', nodeId: 'PASO', phase: 'doing' });
    const started = applyOps({}, start.ops, now.toISOString());
    const during = evaluatePlan(plan, started, now);
    expect(classifyEvent(during.nodes.PASO!)).toBe('doing');
    const complete = planIntent(plan, during, { type: 'check', nodeId: 'PASO' });
    const after = evaluatePlan(plan, applyOps(started, complete.ops, now.toISOString()), now);
    expect(classifyEvent(after.nodes.PASO!)).toBe('done');
    expect(classifyEvent(after.nodes.RETIRO!)).toBe('todo');
  });

  it('keeps the exact priority and offline time boundaries', () => {
    expect(PRIORITY_WINDOW_HOURS).toMatchObject({ very_high: 168, high: 48, normal: 24, low: 6 });
    const start = 1_000_000;
    expect(withinReplayWindow(start, start + OFFLINE_REPLAY_LIMIT_MS - 1)).toBe(true);
    expect(withinReplayWindow(start, start + OFFLINE_REPLAY_LIMIT_MS)).toBe(true);
    expect(withinReplayWindow(start, start + OFFLINE_REPLAY_LIMIT_MS + 1)).toBe(false);
    expect(withinReplayWindow(start, start - 1)).toBe(false);
  });
});

it('does not publish automatic completion dates for cancelled steps', () => {
  const source = `format: 8
plan: { title: Ensayo }
lines:
  - id: AGENDA
    name: Agenda
    steps:
      - { id: A, title: Cancelado, auto_complete: '2026-11-09 05:00' }
      - { id: B, title: Espera, type: wait, requires: none, auto_complete: 'A.done + 1 h' }
`;
  const plan = loadPlanText(source, { now }).plan!;
  const before = new Date('2026-11-09T04:00:00');
  const cancel = planIntent(plan, evaluatePlan(plan, {}, before), { type: 'phase', nodeId: 'A', phase: 'cancelled' });
  const result = evaluatePlan(plan, applyOps({}, cancel.ops, before.toISOString()), now);
  expect(result.nodes.A?.status).toBe('cancelled');
  expect(result.dates.field('A', 'done')).toBeNull();
  expect(result.nodes.B?.done).toBe(false);
});
