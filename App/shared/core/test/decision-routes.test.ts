import { describe, expect, it } from 'vitest';
import { applyOps, evaluatePlan, explainReq, planIntent, type CompiledPlan, type StateMap } from '../src/index.ts';
import { loadPlanText, renderYaml } from '../src/file/index.ts';

const NOW = new Date('2026-11-10T12:00:00.000Z');
const U = (c: string) => c.repeat(64);
const NORTH = U('n');
const SOUTH = U('s');
const EAST = U('e');
const yaml = (selection: 'single' | 'multiple' = 'multiple', state = '', names = ['Norte', 'Sur', 'Este']) => `format: 8
plan:
  uid: ${U('p')}
  title: Rutas
  start: '2026-11-01'
lines:
  - uid: ${U('l')}
    id: R
    name: Rutas
    goal: FINAL
    steps:
      - uid: ${U('d')}
        id: DEC
        title: Elegir rutas
        type: decision
        selection: ${selection}
        options:
          - { uid: ${NORTH}, name: '${names[0]}' }
          - { uid: ${SOUTH}, name: '${names[1]}' }
          - { uid: ${EAST}, name: '${names[2]}' }
${state ? `        state: ${state}\n` : ''}      - { uid: ${U('a')}, id: NORTE, title: Norte, requires: 'DEC=«${names[0]}»' }
      - { uid: ${U('b')}, id: SUR, title: Sur, requires: 'DEC=«${names[1]}»' }
      - { uid: ${U('c')}, id: AMBAS, title: Ambas, requires: 'DEC=«${names[0]}» and DEC=«${names[1]}»' }
      - { uid: ${U('f')}, id: FINAL, title: Una, requires: 'DEC=«${names[0]}» or DEC=«${names[1]}»' }
`;

