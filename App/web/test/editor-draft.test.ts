import { applyEdits } from '@plan/core/edit';
import type { PlanDocument } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { canSaveEditor, nextEditorPosition, previousEditorPosition } from '../src/views/editor/editorFlow.ts';
import { dateFromDoc } from '../src/views/editor/model.ts';
import { buildStepOperations, toFields, toForm, validateStepDraft } from '../src/views/editor/stepDraft.ts';

const LINE = 'a'.repeat(64);
const STEP = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const GROUP = 'd'.repeat(64);
const NEW = 'e'.repeat(64);
const NESTED = 'f'.repeat(64);
const plan = (): PlanDocument => ({ format: 8, plan: { uid: 'p'.repeat(64), title: 'Editor contracts' }, lines: [
  { uid: LINE, id: 'WORK', name: 'Work', groups: [{ uid: GROUP, name: 'Existing' }], steps: [
    { uid: STEP, id: 'READY', title: 'Ready' },
    { uid: OTHER, id: 'FOLLOWUP', title: 'Follow-up', requires: 'READY' },
  ] },
] });

const create = (form: ReturnType<typeof toForm>, doc = plan()) => buildStepOperations({
  form, initial: toForm(null, null, LINE), uid: NEW, doc,
  creating: true, originalGroup: '', newLineUid: NESTED, newGroupUid: NESTED,
});

describe('AP2_EDITOR_BASE: a single canonical typed draft', () => {
  it('keeps untouched fields while changing display mode (including invalid in-progress input)', () => {
    const draft = toForm(null, null, LINE);
    draft.title = 'A';
    draft.req = { mode: 'text', text: 'READY or ', items: [] };
    draft.newGroupName = 'Child';
    const before = structuredClone(draft);
    const stages = [{ id: 'basics', errors: 0 }, { id: 'connections', errors: 0 }];
    const next = nextEditorPosition(stages, { tab: 'basics', review: false }, false);
    expect(next.tab).toBe('connections');
    expect(previousEditorPosition(stages, next).tab).toBe('basics');
    expect(draft).toEqual(before);
  });

  it('cannot save an unreviewed guided draft, but can save a valid advanced draft', () => {
    const state = { busy: false, checking: false, blocking: 0, draftErrors: 0, dirty: true, mode: 'simple' as const, review: false };
    expect(canSaveEditor(state)).toBe(false);
    expect(canSaveEditor({ ...state, review: true })).toBe(true);
    expect(canSaveEditor({ ...state, mode: 'advanced' })).toBe(true);
    expect(canSaveEditor({ ...state, draftErrors: 1, mode: 'advanced' })).toBe(false);
  });

  it('retains all decision and recurrence fields in the shared serializer', () => {
    const draft = toForm(null, null, LINE);
    draft.title = 'Decision'; draft.type = 'decision'; draft.selection = 'multiple';
    draft.options = [{ uid: NESTED, name: 'Continue', note: 'Why', detour: false, expires: dateFromDoc('2026-11-27') }];
    draft.repeatOn = true; draft.repeatTimes = '3';
    const fields = toFields(draft);
    expect(fields.type).toBe('decision'); expect(fields.options?.[0]).toMatchObject({ uid: NESTED, name: 'Continue' });
    expect(fields.repeat).toMatchObject({ times: 3 });
  });

  it('requires names for decisions before reaching review', () => {
    const draft = toForm(null, null, LINE);
    draft.title = 'Decision'; draft.type = 'decision';
    expect(validateStepDraft(draft).some((p) => p.field === 'options' && p.section === 'options')).toBe(true);
  });

  it('creates a nested container and step in one validated batch', () => {
    const draft = toForm(null, null, LINE);
    draft.title = 'Nested'; draft.newGroupName = 'Nested group'; draft.newGroupParent = GROUP;
    const ops = create(draft)!;
    expect(ops.map((op) => op.op)).toEqual(['group.create', 'step.create']);
    const result = applyEdits(plan(), ops);
    expect(result.issues).toEqual([]);
    const step = result.document.lines[0]!.steps.find((item) => item.uid === NEW)!;
    expect(step.group).toBe(NESTED);
    expect(result.document.lines[0]!.groups?.find((group) => group.uid === NESTED)?.parent).toBe(GROUP);
  });

  it('keeps preexisting requirements when adding a new dependent edge', () => {
    const draft = toForm(null, null, LINE);
    draft.title = 'New'; draft.dependents = ['FOLLOWUP'];
    const ops = create(draft)!;
    const result = applyEdits(plan(), ops);
    expect(result.issues).toEqual([]);
    expect(result.document.lines[0]!.steps.find((item) => item.uid === OTHER)?.requires).toEqual(['READY', 'NEW']);
  });
});
