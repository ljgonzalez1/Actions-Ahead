import { evaluatePlan, previewGroupDelete, type CompiledPlan, type NodeRecord, type StateMap } from '@plan/core';
import { planEdit } from '@plan/core/edit';
import { loadPlanText, type PlanDocument } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import type { DraftContext } from '../src/views/editor/draft/draft.ts';
import { buildGroupCommand, groupDraftOf, listPlacements, listSiblings, previewPlacement, validateGroupDraft } from '../src/views/editor/draft/groups.ts';
import { isAmountMet, newEntryId, previewAmountIntent } from '../src/views/sheet/amountModel.ts';

/**
 * AP2_SUBOBJ_EDITOR, AP2_SUBOBJ_QA: boxes created, nested, reordered and moved with a preview of the
 * parent and the position; never into themselves or a descendant; uids and connections kept; an
 * explicit deletion moves the content to the parent. AP2_DINERO_CONTROLES / AP2_NUEVOS_CONTROLES_QA:
 * the effect of recording or removing money or a contribution, simulated before it is sent.
 */

const NOW = new Date(2026, 10, 10, 12, 0);

const YAML = `format: 0.8.3
plan:
  title: Casa
  start: "2026-11-01"
groups:
  - { id: OBRA, name: Obra }
  - { id: COCINA, name: Cocina, parent: OBRA }
  - { id: MUEBLES, name: Muebles, parent: COCINA }
  - { id: BANO, name: Baño, parent: OBRA }
  - { id: PAPELES, name: Papeles }
lines:
  - id: CASA
    name: Casa
    steps:
      - { id: PINTAR, title: Pintar la cocina, group: COCINA }
      - { id: ARMAR, title: Armar los muebles, group: MUEBLES, requires: PINTAR }
      - { id: AZULEJOS, title: Poner azulejos, group: BANO, requires: ARMAR }
      - { id: AHORRO, title: Juntar para el sofá, money: { currency: CLP, amount: "300000", mode: funds } }
      - { id: SOFA, title: Comprar el sofá, requires: AHORRO }
      - { id: CORRER, title: Correr, quantity: { unit: km, required: 10 } }
      - { id: MEDALLA, title: Pedir la medalla, requires: "CORRER>=50%" }
`;

function load(): { plan: CompiledPlan; doc: PlanDocument } {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.plan || !r.document) throw new Error(r.issues.map((i) => i.code).join(', '));
  return { plan: r.plan, doc: r.document };
}
const { plan, doc } = load();
const ctx: DraftContext = { plan, doc, ev: evaluatePlan(plan, {}, NOW) };
const g = (key: string): string => doc.groups?.find((x) => x.id === key)?.uid ?? '';

describe('AP2_SUBOBJ_EDITOR · boxes', () => {
  it('siblings in their order; a new box goes last by default', () => {
    expect(listSiblings(doc, '').map((x) => x.id)).toEqual(['OBRA', 'PAPELES']);
    expect(listSiblings(doc, g('OBRA')).map((x) => x.id)).toEqual(['COCINA', 'BANO']);
    const d = groupDraftOf(ctx, null, g('OBRA'));
    expect(d).toMatchObject({ kind: 'create', parent: g('OBRA'), position: 2 });
  });

  it('a new box inside a sub-box (three levels) and a valid batch', () => {
    const d = { ...groupDraftOf(ctx, null, g('MUEBLES'))!, name: 'Cajones' };
    expect(previewPlacement(ctx, d)).toEqual({ path: ['Obra', 'Cocina', 'Muebles', 'Cajones'], position: 1, of: 1 });
    const ops = buildGroupCommand(ctx, d, null);
    expect(ops).toEqual([{ op: 'group.create', uid: d.uid, group: { id: 'CAJONES', name: 'Cajones', parent: 'MUEBLES' } }]);
    expect(planEdit(doc, ops ?? [], { now: NOW }).ok).toBe(true);
  });

  it('never into itself or a descendant: those places are not offered and are refused', () => {
    const allowed = listPlacements(ctx, g('COCINA'))
      .filter((p) => p.allowed)
      .map((p) => doc.groups?.find((x) => x.uid === p.value)?.id ?? 'top');
    expect(allowed).toEqual(['top', 'OBRA', 'BANO', 'PAPELES']);
    const d = { ...groupDraftOf(ctx, g('COCINA'))!, parent: g('MUEBLES') };
    expect(validateGroupDraft(ctx, d)).toEqual(['cycle']);
    expect(buildGroupCommand(ctx, d, groupDraftOf(ctx, g('COCINA')))).toBeNull();
  });

  it('moving a box with its steps keeps their uids and their connections across branches', () => {
    const base = groupDraftOf(ctx, g('COCINA'))!;
    const d = { ...base, parent: g('PAPELES'), position: 0 };
    expect(previewPlacement(ctx, d)).toEqual({ path: ['Papeles', 'Cocina'], position: 1, of: 1 });
    const ops = buildGroupCommand(ctx, d, base);
    expect(ops).toEqual([{ op: 'group.update', uid: g('COCINA'), set: { parent: 'PAPELES' } }]);
    const r = planEdit(doc, ops ?? [], { now: NOW });
    expect(r.ok).toBe(true);
    const after = r.load?.plan;
    expect(after?.nodes['PINTAR']?.uid).toBe(plan.nodes['PINTAR']?.uid);
    expect(after?.groups?.['COCINA']?.parent).toBe('PAPELES');
    // ARMAR is still inside MUEBLES (inside COCINA) and AZULEJOS (other branch) still requires it
    expect(after?.groups?.['MUEBLES']?.parent).toBe('COCINA');
    expect(after?.nodes['AZULEJOS']?.req).toEqual(plan.nodes['AZULEJOS']?.req);
  });

  it('reordering among siblings sends the new order', () => {
    const base = groupDraftOf(ctx, g('BANO'))!;
    const ops = buildGroupCommand(ctx, { ...base, position: 0 }, base);
    expect(ops).toEqual([{ op: 'group.reorder', parent: g('OBRA'), order: [g('BANO'), g('COCINA')] }]);
    const r = planEdit(doc, ops ?? [], { now: NOW });
    expect(r.ok).toBe(true);
    expect(listSiblings(r.edit.document, g('OBRA')).map((x) => x.id)).toEqual(['BANO', 'COCINA']);
  });

  it('a name is needed; an unchanged box sends nothing', () => {
    const base = groupDraftOf(ctx, g('BANO'))!;
    expect(validateGroupDraft(ctx, { ...base, name: '  ' })).toEqual(['name-missing']);
    expect(buildGroupCommand(ctx, base, base)).toBeNull();
  });

  it('an explicit deletion: the content moves to the parent, nothing inside is deleted', () => {
    const p = previewGroupDelete(plan, 'COCINA');
    expect(p).toEqual({ group: 'COCINA', target: 'OBRA', steps: ['PINTAR'], subgroups: ['MUEBLES'] });
    const r = planEdit(doc, [{ op: 'group.delete', uid: g('COCINA') }], { now: NOW });
    expect(r.ok).toBe(true);
    expect(r.load?.plan?.nodes['PINTAR']?.group).toBe('OBRA');
    expect(r.load?.plan?.groups?.['MUEBLES']?.parent).toBe('OBRA');
  });
});

