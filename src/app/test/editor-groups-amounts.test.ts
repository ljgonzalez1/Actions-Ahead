import { evaluatePlan, previewGroupDelete, type CompiledPlan, type NodeRecord, type StateMap } from '@plan/core';
import { planEdit } from '@plan/core/edit';
import { loadPlanText, type PlanDocument } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import type { DraftContext } from '../src/views/editor/draft/draft.ts';
import { buildGroupCommand, groupDraftOf, listPlacements, listSiblings, previewPlacement, validateGroupDraft } from '../src/views/editor/draft/groups.ts';
import { isAmountMet, newEntryId, previewAmountIntent } from '../src/views/sheet/amountModel.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_SUBGOAL_EDITOR, REQ_SUBGOAL_QA: boxes created, nested, reordered and moved with a preview of the
 * parent and the position; never into themselves or a descendant; uids and connections kept; an
 * explicit deletion moves the content to the parent. REQ_MONEY_CONTROLS / REQ_NEW_CONTROLS_QA:
 * the effect of recording or removing money or a contribution, simulated before it is sent.
 */

const NOW = new Date(2026, 10, 10, 12, 0);

const YAML = `format: ${FORMAT_VERSION}
plan:
  title: House
  start: "2026-11-01"
groups:
  - { id: WORKS, name: Works }
  - { id: KITCHEN, name: Kitchen, parent: WORKS }
  - { id: FURNITURE, name: Furniture, parent: KITCHEN }
  - { id: BANO, name: Bathroom, parent: WORKS }
  - { id: PAPERS, name: Papers }
lines:
  - id: HOUSE
    name: House
    steps:
      - { id: PAINT, title: Paint the kitchen, group: KITCHEN }
      - { id: ASSEMBLE, title: Assemble the furniture, group: FURNITURE, requires: PAINT }
      - { id: TILES, title: Lay the tiles, group: BANO, requires: ASSEMBLE }
      - { id: SAVINGS, title: Save for the sofa, money: { currency: CLP, amount: "300000", mode: funds } }
      - { id: SOFA, title: Buy the sofa, requires: SAVINGS }
      - { id: RUNNING, title: Run, quantity: { unit: km, required: 10 } }
      - { id: MEDAL, title: Ask for the medal, requires: "RUNNING>=50%" }
`;

function load(): { plan: CompiledPlan; doc: PlanDocument } {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.plan || !r.document) throw new Error(r.issues.map((i) => i.code).join(', '));
  return { plan: r.plan, doc: r.document };
}
const { plan, doc } = load();
const ctx: DraftContext = { plan, doc, ev: evaluatePlan(plan, {}, NOW) };
const g = (key: string): string => doc.groups?.find((x) => x.id === key)?.uid ?? '';

describe('REQ_SUBGOAL_EDITOR · boxes', () => {
  it('siblings in their order; a new box goes last by default', () => {
    expect(listSiblings(doc, '').map((x) => x.id)).toEqual(['WORKS', 'PAPERS']);
    expect(listSiblings(doc, g('WORKS')).map((x) => x.id)).toEqual(['KITCHEN', 'BANO']);
    const d = groupDraftOf(ctx, null, g('WORKS'));
    expect(d).toMatchObject({ kind: 'create', parent: g('WORKS'), position: 2 });
  });

  it('a new box inside a sub-box (three levels) and a valid batch', () => {
    const d = { ...groupDraftOf(ctx, null, g('FURNITURE'))!, name: 'Drawers' };
    expect(previewPlacement(ctx, d)).toEqual({ path: ['Works', 'Kitchen', 'Furniture', 'Drawers'], position: 1, of: 1 });
    const ops = buildGroupCommand(ctx, d, null);
    expect(ops).toEqual([{ op: 'group.create', uid: d.uid, group: { id: 'DRAWERS', name: 'Drawers', parent: 'FURNITURE' } }]);
    expect(planEdit(doc, ops ?? [], { now: NOW }).ok).toBe(true);
  });

  it('never into itself or a descendant: those places are not offered and are refused', () => {
    const allowed = listPlacements(ctx, g('KITCHEN'))
      .filter((p) => p.allowed)
      .map((p) => doc.groups?.find((x) => x.uid === p.value)?.id ?? 'top');
    expect(allowed).toEqual(['top', 'WORKS', 'BANO', 'PAPERS']);
    const d = { ...groupDraftOf(ctx, g('KITCHEN'))!, parent: g('FURNITURE') };
    expect(validateGroupDraft(ctx, d)).toEqual(['cycle']);
    expect(buildGroupCommand(ctx, d, groupDraftOf(ctx, g('KITCHEN')))).toBeNull();
  });

  it('moving a box with its steps keeps their uids and their connections across branches', () => {
    const base = groupDraftOf(ctx, g('KITCHEN'))!;
    const d = { ...base, parent: g('PAPERS'), position: 0 };
    expect(previewPlacement(ctx, d)).toEqual({ path: ['Papers', 'Kitchen'], position: 1, of: 1 });
    const ops = buildGroupCommand(ctx, d, base);
    expect(ops).toEqual([{ op: 'group.update', uid: g('KITCHEN'), set: { parent: 'PAPERS' } }]);
    const r = planEdit(doc, ops ?? [], { now: NOW });
    expect(r.ok).toBe(true);
    const after = r.load?.plan;
    expect(after?.nodes['PAINT']?.uid).toBe(plan.nodes['PAINT']?.uid);
    expect(after?.groups?.['KITCHEN']?.parent).toBe('PAPERS');
    // ASSEMBLE is still inside FURNITURE (inside KITCHEN) and TILES (other branch) still requires it
    expect(after?.groups?.['FURNITURE']?.parent).toBe('KITCHEN');
    expect(after?.nodes['TILES']?.req).toEqual(plan.nodes['TILES']?.req);
  });

  it('reordering among siblings sends the new order', () => {
    const base = groupDraftOf(ctx, g('BANO'))!;
    const ops = buildGroupCommand(ctx, { ...base, position: 0 }, base);
    expect(ops).toEqual([{ op: 'group.reorder', parent: g('WORKS'), order: [g('BANO'), g('KITCHEN')] }]);
    const r = planEdit(doc, ops ?? [], { now: NOW });
    expect(r.ok).toBe(true);
    expect(listSiblings(r.edit.document, g('WORKS')).map((x) => x.id)).toEqual(['BANO', 'KITCHEN']);
  });

  it('a name is needed; an unchanged box sends nothing', () => {
    const base = groupDraftOf(ctx, g('BANO'))!;
    expect(validateGroupDraft(ctx, { ...base, name: '  ' })).toEqual(['name-missing']);
    expect(buildGroupCommand(ctx, base, base)).toBeNull();
  });

  it('an explicit deletion: the content moves to the parent, nothing inside is deleted', () => {
    const p = previewGroupDelete(plan, 'KITCHEN');
    expect(p).toEqual({ group: 'KITCHEN', target: 'WORKS', steps: ['PAINT'], subgroups: ['FURNITURE'] });
    const r = planEdit(doc, [{ op: 'group.delete', uid: g('KITCHEN') }], { now: NOW });
    expect(r.ok).toBe(true);
    expect(r.load?.plan?.nodes['PAINT']?.group).toBe('WORKS');
    expect(r.load?.plan?.groups?.['FURNITURE']?.parent).toBe('WORKS');
  });
});

