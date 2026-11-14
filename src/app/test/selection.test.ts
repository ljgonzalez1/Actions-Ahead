import { evaluatePlan, type CompiledPlan, type Evaluation, type NodeRecord } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { circleOutcome } from '../src/views/diagram/circle.ts';

/**
 * v0.8.3 request: Ctrl-click selects several steps to complete them at once (desktop only), Escape
 * deselects them (desktop only), holding Ctrl never shows the key map while a step is selected, and
 * the circle of a step completes it respecting permissions and requirements. Bulk completion goes in
 * the order of the plan, one request each through the normal path, each step checked again right
 * before it is sent, and reports what could not be completed and why.
 */

let compactNow = false;
let sel: typeof import('../src/app/selection.ts');
let commands: typeof import('../src/app/commands.ts');
let store: typeof import('../src/app/store.ts');

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] = globalThis;
  g['matchMedia'] = () => ({ matches: compactNow, addEventListener: () => undefined, removeEventListener: () => undefined });
  g['document'] ??= { documentElement: {}, cookie: '', addEventListener: () => undefined, visibilityState: 'visible', hidden: false };
  sel = await import('../src/app/selection.ts');
  commands = await import('../src/app/commands.ts');
  store = await import('../src/app/store.ts');
});

const NOW = new Date('2026-11-05T12:00:00Z');
const TEXT = `format: 0.8.3
plan:
  title: Mudanza
  start: "2026-11-04"
lines:
  - id: M
    name: Mudanza
    steps:
      - { id: CAJAS, title: Comprar cajas }
      - { id: EMBALAR, title: Embalar, requires: CAJAS }
      - { id: CAMION, title: Arrendar camión }
      - { id: FECHA, title: Fijar la fecha, input: { type: date, label: Día, required: true } }
      - { id: LISTA, title: Revisar la lista, checklist: [Ropa, Libros] }
      - { id: AVISO, type: milestone, title: Aviso, requires: EMBALAR }
      - { id: BLOQ, title: Bloqueado, requires: CAMION, blocked: "Falta la plata" }
`;
let plan: CompiledPlan;
const done: NodeRecord = { checked: true, choice: null, value: null, iteration: 0, doneAt: '2026-11-04T10:00:00.000Z', failedAck: null, updatedAt: '2026-11-04T10:00:00.000Z' };

beforeAll(() => {
  const r = loadPlanText(TEXT, { now: NOW });
  if (!r.plan) throw new Error(r.issues.map((i) => i.code).join(', '));
  plan = r.plan;
});

describe('the selection of several steps', () => {
  beforeEach(() => sel.clearMultiSelection());

  it('Ctrl-click adds or removes a step; the step selected before joins first', () => {
    sel.toggleInSelection('EMBALAR', 'CAJAS');
    expect([...sel.multiSelection()]).toEqual(['CAJAS', 'EMBALAR']);
    sel.toggleInSelection('CAJAS');
    expect([...sel.multiSelection()]).toEqual(['EMBALAR']);
    sel.toggleInSelection('EMBALAR');
    expect(sel.multiSelection().size).toBe(0);
  });

  it('a new revision drops the steps that no longer exist', () => {
    sel.setSelection(['CAJAS', 'GONE']);
    sel.pruneSelection(plan);
    expect([...sel.multiSelection()]).toEqual(['CAJAS']);
  });

  it('Escape deselects them on the desktop first, before closing the sheet (and not on phones)', () => {
    compactNow = false;
    sel.setSelection(['CAJAS', 'EMBALAR']);
    store.update({ selected: 'CAJAS', sheetOpen: true });
    expect(commands.closeActivePanel(false)).toBe(true);
    expect(sel.multiSelection().size).toBe(0);
    expect(store.getState().sheetOpen).toBe(true);
    // The next Escape closes the sheet
    expect(commands.closeActivePanel(false)).toBe(true);
    expect(store.getState().sheetOpen).toBe(false);
    // Phones: no selection of several steps there; Escape goes to the sheet
    sel.setSelection(['CAJAS']);
    store.update({ selected: 'CAJAS', sheetOpen: true });
    commands.closeActivePanel(true);
    expect(sel.multiSelection().size).toBe(1);
    expect(store.getState().sheetOpen).toBe(false);
    expect(commands.closeActivePanel(true)).toBe(false);
  });

  it('holding Ctrl shows no key map while a step is selected, nor on the phone presentation', () => {
    store.update({ selected: null, dialog: null, editor: null });
    compactNow = false;
    expect(commands.keyMapSuppressed()).toBe(false);
    sel.setSelection(['CAJAS']);
    expect(commands.keyMapSuppressed()).toBe(true);
    sel.clearMultiSelection();
    store.update({ selected: 'CAJAS' });
    expect(commands.keyMapSuppressed()).toBe(true);
    store.update({ selected: null });
    compactNow = true;
    expect(commands.keyMapSuppressed()).toBe(true);
    compactNow = false;
    commands.setRecordingKeys(true);
    expect(commands.keyMapSuppressed()).toBe(true);
    commands.setRecordingKeys(false);
  });
});

