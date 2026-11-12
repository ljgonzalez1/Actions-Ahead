/** Direct native tests of the *actual typed draft module* without installed frontend packages.
 * TypeScript is transpiled in memory; only unavailable UI packages are replaced by pure modules.
 * The core edit operations and their mutations are real, not mocked. */
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { applyEdits, suggestLineKey, suggestStepKey } from '../shared/core/src/edit/ops.ts';
import * as config from '../shared/config/src/index.ts';
import { deriveUid } from '../shared/core/src/uid.ts';
import { all, any, atom, formatReq, parseReqString } from '../shared/core/src/expr/req.ts';
import * as checklist from '../web/src/views/editor/checklistModel.ts';
import * as sanitize from '../web/src/lib/sanitize.ts';

// Node 26 removed the built-in transform mode; use the project's TypeScript compiler.
const src = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const compile = (source) => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true } }).outputText;
const synthetic = (name, exports) => new vm.SyntheticModule(Object.keys(exports), function () {
  for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
}, { identifier: name });
const core = synthetic('core', { deriveUid, all, any, atom, formatReq, parseReqString });
const ops = synthetic('ops', { suggestLineKey, suggestStepKey });
const configuration = synthetic('config', config);
const list = synthetic('checklist', checklist);
const san = synthetic('sanitize', sanitize);
const model = new vm.SourceTextModule(compile(src('../web/src/views/editor/model.ts')), { identifier: 'editor/model.ts' });
const draft = new vm.SourceTextModule(compile(src('../web/src/views/editor/stepDraft.ts')), { identifier: 'editor/stepDraft.ts' });
const modules = { '@plan/core': core, '@plan/config': configuration, '@plan/core/edit': ops,
  './model.ts': model, './checklistModel.ts': list, '../../lib/sanitize.ts': san };
await draft.link(async (name) => {
  const linked = modules[name];
  assert.ok(linked, `Missing module in native harness: ${name}`);
  return linked;
});
await draft.evaluate();
const { toForm, toFields, patchOf, validateStepDraft, buildStepOperations } = draft.namespace;
const uid = (x) => x.repeat(64);
const LINE = uid('a'), EXISTING = uid('b'), CREATED = uid('c'), NEWLINE = uid('d'), NEWGROUP = uid('e'), GROUP = uid('f');
const seed = () => ({ plan: { uid: uid('p'), title: 'Editor tests' }, lines: [
  { uid: LINE, id: 'ED', name: 'Example', groups: [{ uid: GROUP, name: 'Existing group' }], steps: [{ uid: EXISTING, id: 'EXISTING', title: 'Existing' }] },
], tabs: [], timeline: [], format: 8 });
const operations = (form, overrides = {}) => buildStepOperations({ form, initial: toForm(null, null, LINE), uid: CREATED, doc: seed(),
  originalGroup: '', creating: true, newLineUid: NEWLINE, newGroupUid: NEWGROUP, ...overrides });

