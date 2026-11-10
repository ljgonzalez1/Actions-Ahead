import { describe, expect, it } from 'vitest';
import { evaluatePlan, explainReq, planIntent, validateIntent, type Intent } from '../src/index.ts';
import { planEdit } from '../src/edit/index.ts';
import { loadPlanText, renderYaml } from '../src/file/index.ts';
import { run } from './helpers.ts';

const now = new Date('2026-11-10T14:00:00.000Z');
const source = `format: 8
plan: { title: Routes }
lines:
  - id: ROUTES
    name: Routes
    steps:
      - { id: CHOOSE, title: Pick a route, type: decision, decision_mode: many, options: [North, East, West] }
      - { id: N, title: North route, requires: "CHOOSE=«North»" }
      - { id: E, title: East route, requires: "CHOOSE=«East»" }
      - { id: W, title: West route, requires: "CHOOSE=«West»" }
      - { id: BOTH, title: Both routes, requires: "CHOOSE=«North» and CHOOSE=«East»" }
      - { id: EITHER, title: Either route, requires: "CHOOSE=«East» or CHOOSE=«West»" }
`;

const discard = (option: string): Intent => ({ type: 'discard-option', nodeId: 'CHOOSE', option });
const restore = (option: string): Intent => ({ type: 'restore-option', nodeId: 'CHOOSE', option });
const confirm = (...options: string[]): Intent => ({ type: 'decide', nodeId: 'CHOOSE', options });

describe('decisions with independent option state', () => {
  it('keeps the decision open when its last option is discarded and restores a branch', () => {
    const plan = loadPlanText(source, { now }).plan!;
    const first = run(plan, {}, now, [discard('North')]);
    const before = evaluatePlan(plan, first, now);
    expect(before.nodes.CHOOSE).toMatchObject({ status: 'available', done: false, confirmedOptions: [] });
    expect(before.nodes.N?.status).toBe('excluded');
    expect(before.nodes.BOTH?.status).toBe('excluded');
    expect(before.nodes.EITHER?.status).toBe('locked');
    expect(explainReq(plan, before, plan.nodes.N!.req)).toEqual([expect.objectContaining({ dead: true, sat: false })]);
    expect(planIntent(plan, before, confirm('North')).rejected).toBe(true);

    const all = run(plan, first, now, [discard('East'), discard('West')]);
    const empty = evaluatePlan(plan, all, now);
    expect(empty.nodes.CHOOSE).toMatchObject({ status: 'available', done: false });
    expect(all.CHOOSE).toMatchObject({ decision: { confirmed: [], discarded: ['North', 'East', 'West'] }, doneAt: null });

    const open = run(plan, all, now, [restore('East')]);
    const restored = evaluatePlan(plan, open, now);
    expect(restored.nodes.E?.status).toBe('locked');
    expect(restored.nodes.EITHER?.status).toBe('locked');
    expect(restored.nodes.CHOOSE?.done).toBe(false);
  });

  it('confirms several options atomically and evaluates AND and OR requirements', () => {
    const plan = loadPlanText(source, { now }).plan!;
    const pending = run(plan, {}, now, [discard('West')]);
    const selected = run(plan, pending, now, [confirm('East', 'North')]);
    const ev = evaluatePlan(plan, selected, now);
    expect(selected.CHOOSE).toMatchObject({ decision: { confirmed: ['North', 'East'], discarded: ['West'] }, doneAt: now.toISOString() });
    expect(ev.nodes.CHOOSE?.done).toBe(true);
    for (const id of ['N', 'E', 'BOTH', 'EITHER']) expect(ev.nodes[id]?.status).toBe('available');
    expect(ev.nodes.W?.status).toBe('excluded');
    expect(ev.options.CHOOSE?.map(({ selected, discarded }) => [selected, discarded])).toEqual([[true, false], [true, false], [false, true]]);
    expect(planIntent(plan, ev, confirm('North', 'North')).rejected).toBe(true);
    const reopened = run(plan, selected, now, [confirm()]);
    expect(reopened.CHOOSE).toMatchObject({ decision: { confirmed: [], discarded: ['West'] }, doneAt: null });
  });

  it('round-trips decision state and requires explicit resolution before reducing cardinality', () => {
    const original = loadPlanText(source, { now });
    const plan = original.plan!;
    const uid = plan.nodes.CHOOSE!.uid;
    const records = run(plan, {}, now, [discard('West'), confirm('North', 'East')]);
    const saved = { [uid]: records.CHOOSE! };
    const restored = loadPlanText(renderYaml(original.document!, { states: saved }), { now });
    expect(restored.ok).toBe(true);
    expect(restored.plan?.nodes.CHOOSE?.uid).toBe(uid);
    expect(restored.plan?.nodes.CHOOSE?.declared).toMatchObject({ decision: records.CHOOSE!.decision, doneAt: now.toISOString() });
    const switchMode = [{ op: 'step.update' as const, uid, set: { decision_mode: 'one' as const } }];
    const invalid = planEdit(original.document!, switchMode, { now, states: saved });
    expect(invalid.ok).toBe(false);
    expect(invalid.issues).toContainEqual(expect.objectContaining({ code: 'decision-state-conflict', nodeId: 'CHOOSE' }));
    const resolved = run(plan, records, now, [confirm('East')]);
    expect(planEdit(original.document!, switchMode, { now, states: { [uid]: resolved.CHOOSE! } }).ok).toBe(true);
  });

  it('rejects malformed option state and keeps single-selection compatibility', () => {
    const one = source.replace('decision_mode: many, ', '');
    const plan = loadPlanText(one, { now }).plan!;
    const ev = evaluatePlan(plan, {}, now);
    expect(planIntent(plan, ev, confirm('North', 'East')).rejected).toBe(true);
    const selected = run(plan, {}, now, [{ type: 'choose', nodeId: 'CHOOSE', option: 'North' }]);
    expect(selected.CHOOSE).toMatchObject({ choice: 'North', doneAt: now.toISOString() });
    for (const explicit of [
      '{ confirmed: [North, East], discarded: [] }',
      '{ confirmed: [East], discarded: [East] }',
      '{ confirmed: [], discarded: [Missing] }',
    ]) {
      const invalid = one.replace('options: [North, East, West] }', `options: [North, East, West], state: { decision: ${explicit} } }`);
      expect(loadPlanText(invalid, { now }).ok).toBe(false);
    }
    expect(validateIntent({ version: 0, intent: { ...confirm('East', 'East'), nodeId: plan.nodes.CHOOSE!.uid } })).toEqual({ ok: false, field: 'options' });
  });
});