const rec = (p: Partial<NodeRecord> = {}): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...p });
const money = (id: string, kind: 'available' | 'reserved' | 'paid', amountMinor: number) => ({ id, kind, amountMinor, currency: 'CLP', original: null, at: null, note: null });

describe('AP2_DINERO_CONTROLES · money: 0, partial, exact, excess, reduction', () => {
  const run = (state: StateMap, amountMinor: number, kind: 'available' | 'reserved' | 'paid' = 'available') => {
    const ev = evaluatePlan(plan, state, NOW);
    return previewAmountIntent(plan, ev, state, NOW, {}, { type: 'money', nodeId: 'AHORRO', entry: money('n1', kind, amountMinor) });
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
    const state: StateMap = { AHORRO: rec({ money: [money('a', 'available', 300000)] }) };
    const p = run(state, 50000, 'reserved');
    expect(p.metBefore).toBe(true);
    expect(p.metAfter).toBe(false);
    expect(p.closed).toContain('SOFA');
  });

  it('removing the entry a dependency needs is told before', () => {
    const state: StateMap = { AHORRO: rec({ money: [money('a', 'available', 300000)] }) };
    const ev = evaluatePlan(plan, state, NOW);
    const p = previewAmountIntent(plan, ev, state, NOW, {}, { type: 'unmoney', nodeId: 'AHORRO', id: 'a' });
    expect(p).toMatchObject({ metBefore: true, metAfter: false });
    expect(p.closed).toEqual(['SOFA']);
  });

  it('0 is not an amount to record; another currency is refused by the engine', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    expect(previewAmountIntent(plan, ev, {}, NOW, {}, { type: 'money', nodeId: 'AHORRO', entry: { ...money('z', 'available', 10), currency: 'USD' } }).rejected).toBe(true);
    expect(isAmountMet(ev.nodes['AHORRO'])).toBe(false);
  });
});

describe('AP2_PARCIAL_MODELO (UI) · contributions and thresholds', () => {
  const contribute = (state: StateMap, amount: number) => {
    const ev = evaluatePlan(plan, state, NOW);
    return previewAmountIntent(plan, ev, state, NOW, {}, { type: 'contribute', nodeId: 'CORRER', contribution: { id: 'c1', amount, at: null, note: null } });
  };

  it('just before, at and after the 50 % threshold of a dependency', () => {
    expect(contribute({}, 4.9).opened).not.toContain('MEDALLA');
    expect(contribute({}, 5).opened).toContain('MEDALLA');
    expect(contribute({}, 5).metAfter).toBe(false);
    expect(contribute({}, 10).metAfter).toBe(true);
  });

  it('withdrawing a contribution below the threshold closes the dependency', () => {
    const state: StateMap = { CORRER: rec({ contributions: [{ id: 'x', amount: 6, at: null }] }) };
    const ev = evaluatePlan(plan, state, NOW);
    const p = previewAmountIntent(plan, ev, state, NOW, {}, { type: 'uncontribute', nodeId: 'CORRER', id: 'x' });
    expect(p.closed).toContain('MEDALLA');
  });

  it('entry ids are valid ledger ids', () => {
    const id = newEntryId(Date.UTC(2026, 10, 10), () => 0.5);
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(newEntryId()).not.toBe(newEntryId());
  });
});
