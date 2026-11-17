import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type NodeRecord, type StateMap } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { analyzeCardinalityChange, buildDecisionView, draftIntent, listBranchSteps, resolveToSingleIntent, savedSelection, simulateIntent, toggleDraftOption } from '../src/views/sheet/decisionModel.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_DECISION_ROUTES_UI, REQ_DECISION_DISCARD_UI, REQ_SHORTCUTS_DECISIONS_QA (decision part): radios for one
 * route and checkboxes for several, a provisional selection apart from the saved one, the main
 * action counts the routes it activates, discards never choose nor close, every option discarded is
 * shown as such, effects are simulated before changing saved progress, and reducing the cardinality
 * with several routes chosen asks which one stays.
 */

const NOW = new Date(2026, 10, 10, 12, 0);

const yaml = (selection: 'single' | 'multiple') => `format: ${FORMAT_VERSION}
plan:
  title: Trip
  start: "2026-11-01"
lines:
  - id: VIA
    name: Trip
    steps:
      - { id: ROUTES, type: decision, title: How do we travel?, selection: ${selection}, options: [Bus, Train, Auto, Plane] }
      - { id: BUS, title: Buy bus tickets, requires: "ROUTES=«Bus»" }
      - { id: BUS_BAG, title: Pack the small suitcase, requires: BUS }
      - { id: TRAIN, title: Buy train tickets, requires: "ROUTES=«Train»" }
      - { id: AUTO, title: Rent the car, requires: "ROUTES=«Auto»" }
      - { id: PLANE, title: Buy plane tickets, requires: "ROUTES=«Plane»" }
      - { id: READY, type: milestone, title: Transport solved, requires: BUS or TRAIN or AUTO or PLANE }
`;

function load(selection: 'single' | 'multiple'): CompiledPlan {
  const r = loadPlanText(yaml(selection), { now: NOW });
  if (!r.plan) throw new Error(r.issues.map((i) => i.code).join(', '));
  return r.plan;
}
const single = load('single');
const multiple = load('multiple');
const rec = (p: Partial<NodeRecord> = {}): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...p });
const ev = (plan: CompiledPlan, state: StateMap = {}) => evaluatePlan(plan, state, NOW);

describe('single selection: radios and a provisional choice', () => {
  it('nothing chosen: every option available, nothing marked, nothing to confirm', () => {
    const v = buildDecisionView(single, ev(single), 'ROUTES', null);
    expect(v.selection).toBe('single');
    expect(v.rows.map((r) => r.status)).toEqual(['available', 'available', 'available', 'available']);
    expect(v.changed).toBe(false);
    expect(v.ready).toBe(true);
  });

  it('marking replaces the mark; the draft is not the saved result until confirmed', () => {
    const e = ev(single);
    let v = buildDecisionView(single, e, 'ROUTES', null);
    let draft = toggleDraftOption(v, 'Bus');
    expect(draft).toEqual(['Bus']);
    v = buildDecisionView(single, e, 'ROUTES', draft);
    draft = toggleDraftOption(v, 'Train');
    expect(draft).toEqual(['Train']);
    v = buildDecisionView(single, e, 'ROUTES', draft);
    expect(v.changed).toBe(true);
    expect(v.activates).toBe(1);
    expect(v.saved).toEqual([]);
    expect(draftIntent('ROUTES', v)).toEqual({ type: 'choose', nodeId: 'ROUTES', option: 'Train' });
    // Cancel: the draft is dropped, the saved state is as it was
    expect(buildDecisionView(single, e, 'ROUTES', null).changed).toBe(false);
  });

  it('unmarking the chosen route confirms «no route» (reopens the decision)', () => {
    const e = ev(single, { ROUTES: rec({ choice: 'Bus', doneAt: '2026-11-09T10:00:00.000Z' }) });
    const v = buildDecisionView(single, e, 'ROUTES', null);
    expect(v.rows[0]?.status).toBe('chosen');
    expect(v.rows[0]?.canDiscard).toBe(false);
    const draft = toggleDraftOption(v, 'Bus');
    expect(draft).toEqual([]);
    expect(draftIntent('ROUTES', buildDecisionView(single, e, 'ROUTES', draft))).toEqual({ type: 'choose', nodeId: 'ROUTES', option: null });
  });
});

describe('multiple selection: checkboxes, the count of routes and closing', () => {
  it('two routes at once enable two branches', () => {
    const e = ev(multiple);
    let v = buildDecisionView(multiple, e, 'ROUTES', null);
    let draft = toggleDraftOption(v, 'Bus');
    v = buildDecisionView(multiple, e, 'ROUTES', draft);
    draft = toggleDraftOption(v, 'Train');
    v = buildDecisionView(multiple, e, 'ROUTES', draft);
    expect(v.draft).toEqual(['Bus', 'Train']);
    expect(v.activates).toBe(2);
    const intent = draftIntent('ROUTES', v);
    expect(intent).toEqual({ type: 'choose-many', nodeId: 'ROUTES', options: ['Bus', 'Train'], close: false });
    const fx = simulateIntent(multiple, e, {}, NOW, {}, intent);
    expect(fx.opened.sort()).toEqual(['BUS', 'TRAIN']);
    // Not closed: the other routes stay open
    expect(fx.excluded).toEqual([]);
  });

  it('closing the selection takes the unchosen routes out of the route', () => {
    const e = ev(multiple);
    const v = buildDecisionView(multiple, e, 'ROUTES', ['Bus', 'Train']);
    const intent = draftIntent('ROUTES', v, true);
    expect(intent).toEqual({ type: 'choose-many', nodeId: 'ROUTES', options: ['Bus', 'Train'], close: true });
    const fx = simulateIntent(multiple, e, {}, NOW, {}, intent);
    expect(fx.excluded.sort()).toEqual(['AUTO', 'PLANE']);
  });

  it('close is never sent with an empty selection', () => {
    const v = buildDecisionView(multiple, ev(multiple), 'ROUTES', []);
    expect(draftIntent('ROUTES', v, true)).toEqual({ type: 'choose-many', nodeId: 'ROUTES', options: [], close: false });
  });
});