describe('completing the selected steps', () => {
  it('previews in the order of the plan: a step that needs another one of the selection goes after it', () => {
    const r = sel.previewBulkCompletion(plan, {}, NOW, {}, ['EMBALAR', 'CAJAS']);
    expect(r.done).toEqual(['CAJAS', 'EMBALAR']);
    expect(r.problems).toEqual([]);
  });

  it('reports each step that cannot be completed with its reason', () => {
    const r = sel.previewBulkCompletion(plan, { CAMION: done }, NOW, {}, ['AVISO', 'FECHA', 'LISTA', 'BLOQ', 'CAMION', 'EMBALAR', 'GONE']);
    const by = Object.fromEntries(r.outcomes.map((o) => [o.id, o]));
    expect(by['CAMION']).toMatchObject({ result: 'skipped', reason: 'already-done' });
    expect(by['FECHA']).toMatchObject({ result: 'skipped', reason: 'needs-input' });
    expect(by['LISTA']).toMatchObject({ result: 'failed', code: 'checklist-pending' });
    expect(by['BLOQ']).toMatchObject({ result: 'failed', code: 'blocked-manual' });
    expect(by['EMBALAR']).toMatchObject({ result: 'failed', code: 'requirements-pending' });
    expect(by['AVISO']).toMatchObject({ result: 'failed', code: 'auto-step' });
    expect(by['GONE']).toMatchObject({ result: 'skipped', reason: 'missing' });
    expect(r.done).toEqual([]);
  });

  it('a shared (read-only) plan completes nothing', () => {
    const r = sel.previewBulkCompletion(plan, {}, NOW, {}, ['CAJAS'], true);
    expect(r.outcomes).toEqual([{ id: 'CAJAS', result: 'skipped', reason: 'read-only' }]);
  });

  /** A fake server: completing a step changes the state the next check reads */
  function fake(opts: { failOn?: string } = {}) {
    let state: Record<string, NodeRecord> = {};
    const sent: string[] = [];
    const current = (): { plan: CompiledPlan; ev: Evaluation; readOnly: boolean } => ({ plan, ev: evaluatePlan(plan, state, NOW), readOnly: false });
    const complete = async (id: string) => {
      sent.push(id);
      if (id === opts.failOn) throw new Error('network');
      state = { ...state, [id]: done };
    };
    return { current, complete, sent, set: (s: Record<string, NodeRecord>) => (state = s) };
  }

  it('sends one request per step, in order, checking each one right before it is sent', async () => {
    const f = fake();
    const r = await sel.completeInOrder(['EMBALAR', 'CAJAS', 'CAMION'], f);
    const order = sel.inPlanOrder(plan, ['EMBALAR', 'CAJAS', 'CAMION']);
    // The plan's order puts CAJAS before EMBALAR (its requirement)
    expect(order.indexOf('CAJAS')).toBeLessThan(order.indexOf('EMBALAR'));
    expect(f.sent).toEqual(order);
    expect(r.done).toEqual(order);
    expect(r.problems).toEqual([]);
  });

  it('a step the server did not confirm stops the rest (reported as not attempted), never a silent failure', async () => {
    const f = fake({ failOn: 'CAJAS' });
    const r = await sel.completeInOrder(['CAJAS', 'EMBALAR', 'CAMION'], f);
    expect(f.sent).toEqual(['CAJAS']);
    const by = Object.fromEntries(r.outcomes.map((o) => [o.id, o]));
    expect(by['CAJAS']).toEqual({ id: 'CAJAS', result: 'failed', reason: 'not-confirmed' });
    expect(by['EMBALAR']).toEqual({ id: 'EMBALAR', result: 'skipped', reason: 'not-attempted' });
    expect(by['CAMION']).toEqual({ id: 'CAMION', result: 'skipped', reason: 'not-attempted' });
  });

  it('what is not possible is not sent (the rules are the same as for one step)', async () => {
    const f = fake();
    const r = await sel.completeInOrder(['LISTA', 'BLOQ', 'CAMION'], f);
    expect(f.sent).toEqual(['CAMION']);
    expect(r.done).toEqual(['CAMION']);
    expect(Object.fromEntries(r.problems.map((p) => [p.id, p.code]))).toEqual({ LISTA: 'checklist-pending', BLOQ: 'blocked-manual' });
  });
});

describe('the circle of a step (v0.8.3 request)', () => {
  const ev = () => evaluatePlan(plan, { CAMION: done }, NOW);
  it('completes an available task, unchecks a done one, and explains anything else', () => {
    expect(circleOutcome(plan, ev(), 'CAJAS', false)).toEqual({ action: 'check' });
    expect(circleOutcome(plan, ev(), 'CAMION', false)).toEqual({ action: 'uncheck' });
    expect(circleOutcome(plan, ev(), 'EMBALAR', false)).toMatchObject({ action: 'explain', code: 'requirements-pending' });
    expect(circleOutcome(plan, ev(), 'LISTA', false)).toMatchObject({ action: 'explain', code: 'checklist-pending' });
    expect(circleOutcome(plan, ev(), 'BLOQ', false)).toMatchObject({ action: 'explain', code: 'blocked-manual', params: { reason: 'Falta la plata' } });
    expect(circleOutcome(plan, ev(), 'AVISO', false)).toMatchObject({ action: 'explain', code: 'not-checkable' });
    expect(circleOutcome(plan, ev(), 'GONE', false)).toMatchObject({ action: 'explain', code: 'step-unknown' });
  });

  it('a step that asks for a value goes the normal way (its field opens), and a shared plan only explains', () => {
    expect(circleOutcome(plan, ev(), 'FECHA', false)).toEqual({ action: 'confirm' });
    expect(circleOutcome(plan, ev(), 'CAJAS', true)).toMatchObject({ action: 'explain', code: 'read-only' });
  });
});