test('one typed draft retains all complex schema fields', () => {
  const f = toForm(null, null, LINE);
  Object.assign(f, { title: 'Book', type: 'decision', selection: 'multiple',
    options: [{ uid: NEWGROUP, name: 'Yes', note: 'Notes', expires: { mode: 'day', day: '2026-11-20' }, detour: false }],
    blockedOn: true, blockedReason: 'Manual gate', repeatOn: true, repeatTimes: '3',
    req: { mode: 'all', items: [{ step: 'EXISTING', option: '', label: '', strong: false, atLeast: '', paidAtLeast: '' }], text: '' },
    date: { mode: 'day', day: '2026-11-19' }, money: { fund: 'fund_1', currency: 'CLP', required: '1000' }, metricKind: 'money' });
  const out = toFields(f);
  assert.equal(out.title, 'Book'); assert.equal(out.type, 'decision'); assert.equal(out.selection, 'multiple');
  assert.equal(out.options[0].uid, NEWGROUP); assert.equal(out.options[0].expires, '2026-11-20');
  assert.equal(out.repeat.times, 3); assert.equal(out.blocked, 'Manual gate'); assert.equal(out.date, '2026-11-19');
  assert.equal(out.money.required, '1000'); assert.ok(String(out.requires).includes('EXISTING'));
});
test('creation uses a single step.create command preserving explicit date, dependency and group', () => {
  const f = toForm(null, null, LINE); Object.assign(f, { title: 'New step', container: GROUP,
    date: { mode: 'day', day: '2026-11-17' }, req: { mode: 'text', text: 'EXISTING', items: [] } });
  assert.deepEqual(validateStepDraft(f), []);
  const ops = operations(f);
  assert.equal(ops.length, 1); assert.equal(ops[0].op, 'step.create');
  assert.equal(ops[0].step.group, GROUP); assert.equal(ops[0].step.date, '2026-11-17');
  const result = applyEdits(seed(), ops);
  assert.deepEqual(result.issues, []); assert.equal(result.document.lines[0].steps.length, 2);
});
test('new line + nested group + goal are atomic and UID stable', () => {
  const f = toForm(null, null, 'new'); Object.assign(f, { title: 'Goal', newLineName: 'New line', newGroupName: 'Subgoal', makeGoal: true });
  assert.deepEqual(validateStepDraft(f), []);
  const ops = operations(f);
  assert.deepEqual(ops.map((op) => op.op), ['line.create', 'group.create', 'step.create', 'line.update']);
  assert.equal(ops[1].uid, NEWGROUP); assert.equal(ops[2].step.group, NEWGROUP);
  const result = applyEdits(seed(), ops);
  assert.deepEqual(result.issues, []); const line = result.document.lines.find((x) => x.uid === NEWLINE);
  assert.equal(line.groups[0].uid, NEWGROUP); assert.equal(line.goal, line.steps[0].id);
});
test('creating child group inside another and placing an existing step preserves UID', () => {
  const initial = toForm(seed().lines[0].steps[0], null, LINE);
  const form = { ...initial, newGroupName: 'Child', newGroupParent: GROUP };
  const ops = operations(form, { initial, creating: false, uid: EXISTING });
  assert.deepEqual(ops.map((op) => op.op), ['group.create', 'step.move']);
  const result = applyEdits(seed(), ops);
  assert.deepEqual(result.issues, []);
  assert.equal(result.document.lines[0].steps[0].uid, EXISTING);
  assert.equal(result.document.lines[0].steps[0].group, NEWGROUP);
  assert.equal(result.document.lines[0].groups[1].parent, GROUP);
});
test('no-op editing creates no command; changed fields produce one patch', () => {
  const initial = toForm(seed().lines[0].steps[0], null, LINE);
  assert.equal(operations(initial, { initial, uid: EXISTING, creating: false }), null);
  const next = { ...initial, title: 'Changed', label: 'Label' };
  const ops = operations(next, { initial, uid: EXISTING, creating: false });
  assert.equal(ops.length, 1); assert.equal(ops[0].op, 'step.update');
  assert.equal(ops[0].set.title, 'Changed'); assert.equal(ops[0].set.label, 'Label');
  assert.equal(patchOf(toFields(initial), toFields(next)).title, 'Changed');
});
test('invalid incomplete title and dates block both modes before normalization', () => {
  const f = toForm(null, null, LINE);
  f.date = { mode: 'relative', step: '', amount: '4', sign: '+', field: '', unit: 'd' };
  const errs = validateStepDraft(f);
  assert.ok(errs.some((x) => x.field === 'title' && x.section === 'basics'));
  assert.ok(errs.some((x) => x.field === 'date' && x.section === 'dates'));
});
test('decision option validation rejects blank and duplicate options', () => {
  const f = toForm(null, null, LINE);
  f.title = 'Decision'; f.type = 'decision';
  assert.ok(validateStepDraft(f).some((p) => p.field === 'options'));
  f.options = [{ uid: CREATED, name: 'YES' }, { uid: NEWGROUP, name: 'yes' }, { uid: GROUP, name: '' }];
  assert.ok(validateStepDraft(f).filter((p) => p.field === 'options').length >= 2);
});
test('advanced requirement input preserves draft while switching modes', () => {
  const f = toForm(null, null, LINE); f.title = 'Complex';
  f.req = { mode: 'all', items: [{ step: 'EXISTING', option: '', label: '', strong: false, atLeast: '', paidAtLeast: '' }], text: '' };
  f.req = { ...f.req, mode: 'text', text: 'EXISTING or OTHER' };
  assert.deepEqual(validateStepDraft(f), []);
  assert.equal(toFields(f).requires, 'EXISTING or OTHER');
  assert.equal(f.req.items[0].step, 'EXISTING');
});
test('group creation cannot target an unrelated new line or a missing line', () => {
  const f = toForm(null, null, 'new'); f.title = 'Step'; f.newLineName = 'Line'; f.container = GROUP;
  assert.ok(validateStepDraft(f).some((p) => p.field === 'group'));
  assert.equal(operations(f), null);
});
test('moving an existing goal to a different line clears its old goal before assigning the new one', () => {
  const initial = toForm(seed().lines[0].steps[0], null, LINE);
  initial.makeGoal = true;
  const form = { ...initial, line: NEWLINE };
  const d = seed();d.lines[0].goal = 'EXISTING'; d.lines.push({ uid: NEWLINE, id: 'NE', name: 'Destination', steps: [] });
  const ops = operations(form, { initial, uid: EXISTING, creating: false, doc: d, wasGoal: true });
  assert.deepEqual(ops.map((x) => x.op), ['step.move', 'line.update', 'line.update']);
  const moved = applyEdits(d, ops);
  assert.deepEqual(moved.issues, []);
  assert.equal(moved.document.lines[0].goal, undefined);
  assert.equal(moved.document.lines[1].goal, 'EXISTING');
});
test('new task adds itself as a prerequisite of an existing dependent without discarding previous requirements', () => {
  const source = seed();
  source.lines[0].steps.push({ uid: uid('g'), id: 'SECOND', title: 'Second', requires: 'EXISTING' });
  const form = toForm(null, null, LINE);
  form.title = 'New dependency'; form.dependents = ['SECOND'];
  const ops = operations(form, { doc: source });
  assert.deepEqual(ops.map((x) => x.op), ['step.create', 'step.update']);
  const edited = applyEdits(source, ops);
  assert.deepEqual(edited.issues, []);
  assert.deepEqual(edited.document.lines[0].steps.find((step) => step.id === 'SECOND').requires, ['EXISTING', ops[0].step.id]);
});
test('dependent task creation rejects missing references instead of silently discarding them', () => {
  const f = toForm(null, null, LINE);
  f.title = 'With missing target'; f.dependents = ['MISSING'];
  assert.equal(operations(f), null);
});
test('notes cannot become dependencies and duplicate dependents fail local validation', () => {
  const f = toForm(null, null, LINE);
  f.title = 'Note'; f.type = 'note'; f.dependents = ['EXISTING', 'EXISTING'];
  const errs = validateStepDraft(f);
  assert.ok(errs.some((problem) => problem.field === 'dependents'));
  assert.ok(errs.some((problem) => problem.message.includes('nota')));
});
test('unfinished requirements, relative offsets and durations stay visible and fail validation', () => {
  const f = toForm(null, null, LINE); f.title = 'Validation';
  f.req = { mode: 'all', text: '', items: [{ step: '', option: '', label: '', strong: false, atLeast: '', paidAtLeast: '' }] };
  f.duration = { raw: false, amount: '-5', unit: 'd', text: '' };
  f.date = { mode: 'relative', step: 'EXISTING', amount: '-3', sign: '+', field: '', unit: 'd', text: '' };
  const errors = validateStepDraft(f);
  assert.ok(errors.some((e) => e.field === 'requires' && e.section === 'connections'));
  assert.ok(errors.some((e) => e.field === 'duration' && e.section === 'dates'));
  assert.ok(errors.some((e) => e.field === 'date' && e.section === 'dates'));
  assert.equal(f.req.items[0].step, ''); assert.equal(f.duration.amount, '-5');
});

test('raw requirements must be complete before the editor can save them', () => {
  const form = toForm(null, null, LINE);
  form.title = 'Requirements';
  for (const text of ['EXISTING or ', 'EXISTING and', 'EXISTING=', '(EXISTING or OTHER']) {
    form.req = { mode: 'text', text, items: [] };
    assert.deepEqual(validateStepDraft(form).map(({ field, section }) => [field, section]), [['requires', 'connections']], text);
    assert.equal(form.req.text, text);
  }
  for (const text of ['EXISTING or OTHER=«Yes or no»', 'none', '']) {
    form.req.text = text;
    assert.deepEqual(validateStepDraft(form), [], text);
  }
});
