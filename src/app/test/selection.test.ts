import { evaluatePlan, type CompiledPlan, type Evaluation, type NodeRecord } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { circleOutcome } from '../src/views/diagram/circle.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * Owner's request: Ctrl-click selects several steps to complete them at once (desktop only), Escape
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
const TEXT = `format: ${FORMAT_VERSION}
plan:
  title: Moving
  start: "2026-11-04"
lines:
  - id: M
    name: Moving
    steps:
      - { id: BOXES, title: Buy boxes }
      - { id: EMBALAR, title: Embalar, requires: BOXES }
      - { id: TRUCK, title: Rent a truck }
      - { id: DATED, title: Set the date, input: { type: date, label: Day, required: true } }
      - { id: LIST, title: Check the list, checklist: [Clothes, Books] }
      - { id: NOTICE, type: milestone, title: Notice, requires: EMBALAR }
      - { id: BLOQ, title: Blocked, requires: TRUCK, blocked: "The money is missing" }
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
    sel.toggleInSelection('EMBALAR', 'BOXES');
    expect([...sel.multiSelection()]).toEqual(['BOXES', 'EMBALAR']);
    sel.toggleInSelection('BOXES');
    expect([...sel.multiSelection()]).toEqual(['EMBALAR']);
    sel.toggleInSelection('EMBALAR');
    expect(sel.multiSelection().size).toBe(0);
  });

  it('a new revision drops the steps that no longer exist', () => {
    sel.setSelection(['BOXES', 'GONE']);
    sel.pruneSelection(plan);
    expect([...sel.multiSelection()]).toEqual(['BOXES']);
  });

  it('Escape deselects them on the desktop first, before closing the sheet (and not on phones)', () => {
    compactNow = false;
    sel.setSelection(['BOXES', 'EMBALAR']);
    store.update({ selected: 'BOXES', sheetOpen: true });
    expect(commands.closeActivePanel(false)).toBe(true);
    expect(sel.multiSelection().size).toBe(0);
    expect(store.getState().sheetOpen).toBe(true);
    // The next Escape closes the sheet
    expect(commands.closeActivePanel(false)).toBe(true);
    expect(store.getState().sheetOpen).toBe(false);
    // Phones: no selection of several steps there; Escape goes to the sheet
    sel.setSelection(['BOXES']);
    store.update({ selected: 'BOXES', sheetOpen: true });
    commands.closeActivePanel(true);
    expect(sel.multiSelection().size).toBe(1);
    expect(store.getState().sheetOpen).toBe(false);
    expect(commands.closeActivePanel(true)).toBe(false);
  });

  it('holding Ctrl shows no key map while a step is selected, nor on the phone presentation', () => {
    store.update({ selected: null, dialog: null, editor: null });
    compactNow = false;
    expect(commands.keyMapSuppressed()).toBe(false);
    sel.setSelection(['BOXES']);
    expect(commands.keyMapSuppressed()).toBe(true);
    sel.clearMultiSelection();
    store.update({ selected: 'BOXES' });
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
    const r = sel.previewBulkCompletion(plan, {}, NOW, {}, ['EMBALAR', 'BOXES']);
    expect(r.done).toEqual(['BOXES', 'EMBALAR']);
    expect(r.problems).toEqual([]);
  });

  it('reports each step that cannot be completed with its reason', () => {
    const r = sel.previewBulkCompletion(plan, { TRUCK: done }, NOW, {}, ['NOTICE', 'DATED', 'LIST', 'BLOQ', 'TRUCK', 'EMBALAR', 'GONE']);
    const by = Object.fromEntries(r.outcomes.map((o) => [o.id, o]));
    expect(by['TRUCK']).toMatchObject({ result: 'skipped', reason: 'already-done' });
    expect(by['DATED']).toMatchObject({ result: 'skipped', reason: 'needs-input' });
    expect(by['LIST']).toMatchObject({ result: 'failed', code: 'checklist-pending' });
    expect(by['BLOQ']).toMatchObject({ result: 'failed', code: 'blocked-manual' });
    expect(by['EMBALAR']).toMatchObject({ result: 'failed', code: 'requirements-pending' });
    expect(by['NOTICE']).toMatchObject({ result: 'failed', code: 'auto-step' });
    expect(by['GONE']).toMatchObject({ result: 'skipped', reason: 'missing' });
    expect(r.done).toEqual([]);
  });

  it('a shared (read-only) plan completes nothing', () => {
    const r = sel.previewBulkCompletion(plan, {}, NOW, {}, ['BOXES'], true);
    expect(r.outcomes).toEqual([{ id: 'BOXES', result: 'skipped', reason: 'read-only' }]);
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
    const r = await sel.completeInOrder(['EMBALAR', 'BOXES', 'TRUCK'], f);
    const order = sel.inPlanOrder(plan, ['EMBALAR', 'BOXES', 'TRUCK']);
    // The plan's order puts BOXES before EMBALAR (its requirement)
    expect(order.indexOf('BOXES')).toBeLessThan(order.indexOf('EMBALAR'));
    expect(f.sent).toEqual(order);
    expect(r.done).toEqual(order);
    expect(r.problems).toEqual([]);
  });

  it('a step the server did not confirm stops the rest (reported as not attempted), never a silent failure', async () => {
    const f = fake({ failOn: 'BOXES' });
    const r = await sel.completeInOrder(['BOXES', 'EMBALAR', 'TRUCK'], f);
    expect(f.sent).toEqual(['BOXES']);
    const by = Object.fromEntries(r.outcomes.map((o) => [o.id, o]));
    expect(by['BOXES']).toEqual({ id: 'BOXES', result: 'failed', reason: 'not-confirmed' });
    expect(by['EMBALAR']).toEqual({ id: 'EMBALAR', result: 'skipped', reason: 'not-attempted' });
    expect(by['TRUCK']).toEqual({ id: 'TRUCK', result: 'skipped', reason: 'not-attempted' });
  });

  it('what is not possible is not sent (the rules are the same as for one step)', async () => {
    const f = fake();
    const r = await sel.completeInOrder(['LIST', 'BLOQ', 'TRUCK'], f);
    expect(f.sent).toEqual(['TRUCK']);
    expect(r.done).toEqual(['TRUCK']);
    expect(Object.fromEntries(r.problems.map((p) => [p.id, p.code]))).toEqual({ LIST: 'checklist-pending', BLOQ: 'blocked-manual' });
  });
});

describe(`the circle of a step (${FORMAT_VERSION} request)`, () => {
  const ev = () => evaluatePlan(plan, { TRUCK: done }, NOW);
  it('completes an available task, unchecks a done one, and explains anything else', () => {
    expect(circleOutcome(plan, ev(), 'BOXES', false)).toEqual({ action: 'check' });
    expect(circleOutcome(plan, ev(), 'TRUCK', false)).toEqual({ action: 'uncheck' });
    expect(circleOutcome(plan, ev(), 'EMBALAR', false)).toMatchObject({ action: 'explain', code: 'requirements-pending' });
    expect(circleOutcome(plan, ev(), 'LIST', false)).toMatchObject({ action: 'explain', code: 'checklist-pending' });
    expect(circleOutcome(plan, ev(), 'BLOQ', false)).toMatchObject({ action: 'explain', code: 'blocked-manual', params: { reason: 'The money is missing' } });
    expect(circleOutcome(plan, ev(), 'NOTICE', false)).toMatchObject({ action: 'explain', code: 'not-checkable' });
    expect(circleOutcome(plan, ev(), 'GONE', false)).toMatchObject({ action: 'explain', code: 'step-unknown' });
  });

  it('a step that asks for a value goes the normal way (its field opens), and a shared plan only explains', () => {
    expect(circleOutcome(plan, ev(), 'DATED', false)).toEqual({ action: 'confirm' });
    expect(circleOutcome(plan, ev(), 'BOXES', true)).toMatchObject({ action: 'explain', code: 'read-only' });
  });
});