describe('REQ_DECISION_DISCARD_UI · discard and restore', () => {
  it('a discarded option cannot be marked, can be restored, and does not close the decision', () => {
    const e = ev(multiple, { ROUTES: rec({ discarded: ['Plane'] }) });
    const v = buildDecisionView(multiple, e, 'ROUTES', null);
    const avion = v.rows.find((r) => r.label === 'Plane');
    expect(avion?.status).toBe('discarded');
    expect(avion?.canRestore).toBe(true);
    expect(toggleDraftOption(v, 'Plane')).toEqual([]);
    expect(e.decisions['ROUTES']?.closed).toBe(false);
    expect(e.nodes['ROUTES']?.done).toBe(false);
  });

  it('several discards in a row, down to none available: shown as such, nothing chosen automatically', () => {
    let state: StateMap = {};
    for (const option of ['Bus', 'Train', 'Auto', 'Plane']) {
      const r = planIntent(single, ev(single, state), { type: 'discard', nodeId: 'ROUTES', option });
      expect(r.rejected).toBeFalsy();
      state = applyOps(state, r.ops, NOW.toISOString());
    }
    const e = ev(single, state);
    const v = buildDecisionView(single, e, 'ROUTES', null);
    expect(v.allDiscarded).toBe(true);
    expect(v.saved).toEqual([]);
    expect(e.nodes['ROUTES']?.done).toBe(false);
    // Restoring one makes it available again
    const r = planIntent(single, e, { type: 'restore', nodeId: 'ROUTES', option: 'Train' });
    const after = buildDecisionView(single, ev(single, applyOps(state, r.ops, NOW.toISOString())), 'ROUTES', null);
    expect(after.allDiscarded).toBe(false);
    expect(after.rows.find((x) => x.label === 'Train')?.status).toBe('available');
  });

  it('the effect of a discard is simulated first, with the progress it would leave behind', () => {
    const state: StateMap = { ROUTES: rec({ chosen: ['Train'] }), BUS: rec({ checked: true, doneAt: '2026-11-09T10:00:00.000Z' }) };
    const e = ev(multiple, state);
    const fx = simulateIntent(multiple, e, state, NOW, {}, { type: 'discard', nodeId: 'ROUTES', option: 'Bus' });
    expect(fx.rejected).toBe(false);
    expect(fx.excluded).toContain('BUS');
    expect(fx.withProgress).toEqual(['BUS']);
  });

  it('a chosen option is not discarded (unchoose it first)', () => {
    const state: StateMap = { ROUTES: rec({ chosen: ['Bus'] }) };
    const e = ev(multiple, state);
    expect(buildDecisionView(multiple, e, 'ROUTES', null).rows[0]?.canDiscard).toBe(false);
    expect(simulateIntent(multiple, e, state, NOW, {}, { type: 'discard', nodeId: 'ROUTES', option: 'Bus' }).rejected).toBe(true);
  });
});

describe('reducing the cardinality (editor)', () => {
  it('branch steps follow the option and its successors', () => {
    expect(listBranchSteps(multiple, 'ROUTES', 'Bus')).toEqual(['BUS', 'BUS_BAG']);
    // Where the routes join again belongs to none of them
    expect(listBranchSteps(multiple, 'ROUTES', 'Train')).toEqual(['TRAIN']);
    expect(listBranchSteps(multiple, 'ROUTES', 'Nothing')).toEqual([]);
  });

  it('multiple → single with two routes chosen asks to resolve, with the progress of each branch', () => {
    const state: StateMap = { ROUTES: rec({ chosen: ['Bus', 'Train'] }), BUS: rec({ checked: true, doneAt: '2026-11-09T10:00:00.000Z' }), TRAIN: rec({ phase: 'doing' }) };
    const e = ev(multiple, state);
    const c = analyzeCardinalityChange(multiple, e, 'ROUTES', 'single');
    expect(c.needsResolution).toBe(true);
    expect(c.branches.find((b) => b.option === 'Bus')).toMatchObject({ done: 1, doing: 0 });
    expect(c.branches.find((b) => b.option === 'Train')).toMatchObject({ done: 0, doing: 1 });
    expect(analyzeCardinalityChange(multiple, e, 'ROUTES', 'multiple').needsResolution).toBe(false);
  });

  it('one route chosen, or none, needs nothing', () => {
    expect(analyzeCardinalityChange(multiple, ev(multiple, { ROUTES: rec({ chosen: ['Bus'] }) }), 'ROUTES', 'single').needsResolution).toBe(false);
    expect(analyzeCardinalityChange(multiple, ev(multiple), 'ROUTES', 'single').needsResolution).toBe(false);
  });

  it('keeping one route, then going single, leaves exactly that route', () => {
    const state: StateMap = { ROUTES: rec({ chosen: ['Bus', 'Train'] }) };
    const r = planIntent(multiple, ev(multiple, state), resolveToSingleIntent('ROUTES', 'Train'));
    expect(r.rejected).toBeFalsy();
    const after = applyOps(state, r.ops, NOW.toISOString());
    expect(savedSelection(ev(single, after), 'ROUTES')).toEqual(['Train']);
    // Without resolving first, a single decision with two chosen routes counts none
    expect(savedSelection(ev(single, state), 'ROUTES')).toEqual([]);
  });
});
