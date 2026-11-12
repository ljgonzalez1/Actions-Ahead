import { applyEdits, type EditOp } from '@plan/core/edit';
import type { PlanDocument } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { flatChildren, visibleChildren, locationOptions } from '../src/lib/groupHierarchy.ts';
import { toForm, buildStepOperations, validateStepDraft } from '../src/views/editor/stepDraft.ts';
import { canSaveEditor } from '../src/views/editor/editorFlow.ts';
const U = (letter: string) => letter.repeat(64);
const L = U('a'), A = U('b'), B = U('c'), C = U('d'), S = U('e'), NEXT = U('f');
const doc = (): PlanDocument => ({ format: 8, plan: { uid: U('p'), title: 'Groups' }, lines: [{
  uid: L, id: 'GROUP', name: 'Group', groups: [
    { uid: A, name: 'First' }, { uid: B, name: 'Second', parent: A }, { uid: C, name: 'Third', parent: B },
  ], steps: [{ uid: S, id: 'CURRENT', title: 'Current', group: C }],
}] });
const edit = (ops: EditOp[]) => applyEdits(doc(), ops);
describe('12.3: nested group/editor contracts beyond two levels', () => {
  it('three nested group levels lead to a fourth-level step without losing UID', () => {
    expect(flatChildren(doc().lines[0]!).map((item) => [item.uid, item.depth])).toEqual([[A,0],[B,1],[C,2],[S,3]]);
  });
  it('closing the first group hides every descendant but not the group itself', () => {
    const rows = flatChildren(doc().lines[0]!);
    expect(visibleChildren(rows, new Set([A])).map((r) => r.uid)).toEqual([A]);
    expect(visibleChildren(rows, new Set()).map((r) => r.uid)).toContain(S);
  });
  it('an existing step moves to another group, retaining UID', () => {
    const changed = edit([{ op: 'step.move', uid: S, line: L, group: A }]);
    expect(changed.issues).toEqual([]);
    expect(changed.document.lines[0]!.steps.find((s) => s.uid === S)?.group).toBe(A);
  });
  it('moving a group into its own third-level child is rejected atomically', () => {
    const original = doc();
    const changed = applyEdits(original, [{ op: 'group.move', uid: A, line: L, parent: C }]);
    expect(changed.issues.length).toBeGreaterThan(0);
    expect(original.lines[0]!.groups![0]!.parent).toBeUndefined();
  });
  it('location choices exclude every descendant for a subtree move', () => {
    expect(locationOptions(doc(), L, new Set([A, B, C]))).toEqual([]);
  });
  it('one guided draft can create a child group and its first step atomically', () => {
    const form = toForm(null, null, L);
    form.title = 'New task'; form.newGroupName = 'Fourth'; form.newGroupParent = C;
    const ops = buildStepOperations({ form, initial: toForm(null, null, L), uid: NEXT, doc: doc(), creating: true, originalGroup: '', newLineUid: U('g'), newGroupUid: U('h') });
    expect(ops?.map((op) => op.op)).toEqual(['group.create', 'step.create']);
    const result = edit(ops!);
    expect(result.issues).toEqual([]);
    expect(result.document.lines[0]!.steps.find((s) => s.uid === NEXT)?.group).toBe(U('h'));
  });
  it('switching from guided to advanced cannot legalize invalid unfinished text', () => {
    const form = toForm(null, null, L);
    form.title = 'Valid name'; form.req = { mode: 'text', text: 'CURRENT or ', items: [] };
    const problems = validateStepDraft(form);
    expect(problems).toEqual([expect.objectContaining({ field: 'requires', section: 'connections' })]);
    const state = { busy: false, checking: false, blocking: 0, dirty: true, draftErrors: problems.length, review: false, mode: 'advanced' as const };
    expect(canSaveEditor(state)).toBe(false);
    expect(canSaveEditor({ ...state, mode: 'simple', review: true })).toBe(false);
    expect(form.req.text).toBe('CURRENT or ');

    form.req.text = 'CURRENT';
    const corrected = { ...state, draftErrors: validateStepDraft(form).length };
    expect(canSaveEditor(corrected)).toBe(true);
    expect(canSaveEditor({ ...corrected, mode: 'simple', review: true })).toBe(true);
  });
});
