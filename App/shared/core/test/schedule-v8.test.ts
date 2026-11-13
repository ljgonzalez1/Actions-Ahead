import { describe, expect, it } from 'vitest';
import { applyOps, evaluatePlan, explainBlockers, formatAmount, fundsBalances, planIntent, previewCorrection, resolvedEndMs, resolvedStartMs, summarizeAgenda, type CompiledPlan, type StateMap } from '../src/index.ts';
import { loadPlanDocument } from '../src/file/index.ts';
import { done } from './helpers.ts';

const time = (value: string) => new Date(value);
const noon = time('2032-07-12T12:00:00Z');
const id = (seed: string) => seed.padEnd(64, 'x');
const step = (key: string, fields: Record<string, unknown> = {}) => ({ id: key, uid: id(key), title: key, requires: 'none', ...fields });

function planWith(steps: unknown[], timezone = 'UTC'): CompiledPlan {
  const loaded = loadPlanDocument({ format: 8, plan: { title: 'Schedule cases', timezone }, lines: [{ id: 'TIMES', name: 'Schedule', steps }] }, { now: noon });
  if (!loaded.plan) throw new Error(JSON.stringify(loaded.issues));
  return loaded.plan;
}

describe('v8 schedule rules', () => {
  it('includes the start of a scheduled gate and releases it at the exclusive end', () => {
    const plan = planWith([
      step('A', { date: { from: '2032-07-12 12:00', to: '2032-07-12 13:00' }, gate: { mode: 'scheduled', exclusive: 'room', targets: [id('C')] } }),
      step('B', { gate: { mode: 'doing', exclusive: 'room' } }),
      step('C'),
    ]);
    const before = evaluatePlan(plan, {}, new Date(noon.getTime() - 1));
    expect(before.nodes.C?.status).toBe('available');
    const start = evaluatePlan(plan, {}, noon);
    expect(start.nodes.A?.status).toBe('available');
    expect(start.nodes.C?.gateReason?.controllers).toEqual(['A']);
    expect(start.nodes.B?.gateReason?.kind).toBe('exclusive');
    expect(planIntent(plan, start, { type: 'phase', nodeId: 'B', phase: 'doing' }).rejected).toBe(true);
    const cancel = planIntent(plan, start, { type: 'phase', nodeId: 'A', phase: 'cancelled' });
    expect(evaluatePlan(plan, applyOps({}, cancel.ops, noon.toISOString()), noon).nodes.C?.status).toBe('available');
    const end = evaluatePlan(plan, {}, time('2032-07-12T13:00:00Z'));
    expect(end.nodes.B?.status).toBe('available');
    expect(end.nodes.C?.status).toBe('available');
  });

  it('preserves the elapsed length of a short DST day', () => {
    const plan = planWith([step('A', { date: '2026-03-08' })], 'America/New_York');
    const date = evaluatePlan(plan, {}, time('2026-03-08T12:00:00Z')).nodes.A?.timing.scheduled;
    expect(date).toBeTruthy();
    expect(resolvedEndMs(date!) - resolvedStartMs(date!) + 1).toBe(23 * 60 * 60_000);
  });

  it('counts each of five distinct successes before the goal closes', () => {
    const plan = planWith([step('VISIT', { repeat: { times: 7, successes: 5, closes: '2032-07-12 13:00', chained: false } })]);
    const state = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`VISIT_${n}`, done(noon.toISOString())]));
    const goal = evaluatePlan(plan, state, noon).nodes.VISIT;
    expect(goal?.goal).toMatchObject({ successes: 5, required: 5, missing: 0, remaining: 2, closed: false });
    expect(goal?.done).toBe(true);
    const closed = evaluatePlan(plan, { ...state, VISIT_5: done('2032-07-12T13:00:00.000Z') }, time('2032-07-12T13:00:00Z')).nodes.VISIT;
    expect(closed?.goal).toMatchObject({ successes: 4, required: 5, missing: 1, remaining: 0, closed: true });
    expect(closed?.done).toBe(false);
  });

  it('uses exact balances and opens payment requirements only with a confirmed payment', () => {
    const funds = { currency: 'CLP', total: '50.000001', reserved: '10.000001', paid: '20' };
    expect(formatAmount(fundsBalances(funds)!.free)).toBe('20');
    const source = step('FUNDS', { funds });
    const threshold = step('PAYMENT', { amounts: { mode: 'all', items: [{ source: id('FUNDS'), metric: 'paid', unit: 'CLP', minimum: '20' }] } });
    expect(evaluatePlan(planWith([source, threshold]), {}, noon).nodes.PAYMENT?.status).toBe('available');
    const reservation = step('FUNDS', { funds: { ...funds, reserved: '30.000001', paid: '0' } });
    expect(evaluatePlan(planWith([reservation, threshold]), {}, noon).nodes.PAYMENT?.status).toBe('locked');
  });

  it('shows one decision and a common destination in a converging agenda', () => {
    const plan = planWith([
      step('A'),
      step('D', { type: 'decision', requires: 'A', options: ['One', 'Two', 'Three'] }),
      step('B1', { requires: 'D="One"' }),
      step('B2', { requires: 'D="Two"' }),
      step('B3', { requires: 'D="Three"' }),
      step('E', { requires: 'B1 or B2 or B3' }),
    ]);
    const summary = summarizeAgenda(plan, evaluatePlan(plan, {}, noon), () => true);
    expect([...summary.visible]).toEqual(expect.arrayContaining(['A', 'D', 'E']));
    expect([...summary.visible].some((key) => key.startsWith('B'))).toBe(false);
    expect(summary.decisions.get('D')).toBe('E');
  });

  it('explains upstream causes and reopens a timer without completing it again immediately', () => {
    const plan = planWith([
      step('A', { blocked: 'Awaiting approval' }),
      step('B', { requires: 'A' }),
      step('C', { requires: 'B' }),
      step('T', { type: 'wait', auto_complete: '2032-07-12 13:00' }),
    ]);
    const before = evaluatePlan(plan, {}, noon);
    expect(explainBlockers(plan, before, 'C').causes).toContainEqual(expect.objectContaining({ nodeId: 'A', kind: 'manual', path: ['C', 'B', 'A'] }));
    expect(previewCorrection(plan, {}, before, 'C', 'done', {}).ops).toHaveLength(0);
    expect(previewCorrection(plan, {}, before, 'A', 'done', {}).ops).toHaveLength(1);
    const fixed = previewCorrection(plan, {}, before, 'T', 'done', {});
    const completed: StateMap = applyOps({}, fixed.ops, noon.toISOString());
    const reopened = previewCorrection(plan, completed, evaluatePlan(plan, completed, noon), 'T', 'pending', {});
    const paused = applyOps(completed, reopened.ops, noon.toISOString());
    const after = evaluatePlan(plan, paused, time('2032-07-12T14:00:00Z'));
    expect(after.nodes.T?.done).toBe(false);
    expect(after.dates.field('T', 'done')).toBeNull();
  });

  it('retries one stable node explicitly and exits through normal completion', () => {
    const plan = planWith([step('A', { restarts: 'A' }), step('B', { requires: 'A' })]);
    const first = planIntent(plan, evaluatePlan(plan, {}, noon), { type: 'retry', nodeId: 'A' });
    expect(first.rejected).toBeUndefined();
    const startedAgain = applyOps({}, first.ops, noon.toISOString());
    expect(startedAgain.A).toMatchObject({ checked: false, iteration: 1 });
    const finish = planIntent(plan, evaluatePlan(plan, startedAgain, noon), { type: 'check', nodeId: 'A' });
    const result = evaluatePlan(plan, applyOps(startedAgain, finish.ops, noon.toISOString()), noon);
    expect(result.nodes.A).toMatchObject({ done: true, record: { iteration: 1 } });
    expect(result.nodes.B?.status).toBe('available');
  });
});
