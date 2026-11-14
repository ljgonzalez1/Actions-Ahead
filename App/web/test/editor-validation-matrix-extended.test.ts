import { describe, expect, it } from 'vitest';
import { PLAN_LIMITS } from '@plan/config';
import type { PlanDocument } from '@plan/core/file';
import { buildStepOperations, patchOf, toFields, toForm, validateStepDraft, type Form } from '../src/views/editor/stepDraft.ts';
import { dateFromDoc } from '../src/views/editor/model.ts';

const LINE = 'a'.repeat(64);
const NEW_LINE = 'b'.repeat(64);
const NEW_STEP = 'c'.repeat(64);
const GROUP = 'd'.repeat(64);
const EXISTING = 'e'.repeat(64);
const doc: PlanDocument = {
  format: 8,
  plan: { uid: 'p'.repeat(64), title: 'QA editor' },
  lines: [{ uid: LINE, id: 'QA', name: 'QA', steps: [{ uid: EXISTING, id: 'KNOWN', title: 'Existing' }] }],
};
const valid = (): Form => ({ ...toForm(null, null, LINE), title: 'A meaningful task' });
const fields = (f: Form): string[] => validateStepDraft(f, 'en-GB').map((p) => p.field);
const item = (step: string) => ({ step, option: '', label: '', strong: false, atLeast: '', paidAtLeast: '' });

describe('Uncommitted editor drafts: invalid values are not silently normalized', () => {
  const cases: Array<[string, (f: Form) => void, string]> = [
    ['title missing', (f) => { f.title = '  '; }, 'title'],
    ['line missing', (f) => { f.line = ''; }, 'line'],
    ['new line without name', (f) => { f.line = 'new'; f.newLineName = '  '; }, 'line'],
    ['cross-line group', (f) => { f.line = 'new'; f.newLineName = 'Other'; f.container = GROUP; }, 'group'],
    ['duplicate dependents', (f) => { f.dependents = ['KNOWN', 'KNOWN']; }, 'dependents'],
    ['note as prerequisite', (f) => { f.type = 'note'; f.dependents = ['KNOWN']; }, 'dependents'],
    ['missing requirement reference', (f) => { f.req = { mode: 'all', items: [item('')], text: '' }; }, 'requires'],
    ['overlong requirement text', (f) => { f.req = { mode: 'text', items: [], text: 'X'.repeat(PLAN_LIMITS.expression + 1) }; }, 'requires'],
    ['unclosed requirement expression', (f) => { f.req = { mode: 'text', items: [], text: 'KNOWN and (' }; }, 'requires'],
    ['decision without options', (f) => { f.type = 'decision'; }, 'options'],
    ['decision with blank option', (f) => { f.type = 'decision'; f.options = [{ uid: '', name: ' ', note: '', expires: dateFromDoc(null), detour: false }]; }, 'options'],
    ['duplicate decision names with case folding', (f) => { f.type = 'decision'; f.options = ['Continue', 'continue'].map((name) => ({ uid: '', name, note: '', expires: dateFromDoc(null), detour: false })); }, 'options'],
    ['date without day', (f) => { f.date = { ...f.date, mode: 'day' }; }, 'date'],
    ['instant without hour', (f) => { f.date = { ...f.date, mode: 'time', day: '2026-11-18', time: '' }; }, 'date'],
    ['relative deadline without step', (f) => { f.deadline = { ...f.deadline, mode: 'relative', amount: '3' }; }, 'deadline'],
    ['negative relative offset', (f) => { f.due = { ...f.due, mode: 'relative', step: 'KNOWN', amount: '-4' }; }, 'due'],
    ['zero relative offset', (f) => { f.due = { ...f.due, mode: 'relative', step: 'KNOWN', amount: '0' }; }, 'due'],
    ['non-numeric relative offset', (f) => { f.due = { ...f.due, mode: 'relative', step: 'KNOWN', amount: 'hello' }; }, 'due'],
    ['empty textual expected date', (f) => { f.expFrom = { ...f.expFrom, mode: 'text', text: '' }; }, 'expected'],
    ['incomplete time range', (f) => { f.dateRange = true; f.date = dateFromDoc('2026-11-11'); }, 'date'],
    ['duration zero', (f) => { f.duration = { ...f.duration, amount: '0' }; }, 'duration'],
    ['duration negative', (f) => { f.duration = { ...f.duration, amount: '-1' }; }, 'duration'],
    ['invalid validity', (f) => { f.validity = { ...f.validity, amount: 'nope' }; }, 'validity'],
    ['raw duration expression too long', (f) => { f.duration = { ...f.duration, raw: true, text: 'X'.repeat(PLAN_LIMITS.expression + 1) }; }, 'duration'],
    ['repeat count below minimum', (f) => { f.repeatOn = true; f.repeatTimes = '1'; }, 'repeat'],
    ['repeat count fractional', (f) => { f.repeatOn = true; f.repeatTimes = '2.5'; }, 'repeat'],
    ['repeat count exceeding limit', (f) => { f.repeatOn = true; f.repeatTimes = String(PLAN_LIMITS.repeatTimes + 1); }, 'repeat'],
    ['required input has no label', (f) => { f.inputOn = true; f.inputLabel = ''; }, 'input'],
    ['URL disallows javascript scheme', (f) => { f.links = [{ text: 'bad', url: 'javascript:alert(1)' }]; }, 'links'],
  ];
  it.each(cases)('%s', (_name, change, field) => {
    const form = valid();
    change(form);
    expect(fields(form)).toContain(field);
    const problem = validateStepDraft(form, 'en-GB').find((p) => p.field === field);
    expect(problem?.section).toBeTruthy();
    expect(problem?.message).not.toMatch(/undefined|NaN/);
  });
  it('valid clean draft has no validation problems', () => expect(validateStepDraft(valid())).toEqual([]));
  it('errors are localized instead of leaking Spanish text into English', () => {
    const f = valid(); f.title = '';
    expect(validateStepDraft(f, 'en-GB')[0]?.message).toContain('Enter a title');
    expect(validateStepDraft(f, 'es-CL')[0]?.message).toContain('Escribe un título');
  });
});