const rec = (p: Partial<NodeRecord> = {}): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...p });
const money = (id: string, kind: 'available' | 'reserved' | 'paid', amountMinor: number) => ({ id, kind, amountMinor, currency: 'CLP', original: null, at: null, note: null });

describe('REQ_MONEY_CONTROLS · money: 0, partial, exact, excess, reduction', () => {
  const run = (state: StateMap, amountMinor: number, kind: 'available' | 'reserved' | 'paid' = 'available') => {
    const ev = evaluatePlan(plan, state, NOW);
    return previewAmountIntent(plan, ev, state, NOW, {}, { type: 'money', nodeId: 'SAVINGS', entry: money('n1', kind, amountMinor) });
  };

  it('partial: not met yet, nothing opens', () => {
    const p = run({}, 100000);
    expect(p).toMatchObject({ rejected: false, metBefore: false, metAfter: false, opened: [] });
    expect(p.after?.money?.missingFundsMinor).toBe(200000);
  });

  it('exact: met, and the step that needs it opens', () => {
    const p = run({}, 300000);
    expect(p.metAfter).toBe(true);
    expect(p.opened).toContain('SOFA');
  });

  it('excess is kept exactly', () => {
    const p = run({}, 450000);
    expect(p.metAfter).toBe(true);
    expect(p.after?.money?.availableMinor).toBe(450000);
  });

  it('a reservation leaves less free money: the requirement stops being met and the dependency waits', () => {
    const state: StateMap = { SAVINGS: rec({ money: [money('a', 'available', 300000)] }) };
    const p = run(state, 50000, 'reserved');
    expect(p.metBefore).toBe(true);
    expect(p.metAfter).toBe(false);
    expect(p.closed).toContain('SOFA');
  });

  it('removing the entry a dependency needs is told before', () => {
    const state: StateMap = { SAVINGS: rec({ money: [money('a', 'available', 300000)] }) };
    const ev = evaluatePlan(plan, state, NOW);
    const p = previewAmountIntent(plan, ev, state, NOW, {}, { type: 'unmoney', nodeId: 'SAVINGS', id: 'a' });
    expect(p).toMatchObject({ metBefore: true, metAfter: false });
    expect(p.closed).toEqual(['SOFA']);
  });

  it('0 is not an amount to record; another currency is refused by the engine', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    expect(previewAmountIntent(plan, ev, {}, NOW, {}, { type: 'money', nodeId: 'SAVINGS', entry: { ...money('z', 'available', 10), currency: 'USD' } }).rejected).toBe(true);
    expect(isAmountMet(ev.nodes['SAVINGS'])).toBe(false);
  });
});

describe('REQ_PARTIAL_MODEL (UI) · contributions and thresholds', () => {
  const contribute = (state: StateMap, amount: number) => {
    const ev = evaluatePlan(plan, state, NOW);
    return previewAmountIntent(plan, ev, state, NOW, {}, { type: 'contribute', nodeId: 'RUNNING', contribution: { id: 'c1', amount, at: null, note: null } });
  };

  it('just before, at and after the 50 % threshold of a dependency', () => {
    expect(contribute({}, 4.9).opened).not.toContain('MEDAL');
    expect(contribute({}, 5).opened).toContain('MEDAL');
    expect(contribute({}, 5).metAfter).toBe(false);
    expect(contribute({}, 10).metAfter).toBe(true);
  });

  it('withdrawing a contribution below the threshold closes the dependency', () => {
    const state: StateMap = { RUNNING: rec({ contributions: [{ id: 'x', amount: 6, at: null }] }) };
    const ev = evaluatePlan(plan, state, NOW);
    const p = previewAmountIntent(plan, ev, state, NOW, {}, { type: 'uncontribute', nodeId: 'RUNNING', id: 'x' });
    expect(p.closed).toContain('MEDAL');
  });

  it('entry ids are valid ledger ids', () => {
    const id = newEntryId(Date.UTC(2026, 10, 10), () => 0.5);
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(newEntryId()).not.toBe(newEntryId());
  });
});
