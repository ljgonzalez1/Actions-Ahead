/** Native editor contract tests: no registry, Docker or Vitest required. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { canSaveEditor, nextEditorPosition, previousEditorPosition } from '../web/src/views/editor/editorFlow.ts';
const stages = [{ id: 'basics', errors: 0 }, { id: 'connections', errors: 0 }, { id: 'dates', errors: 0 }];

test('guided flow moves in order and reaches a review after the final stage', () => {
  let p = { tab: 'basics', review: false };
  for (const name of ['connections', 'dates']) { p = nextEditorPosition(stages, p, false); assert.equal(p.tab, name); assert.equal(p.review, false); }
  p = nextEditorPosition(stages, p, false); assert.deepEqual(p, { tab: 'dates', review: true });
  assert.deepEqual(previousEditorPosition(stages, p), { tab: 'dates', review: false });
});
test('validation on a stage blocks forward navigation without changing draft state', () => {
  const bad = [{ id: 'basics', errors: 1 }, stages[1]];
  const p = { tab: 'basics', review: false };
  assert.deepEqual(nextEditorPosition(bad, p, false), p);
  assert.deepEqual(nextEditorPosition(stages, p, true), p);
});
test('back works and does not underflow', () => {
  assert.deepEqual(previousEditorPosition(stages, { tab: 'basics', review: false }), { tab: 'basics', review: false });
  assert.equal(previousEditorPosition(stages, { tab: 'dates', review: false }).tab, 'connections');
});
test('simple mode cannot save until review, advanced can save from any tab', () => {
  const args = { busy: false, checking: false, blocking: 0, draftErrors: 0, dirty: true, mode: 'simple', review: false };
  assert.equal(canSaveEditor(args), false);
  assert.equal(canSaveEditor({ ...args, review: true }), true);
  assert.equal(canSaveEditor({ ...args, mode: 'advanced' }), true);
});
test('errors, unfinished fields and pending checks block both modes', () => {
  const args = { busy: false, checking: false, blocking: 0, draftErrors: 0, dirty: true, mode: 'advanced', review: false };
  for (const patch of [{ busy: true }, { checking: true }, { blocking: 1 }, { draftErrors: 2 }, { dirty: false }])
    assert.equal(canSaveEditor({ ...args, ...patch }), false);
});
test('invalid stage or review state cannot skip ahead', () => {
  const p = { tab: 'missing', review: false };
  assert.deepEqual(nextEditorPosition(stages, p, false), p);
  assert.deepEqual(nextEditorPosition(stages, { tab: 'dates', review: true }, false), { tab: 'dates', review: true });
});
