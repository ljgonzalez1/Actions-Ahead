import { describe, expect, it } from 'vitest';
import { evaluatePlan } from '../src/index.ts';
import { detachChanges, planEdit, type EditOp } from '../src/edit/index.ts';
import { loadPlanDocument, loadPlanText, renderYaml, type LineDoc, type PlanDocument } from '../src/file/index.ts';
import { run } from './helpers.ts';

const uid = (character: string) => character.repeat(64);
const outer = uid('a');
const middle = uid('b');
const inner = uid('c');
const finish = uid('d');
const otherLine = uid('y');
const now = new Date('2026-11-10T12:00:00.000Z');

function fixture(): PlanDocument {
  const steps: LineDoc['steps'] = [
    { uid: outer, id: 'OUTER', type: 'milestone', title: 'Outer', group: { container: true } },
    { uid: middle, id: 'MIDDLE', type: 'milestone', title: 'Middle', group: { container: true, parent: outer, order: 0 } },
    { uid: inner, id: 'INNER', type: 'milestone', title: 'Inner', group: { container: true, parent: middle } },
    { uid: finish, id: 'FIRST', title: 'First', group: { parent: inner } },
    { uid: uid('e'), id: 'SECOND', title: 'Second', requires: 'FIRST', group: { parent: outer, order: 1 } },
    { uid: uid('f'), id: 'NEXT', title: 'Next', requires: 'OUTER' },
    { uid: uid('g'), id: 'AFTER', title: 'Wait after outer', type: 'wait', requires: 'none', auto_complete: 'OUTER.done + 1 h' },
  ];
  return {
    format: 8, plan: { uid: uid('p'), title: 'Groups' }, tabs: [], timeline: [],
    lines: [{ uid: uid('x'), id: 'ONE', name: 'One', steps }, { uid: otherLine, id: 'TWO', name: 'Two', steps: [] }],
  };
}

describe('nested group containment', () => {
  it('aggregates progress through three levels and keeps membership out of requirement edges', () => {
    const loaded = loadPlanDocument(fixture(), { now });
    expect(loaded.ok).toBe(true);
    const plan = loaded.plan!;
    expect(plan.groups?.children.OUTER).toEqual(['MIDDLE', 'SECOND']);
    expect(plan.groups?.parents.FIRST).toBe('INNER');
    expect(plan.edges.some((edge) => edge.from === 'FIRST' && edge.to === 'INNER')).toBe(false);
    expect(evaluatePlan(plan, {}, now).nodes.OUTER).toMatchObject({ status: 'locked', groupProgress: { done: 0, total: 2 } });
    const first = run(plan, {}, now, [{ type: 'check', nodeId: 'FIRST' }]);
    const partial = evaluatePlan(plan, first, now);
    expect(partial.nodes.MIDDLE?.done).toBe(true);
    expect(partial.nodes.OUTER?.done).toBe(false);
    expect(partial.nodes.SECOND?.status).toBe('available');
    const later = new Date(now.getTime() + 3_600_000);
    const completed = run(plan, first, later, [{ type: 'check', nodeId: 'SECOND' }]);
    const ready = evaluatePlan(plan, completed, later);
    expect(ready.nodes.OUTER).toMatchObject({ status: 'done', groupProgress: { done: 2, total: 2 } });
    expect(ready.nodes.NEXT?.status).toBe('available');
    expect(ready.dates.field('OUTER', 'done')?.date.toISOString()).toBe(later.toISOString());
    expect(ready.nodes.AFTER?.done).toBe(false);
    expect(evaluatePlan(plan, completed, new Date(later.getTime() + 3_600_000)).nodes.AFTER?.done).toBe(true);
    const yaml = renderYaml(loaded.document!);
    expect(loadPlanText(yaml, { now }).plan?.groups).toEqual(plan.groups);
  });

  it('rejects containment and aggregate-dependency cycles separately', () => {
    const doc = fixture();
    doc.lines[0]!.steps[0]!.group!.parent = inner;
    expect(loadPlanDocument(doc, { now }).issues).toContainEqual(expect.objectContaining({ code: 'group-cycle' }));
    delete doc.lines[0]!.steps[0]!.group!.parent;
    doc.lines[0]!.steps[3]!.requires = 'OUTER';
    expect(loadPlanDocument(doc, { now }).issues).toContainEqual(expect.objectContaining({ code: 'group-dependency-cycle' }));
    delete doc.lines[0]!.steps[3]!.requires;
    doc.lines[1]!.steps.push(doc.lines[0]!.steps.pop()!);
    doc.lines[1]!.steps[0]!.group = { parent: outer };
    expect(loadPlanDocument(doc, { now }).issues).toContainEqual(expect.objectContaining({ code: 'group-parent-invalid' }));
  });

  it('moves the subtree by UID and detaches children only with explicit approval', () => {
    const doc = fixture();
    const reparented = planEdit(doc, [{ op: 'step.update', uid: finish, set: { group: { parent: outer, order: 2 } } }], { now });
    expect(reparented.ok).toBe(true);
    expect(reparented.load?.plan?.nodes.FIRST).toMatchObject({ uid: finish, group: { parent: outer, order: 2 } });
    expect(reparented.load?.plan?.groups?.children.OUTER).toEqual(['MIDDLE', 'SECOND', 'FIRST']);
    const move: EditOp = { op: 'step.move', uid: outer, line: otherLine };
    const moved = planEdit(doc, [move], { now });
    expect(moved.ok).toBe(true);
    expect(moved.load?.plan?.nodes.FIRST).toMatchObject({ uid: finish, lane: 'TWO', group: { parent: inner } });
    expect(moved.edit.relatedSteps).toContain(finish);
    expect(moved.load?.plan?.nodes.NEXT?.req).toEqual(loadPlanDocument(doc, { now }).plan?.nodes.NEXT?.req);
    expect(planEdit(doc, [{ op: 'step.delete', uid: inner }], { now }).ok).toBe(false);
    expect(detachChanges(doc, 'INNER')).toContainEqual({ owner: 'FIRST', what: 'group' });
    const detached = planEdit(doc, [{ op: 'step.delete', uid: inner, detach: true }], { now });
    expect(detached.ok).toBe(true);
    expect(detached.load?.plan?.nodes.FIRST?.uid).toBe(finish);
    expect(detached.load?.plan?.groups?.parents.FIRST).toBeUndefined();
    expect(evaluatePlan(detached.load!.plan!, {}, now).nodes.MIDDLE).toMatchObject({ done: false, groupProgress: { done: 0, total: 0 } });
  });
});