const loaded = (text: string): { plan: CompiledPlan; doc: NonNullable<ReturnType<typeof loadPlanText>['document']> } => {
  const r = loadPlanText(text, { now: NOW });
  expect(r.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal')).toEqual([]);
  expect(r.ok).toBe(true);
  expect(r.plan).not.toBeNull();
  expect(r.document).not.toBeNull();
  return { plan: r.plan!, doc: r.document! };
};

function act(plan: CompiledPlan, states: StateMap, intent: Parameters<typeof planIntent>[2]): StateMap {
  const action = planIntent(plan, evaluatePlan(plan, states, NOW), intent);
  expect(action.rejected).not.toBe(true);
  expect(action.ops).toHaveLength(1);
  return applyOps(states, action.ops, NOW.toISOString());
}

const selected = (plan: CompiledPlan, state: StateMap): string[] => evaluatePlan(plan, state, NOW).nodes['DEC']!.choices;

describe('multiple-route decisions and reversible exclusions', () => {
  it('supports simultaneous routes and their AND/OR requirements without closing unselected routes', () => {
    const { plan } = loaded(yaml());
    let state: StateMap = {};
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Norte' });
    expect(selected(plan, state)).toEqual(['Norte']);
    let ev = evaluatePlan(plan, state, NOW);
    expect(ev.nodes['NORTE']?.status).toBe('available');
    expect(ev.nodes['SUR']?.status).toBe('locked');
    expect(ev.nodes['AMBAS']?.status).toBe('locked');
    expect(ev.nodes['FINAL']?.status).toBe('available');
    const firstCompletion = state['DEC']?.doneAt;
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Sur' });
    ev = evaluatePlan(plan, state, NOW);
    expect(ev.nodes['AMBAS']?.status).toBe('available');
    expect(ev.nodes['SUR']?.status).toBe('available');
    expect(state['DEC']?.choices).toEqual([NORTH, SOUTH]);
    expect(state['DEC']?.doneAt).toBe(firstCompletion);
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Norte' });
    expect(selected(plan, state)).toEqual(['Sur']);
    expect(evaluatePlan(plan, state, NOW).nodes['NORTE']?.status).toBe('locked');
  });

  it('discards a pending branch independently and restores it without selecting another', () => {
    const { plan } = loaded(yaml());
    let state: StateMap = {};
    state = act(plan, state, { type: 'discard', nodeId: 'DEC', option: 'Norte' });
    let ev = evaluatePlan(plan, state, NOW);
    expect(ev.nodes['DEC']?.done).toBe(false);
    expect(ev.nodes['SUR']?.status).toBe('locked');
    expect(ev.nodes['NORTE']?.status).toBe('excluded');
    expect(ev.options['DEC']?.find((o) => o.label === 'Norte')?.discarded).toBe(true);
    state = act(plan, state, { type: 'discard', nodeId: 'DEC', option: 'Sur' });
    // Even when the only routes leading to the line's goal are discarded,
    // the controlling decision remains available to restore them.
    expect(evaluatePlan(plan, state, NOW).nodes['DEC']?.status).toBe('available');
    state = act(plan, state, { type: 'discard', nodeId: 'DEC', option: 'Este' });
    const fullyDiscarded = evaluatePlan(plan, state, NOW);
    expect(fullyDiscarded.nodes['DEC']?.done).toBe(false);
    expect(fullyDiscarded.nodes['DEC']?.status).toBe('available');
    expect(fullyDiscarded.options['DEC']?.every((option) => option.discarded)).toBe(true);
    expect(fullyDiscarded.nodes['FINAL']?.status).toBe('excluded');
    state = act(plan, state, { type: 'restore', nodeId: 'DEC', option: 'Norte' });
    ev = evaluatePlan(plan, state, NOW);
    expect(ev.nodes['NORTE']?.status).toBe('locked');
    expect(ev.options['DEC']?.find((o) => o.label === 'Norte')?.discarded).toBe(false);
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Norte' });
    const forbidden = planIntent(plan, evaluatePlan(plan, state, NOW), { type: 'discard', nodeId: 'DEC', option: 'Norte' });
    expect(forbidden.rejected).toBe(true);
    expect(forbidden.msg.code).toBe('option-selected');
  });

  it('explains both selected and discarded options without pretending a multi-route choice is exclusive', () => {
    const { plan } = loaded(yaml());
    let state: StateMap = {};
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Sur' });
    let ev = evaluatePlan(plan, state, NOW);
    let rows = explainReq(plan, ev, plan.nodes['AMBAS']!.req).filter((row) => row.kind === 'atom');
    expect(rows.map((row) => [row.option, row.sat, row.dead])).toEqual([['Norte', false, false], ['Sur', true, false]]);
    state = act(plan, state, { type: 'discard', nodeId: 'DEC', option: 'Norte' });
    ev = evaluatePlan(plan, state, NOW);
    rows = explainReq(plan, ev, plan.nodes['AMBAS']!.req).filter((row) => row.kind === 'atom');
    expect(rows.map((row) => [row.option, row.sat, row.dead])).toEqual([['Norte', false, true], ['Sur', true, false]]);
  });

  it('keeps saved branch history when its decision is later reopened', () => {
    const { plan } = loaded(yaml('single'));
    let state: StateMap = {};
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Norte' });
    state = act(plan, state, { type: 'check', nodeId: 'NORTE' });
    expect(state['NORTE']?.checked).toBe(true);
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: null });
    const ev = evaluatePlan(plan, state, NOW);
    expect(ev.nodes['NORTE']?.status).toBe('locked');
    expect(ev.nodes['NORTE']?.record.checked).toBe(true);
    expect(state['NORTE']?.doneAt).not.toBeNull();
  });

  it('rejects two different labels with the same option identity', () => {
    const valid = yaml();
    // Option names in this YAML fixture are quoted. If the replacement fails,
    // the test would otherwise validate the unchanged, valid document.
    const invalid = valid.replace(`uid: ${SOUTH}, name: 'Sur'`, `uid: ${NORTH}, name: 'Sur'`);
    expect(invalid).not.toBe(valid);
    const parsed = loadPlanText(invalid, { now: NOW });
    expect(parsed.ok).toBe(false);
    expect(parsed.issues.map((issue) => issue.code)).toContain('uid-duplicate');
    expect(parsed.document?.lines[0]?.steps[0]?.options).toEqual(
      expect.arrayContaining([expect.objectContaining({ uid: NORTH, name: 'Sur' })]),
    );
  });

  it('rejects an option UID that collides with a step UID', () => {
    const valid = yaml();
    const invalid = valid.replace(`uid: ${SOUTH}, name: 'Sur'`, `uid: ${U('a')}, name: 'Sur'`);
    expect(invalid).not.toBe(valid);
    const parsed = loadPlanText(invalid, { now: NOW });
    expect(parsed.ok).toBe(false);
    expect(parsed.issues.map((issue) => issue.code)).toContain('uid-duplicate');
  });

  it('keeps a single-route decision open after every alternative has been discarded', () => {
    const { plan } = loaded(yaml('single'));
    let state: StateMap = {};
    for (const option of ['Norte', 'Sur', 'Este']) {
      state = act(plan, state, { type: 'discard', nodeId: 'DEC', option });
      expect(evaluatePlan(plan, state, NOW).nodes['DEC']?.status).toBe('available');
    }
    expect(evaluatePlan(plan, state, NOW).nodes['DEC']?.done).toBe(false);
    state = act(plan, state, { type: 'restore', nodeId: 'DEC', option: 'Sur' });
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Sur' });
    expect(selected(plan, state)).toEqual(['Sur']);
    expect(evaluatePlan(plan, state, NOW).nodes['FINAL']?.status).toBe('available');
  });

  it('keeps selected option identity and progress when labels are renamed', () => {
    const { plan } = loaded(yaml());
    const state = act(plan, {}, { type: 'choose', nodeId: 'DEC', option: 'Norte' });
    const renamed = loaded(yaml('multiple', '', ['Norte renovado', 'Sur', 'Este']));
    expect(selected(renamed.plan, state)).toEqual(['Norte renovado']);
    expect(renamed.plan.decisions['DEC']?.find((o) => o.label === 'Norte renovado')?.uid).toBe(NORTH);
  });

  it('exports selected and discarded paths by label and reimports the identical option identities', () => {
    const { plan, doc } = loaded(yaml());
    let state: StateMap = {};
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Norte' });
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Sur' });
    state = act(plan, state, { type: 'discard', nodeId: 'DEC', option: 'Este' });
    const text = renderYaml(doc, { states: { [U('d')]: state['DEC']! } });
    expect(text).toContain('discarded:');
    expect(text).toContain('choices:');
    const restored = loaded(text);
    expect(restored.plan.decisions['DEC']?.map((o) => o.uid)).toEqual([NORTH, SOUTH, EAST]);
    expect(restored.plan.nodes['DEC']?.declared?.choices).toEqual(['Norte', 'Sur']);
    expect(restored.plan.nodes['DEC']?.declared?.discarded).toEqual(['Este']);
  });

  it('retains legacy single-choice semantics and rejects multiple choices in single mode', () => {
    const { plan } = loaded(yaml('single'));
    let state: StateMap = {};
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Norte' });
    expect(evaluatePlan(plan, state, NOW).nodes['SUR']?.status).toBe('excluded');
    state = act(plan, state, { type: 'choose', nodeId: 'DEC', option: 'Sur' });
    expect(selected(plan, state)).toEqual(['Sur']);
    const r = loadPlanText(yaml('single', '{ choices: [Norte, Sur] }'), { now: NOW });
    expect(r.ok).toBe(false);
  });

  it('does not let a selected path also be declared discarded', () => {
    const r = loadPlanText(yaml('multiple', '{ choices: [Norte], discarded: [Norte] }'), { now: NOW });
    expect(r.ok).toBe(false);
  });
});
