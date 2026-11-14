import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type NodeRecord, type StateMap } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { analyzeCardinalityChange, buildDecisionView, draftIntent, listBranchSteps, resolveToSingleIntent, savedSelection, simulateIntent, toggleDraftOption } from '../src/views/sheet/decisionModel.ts';

/**
 * AP2_DEC_RUTAS_UI, AP2_DEC_DESCARTAR_UI, AP2_ATAJOS_DECISIONES_QA (decision part): radios for one
 * route and checkboxes for several, a provisional selection apart from the saved one, the main
 * action counts the routes it activates, discards never choose nor close, every option discarded is
 * shown as such, effects are simulated before changing saved progress, and reducing the cardinality
 * with several routes chosen asks which one stays.
 */

const NOW = new Date(2026, 10, 10, 12, 0);

const yaml = (selection: 'single' | 'multiple') => `format: 0.8.3
plan:
  title: Viaje
  start: "2026-11-01"
lines:
  - id: VIA
    name: Viaje
    steps:
      - { id: RUTAS, type: decision, title: ¿Cómo viajamos?, selection: ${selection}, options: [Bus, Tren, Auto, Avión] }
      - { id: BUS, title: Comprar pasajes de bus, requires: "RUTAS=«Bus»" }
      - { id: BUS_MALETA, title: Preparar la maleta chica, requires: BUS }
      - { id: TREN, title: Comprar pasajes de tren, requires: "RUTAS=«Tren»" }
      - { id: AUTO, title: Arrendar el auto, requires: "RUTAS=«Auto»" }
      - { id: AVION, title: Comprar pasajes de avión, requires: "RUTAS=«Avión»" }
      - { id: LISTO, type: milestone, title: Transporte resuelto, requires: BUS or TREN or AUTO or AVION }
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
    const v = buildDecisionView(single, ev(single), 'RUTAS', null);
    expect(v.selection).toBe('single');
    expect(v.rows.map((r) => r.status)).toEqual(['available', 'available', 'available', 'available']);
    expect(v.changed).toBe(false);
    expect(v.ready).toBe(true);
  });

  it('marking replaces the mark; the draft is not the saved result until confirmed', () => {
    const e = ev(single);
    let v = buildDecisionView(single, e, 'RUTAS', null);
    let draft = toggleDraftOption(v, 'Bus');
    expect(draft).toEqual(['Bus']);
    v = buildDecisionView(single, e, 'RUTAS', draft);
    draft = toggleDraftOption(v, 'Tren');
    expect(draft).toEqual(['Tren']);
    v = buildDecisionView(single, e, 'RUTAS', draft);
    expect(v.changed).toBe(true);
    expect(v.activates).toBe(1);
    expect(v.saved).toEqual([]);
    expect(draftIntent('RUTAS', v)).toEqual({ type: 'choose', nodeId: 'RUTAS', option: 'Tren' });
    // Cancel: the draft is dropped, the saved state is as it was
    expect(buildDecisionView(single, e, 'RUTAS', null).changed).toBe(false);
  });

  it('unmarking the chosen route confirms «no route» (reopens the decision)', () => {
    const e = ev(single, { RUTAS: rec({ choice: 'Bus', doneAt: '2026-11-09T10:00:00.000Z' }) });
    const v = buildDecisionView(single, e, 'RUTAS', null);
    expect(v.rows[0]?.status).toBe('chosen');
    expect(v.rows[0]?.canDiscard).toBe(false);
    const draft = toggleDraftOption(v, 'Bus');
    expect(draft).toEqual([]);
    expect(draftIntent('RUTAS', buildDecisionView(single, e, 'RUTAS', draft))).toEqual({ type: 'choose', nodeId: 'RUTAS', option: null });
  });
});

describe('multiple selection: checkboxes, the count of routes and closing', () => {
  it('two routes at once enable two branches', () => {
    const e = ev(multiple);
    let v = buildDecisionView(multiple, e, 'RUTAS', null);
    let draft = toggleDraftOption(v, 'Bus');
    v = buildDecisionView(multiple, e, 'RUTAS', draft);
    draft = toggleDraftOption(v, 'Tren');
    v = buildDecisionView(multiple, e, 'RUTAS', draft);
    expect(v.draft).toEqual(['Bus', 'Tren']);
    expect(v.activates).toBe(2);
    const intent = draftIntent('RUTAS', v);
    expect(intent).toEqual({ type: 'choose-many', nodeId: 'RUTAS', options: ['Bus', 'Tren'], close: false });
    const fx = simulateIntent(multiple, e, {}, NOW, {}, intent);
    expect(fx.opened.sort()).toEqual(['BUS', 'TREN']);
    // Not closed: the other routes stay open
    expect(fx.excluded).toEqual([]);
  });

  it('closing the selection takes the unchosen routes out of the route', () => {
    const e = ev(multiple);
    const v = buildDecisionView(multiple, e, 'RUTAS', ['Bus', 'Tren']);
    const intent = draftIntent('RUTAS', v, true);
    expect(intent).toEqual({ type: 'choose-many', nodeId: 'RUTAS', options: ['Bus', 'Tren'], close: true });
    const fx = simulateIntent(multiple, e, {}, NOW, {}, intent);
    expect(fx.excluded.sort()).toEqual(['AUTO', 'AVION']);
  });

  it('close is never sent with an empty selection', () => {
    const v = buildDecisionView(multiple, ev(multiple), 'RUTAS', []);
    expect(draftIntent('RUTAS', v, true)).toEqual({ type: 'choose-many', nodeId: 'RUTAS', options: [], close: false });
  });
});

describe('AP2_DEC_DESCARTAR_UI · discard and restore', () => {
  it('a discarded option cannot be marked, can be restored, and does not close the decision', () => {
    const e = ev(multiple, { RUTAS: rec({ discarded: ['Avión'] }) });
    const v = buildDecisionView(multiple, e, 'RUTAS', null);
    const avion = v.rows.find((r) => r.label === 'Avión');
    expect(avion?.status).toBe('discarded');
    expect(avion?.canRestore).toBe(true);
    expect(toggleDraftOption(v, 'Avión')).toEqual([]);
    expect(e.decisions['RUTAS']?.closed).toBe(false);
    expect(e.nodes['RUTAS']?.done).toBe(false);
  });

  it('several discards in a row, down to none available: shown as such, nothing chosen automatically', () => {
    let state: StateMap = {};
    for (const option of ['Bus', 'Tren', 'Auto', 'Avión']) {
      const r = planIntent(single, ev(single, state), { type: 'discard', nodeId: 'RUTAS', option });
      expect(r.rejected).toBeFalsy();
      state = applyOps(state, r.ops, NOW.toISOString());
    }
    const e = ev(single, state);
    const v = buildDecisionView(single, e, 'RUTAS', null);
    expect(v.allDiscarded).toBe(true);
    expect(v.saved).toEqual([]);
    expect(e.nodes['RUTAS']?.done).toBe(false);
    // Restoring one makes it available again
    const r = planIntent(single, e, { type: 'restore', nodeId: 'RUTAS', option: 'Tren' });
    const after = buildDecisionView(single, ev(single, applyOps(state, r.ops, NOW.toISOString())), 'RUTAS', null);
    expect(after.allDiscarded).toBe(false);
    expect(after.rows.find((x) => x.label === 'Tren')?.status).toBe('available');
  });

  it('the effect of a discard is simulated first, with the progress it would leave behind', () => {
    const state: StateMap = { RUTAS: rec({ chosen: ['Tren'] }), BUS: rec({ checked: true, doneAt: '2026-11-09T10:00:00.000Z' }) };
    const e = ev(multiple, state);
    const fx = simulateIntent(multiple, e, state, NOW, {}, { type: 'discard', nodeId: 'RUTAS', option: 'Bus' });
    expect(fx.rejected).toBe(false);
    expect(fx.excluded).toContain('BUS');
    expect(fx.withProgress).toEqual(['BUS']);
  });

  it('a chosen option is not discarded (unchoose it first)', () => {
    const state: StateMap = { RUTAS: rec({ chosen: ['Bus'] }) };
    const e = ev(multiple, state);
    expect(buildDecisionView(multiple, e, 'RUTAS', null).rows[0]?.canDiscard).toBe(false);
    expect(simulateIntent(multiple, e, state, NOW, {}, { type: 'discard', nodeId: 'RUTAS', option: 'Bus' }).rejected).toBe(true);
  });
});

describe('reducing the cardinality (editor)', () => {
  it('branch steps follow the option and its successors', () => {
    expect(listBranchSteps(multiple, 'RUTAS', 'Bus')).toEqual(['BUS', 'BUS_MALETA']);
    // Where the routes join again belongs to none of them
    expect(listBranchSteps(multiple, 'RUTAS', 'Tren')).toEqual(['TREN']);
    expect(listBranchSteps(multiple, 'RUTAS', 'Nada')).toEqual([]);
  });

  it('multiple → single with two routes chosen asks to resolve, with the progress of each branch', () => {
    const state: StateMap = { RUTAS: rec({ chosen: ['Bus', 'Tren'] }), BUS: rec({ checked: true, doneAt: '2026-11-09T10:00:00.000Z' }), TREN: rec({ phase: 'doing' }) };
    const e = ev(multiple, state);
    const c = analyzeCardinalityChange(multiple, e, 'RUTAS', 'single');
    expect(c.needsResolution).toBe(true);
    expect(c.branches.find((b) => b.option === 'Bus')).toMatchObject({ done: 1, doing: 0 });
    expect(c.branches.find((b) => b.option === 'Tren')).toMatchObject({ done: 0, doing: 1 });
    expect(analyzeCardinalityChange(multiple, e, 'RUTAS', 'multiple').needsResolution).toBe(false);
  });

  it('one route chosen, or none, needs nothing', () => {
    expect(analyzeCardinalityChange(multiple, ev(multiple, { RUTAS: rec({ chosen: ['Bus'] }) }), 'RUTAS', 'single').needsResolution).toBe(false);
    expect(analyzeCardinalityChange(multiple, ev(multiple), 'RUTAS', 'single').needsResolution).toBe(false);
  });

  it('keeping one route, then going single, leaves exactly that route', () => {
    const state: StateMap = { RUTAS: rec({ chosen: ['Bus', 'Tren'] }) };
    const r = planIntent(multiple, ev(multiple, state), resolveToSingleIntent('RUTAS', 'Tren'));
    expect(r.rejected).toBeFalsy();
    const after = applyOps(state, r.ops, NOW.toISOString());
    expect(savedSelection(ev(single, after), 'RUTAS')).toEqual(['Tren']);
    // Without resolving first, a single decision with two chosen routes counts none
    expect(savedSelection(ev(single, state), 'RUTAS')).toEqual([]);
  });
});