describe('Editor serialization and atomic edit operations', () => {
  it('drops invalid links and empty contacts, preserves valid links', () => {
    const f = valid();
    f.links = [{ text: '', url: 'https://example.org/' }, { text: 'unsafe', url: 'javascript:alert(1)' }, { text: 'Portal', url: 'https://example.com/' }];
    f.contacts = ['', 'Ada', '  '];
    const result = toFields(f);
    expect(result.links).toEqual(['https://example.org/', { text: 'Portal', url: 'https://example.com/' }]);
    expect(result.contacts).toEqual(['Ada']);
  });
  it('retains a decision options only when the step is a decision', () => {
    const f = valid();
    f.options = [{ uid: GROUP, name: 'Approved', note: 'After review', expires: dateFromDoc('2027-01-01'), detour: true }];
    expect(toFields(f).options).toBeUndefined();
    f.type = 'decision';
    expect(toFields(f).options?.[0]).toMatchObject({ uid: GROUP, name: 'Approved', note: 'After review', expires: '2027-01-01', detour: true });
  });
  it('checklist is restricted to supported kinds', () => {
    const f = valid();
    f.type = 'milestone';
    expect(toFields(f).checklist).toBeUndefined();
    f.type = 'decision';
    expect(toFields(f).checklist).toBeUndefined();
  });
  it('retains shared resource and metric selection without adding unrelated metrics', () => {
    const f = valid();
    f.metricKind = 'quota';
    let result = toFields(f);
    expect(result.quota).toEqual(f.quota);
    expect(result.partial).toBeUndefined();
    expect(result.money).toBeUndefined();
    f.metricKind = 'partial';
    result = toFields(f);
    expect(result.partial).toEqual(f.partial);
    expect(result.quota).toBeUndefined();
    f.metricKind = 'money';
    result = toFields(f);
    expect(result.money).toEqual(f.money);
    expect(result.partial).toBeUndefined();
  });
  it('encodes blocking links and exclusive windows without silently losing the dates', () => {
    const f = valid();
    f.blockTargets = ['step:KNOWN', 'line:QA'];
    f.blockWhen = 'window';
    f.blockFrom = dateFromDoc('2027-01-01');
    f.blockUntil = dateFromDoc('2027-01-05');
    f.xorGroup = 'shared-lab';
    f.xorWhen = 'window';
    f.xorFrom = dateFromDoc('2027-01-02');
    f.xorUntil = dateFromDoc('2027-01-06');
    expect(toFields(f).blocks).toMatchObject({ targets: [{ step: 'KNOWN' }, { line: 'QA' }], from: '2027-01-01', until: '2027-01-05' });
    expect(toFields(f).xor).toMatchObject({ group: 'shared-lab', from: '2027-01-02', until: '2027-01-06' });
  });
  it('changing a field to undefined removes it rather than preserving an outdated value', () => {
    const before = { title: 'Task', description: 'old', priority: 'high' } as Parameters<typeof patchOf>[0];
    const after = { title: 'Task', priority: undefined } as Parameters<typeof patchOf>[1];
    expect(patchOf(before, after)).toEqual({ description: null, priority: null });
  });
  it('unchanged fields produce no patch', () => {
    const f = valid();
    expect(patchOf(toFields(f), toFields(structuredClone(f)))).toEqual({});
  });
  it('refuses creating an empty title or an unknown destination line', () => {
    const f = valid();
    const args = { form: f, initial: toForm(null, null, LINE), uid: NEW_STEP, doc, originalGroup: '', creating: true };
    expect(buildStepOperations(args)).not.toBeNull();
    expect(buildStepOperations({ ...args, form: { ...f, title: '' } })).toBeNull();
    expect(buildStepOperations({ ...args, form: { ...f, line: 'new', newLineName: 'New' } })).toBeNull();
    expect(buildStepOperations({ ...args, form: { ...f, newGroupName: 'New group' } })).toBeNull();
  });
  it('creates new line then a step with an atomic destination UID', () => {
    const f = valid(); f.line = 'new'; f.newLineName = 'New tasks';
    const operations = buildStepOperations({ form: f, initial: valid(), uid: NEW_STEP, doc, originalGroup: '', creating: true, newLineUid: NEW_LINE });
    expect(operations?.map((o) => o.op)).toEqual(['line.create', 'step.create']);
    expect(operations?.[1]).toMatchObject({ op: 'step.create', uid: NEW_STEP, line: NEW_LINE });
  });
  it('does not produce a patch for an unchanged step', () => {
    const f = valid();
    const operations = buildStepOperations({ form: f, initial: structuredClone(f), uid: EXISTING, doc, originalGroup: '', creating: false });
    expect(operations).toBeNull();
  });
});
