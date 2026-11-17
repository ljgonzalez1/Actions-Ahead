import { evaluatePlan, type CompiledPlan, type NodeRecord, type StateMap } from '@plan/core';
import { planEdit } from '@plan/core/edit';
import { loadPlanText, type PlanDocument } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { buildDraftCommand, canPlaceGroup, createDraft, draftFromStep, readEditorMode, suggestGroupKey, updateDraft, validateDraft, type DraftContext, type NodeDraft } from '../src/views/editor/draft/draft.ts';
import { listSections, orderFields, placeOfFirstError, startSession, switchMode, visibleProblems, goToStage, type EditorSession } from '../src/views/editor/draft/session.ts';
import { EMPTY_DATE } from '../src/views/editor/model.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_EDITOR_BASE, REQ_EDITOR_SIMPLE, REQ_EDITOR_ADVANCED, REQ_EDITOR_TUNING, REQ_EDITOR_QA,
 * REQ_SUBGOAL_EDITOR, REQ_PRIORITY_EDIT, REQ_BLOCKING_UI (editor part): one typed draft and one
 * command for both modes; the parity matrix applies the same answers in the order of each mode
 * (guided stages with going back, direct sections, a mode change halfway) and compares the command,
 * its validation and the plan check.
 */

const NOW = new Date(2026, 10, 10, 12, 0);

const YAML = `format: ${FORMAT_VERSION}
plan:
  title: Moving
  start: "2026-11-01"
groups:
  - { id: PAPERS, name: Papers }
  - { id: BANK, name: Bank, parent: PAPERS }
lines:
  - id: MUD
    name: Moving
    priority: high
    steps:
      - { id: BOXES, title: Buy boxes }
      - { id: TRUCK, title: Book the truck, date: "2026-11-20", group: BANK }
      - { id: PAPERWORK, title: Sign the contract, priority: low }
      - { id: DEC, type: decision, title: What do we take?, selection: multiple, options: [Books, Plants, Bicycle] }
  - id: HOUSE
    name: New house
    steps:
      - { id: PAINT, title: Paint, requires: BOXES }
`;

function load(): { plan: CompiledPlan; doc: PlanDocument } {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.plan || !r.document) throw new Error(r.issues.map((i) => i.code).join(', '));
  return { plan: r.plan, doc: r.document };
}
const { plan, doc } = load();
const ctx: DraftContext = { plan, doc, ev: evaluatePlan(plan, {}, NOW) };
const lane = (key: string): string => plan.lanes.find((l) => l.id === key)?.uid ?? '';
const groupUid = (key: string): string => doc.groups?.find((g) => g.id === key)?.uid ?? '';
const stepUid = (key: string): string => plan.nodes[key]?.uid ?? '';
const rec = (p: Partial<NodeRecord> = {}): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...p });

describe('REQ_EDITOR_TUNING · the mode preference', () => {
  it('simple by default; only «advanced» selects the advanced mode', () => {
    expect(readEditorMode(null)).toBe('simple');
    expect(readEditorMode(undefined)).toBe('simple');
    expect(readEditorMode('simple')).toBe('simple');
    expect(readEditorMode('advanced')).toBe('advanced');
    expect(readEditorMode('weird')).toBe('simple');
  });
});

describe('a new draft', () => {
  it('starts empty, inheriting the priority, with the line asked when there are several', () => {
    const d = createDraft(ctx);
    expect(d.kind).toBe('create');
    expect(d.priority).toBe('inherit');
    expect(d.line).toBe('');
    expect(d.uid).toMatch(/^[A-Za-z0-9]{64}$/);
    expect(createDraft(ctx, { line: lane('HOUSE') }).line).toBe(lane('HOUSE'));
    // An unknown line is not taken
    expect(createDraft(ctx, { line: 'x'.repeat(64) }).line).toBe('');
  });

  it('a calendar seed: all-day, a slot, a range across midnight', () => {
    expect(createDraft(ctx, { date: '2026-12-03', allDay: true, time: '10:00' }).date).toMatchObject({ mode: 'day', day: '2026-12-03' });
    expect(createDraft(ctx, { date: '2026-12-03', time: '17:30' }).date).toMatchObject({ mode: 'time', day: '2026-12-03', time: '17:30' });
    const night = createDraft(ctx, { date: '2026-12-31', time: '23:00', endDate: '2027-01-01', endTime: '01:00' });
    expect(night.dateRange).toBe(true);
    expect(night.date).toMatchObject({ day: '2026-12-31', time: '23:00' });
    expect(night.dateTo).toMatchObject({ day: '2027-01-01', time: '01:00' });
  });
});

describe('the command of a new step', () => {
  it('step.create with a suggested key, dependents and the goal of its line, in one batch', () => {
    let d = createDraft(ctx, { line: lane('MUD') });
    d = updateDraft(d, { title: 'Pack the kitchen', dependents: ['PAINT'], goal: true });
    const c = buildDraftCommand(d, null, ctx);
    expect(c?.key).toBe('PACK_THE_KITCHEN');
    expect(c?.ops.map((o) => o.op)).toEqual(['step.create', 'step.update', 'line.update']);
    expect(c?.ops[1]).toEqual({ op: 'step.update', uid: stepUid('PAINT'), set: { requires: ['BOXES', 'PACK_THE_KITCHEN'] } });
    expect(planEdit(doc, c?.ops ?? [], { now: NOW }).ok).toBe(true);
  });

  it('nothing to send without a title or a line', () => {
    expect(buildDraftCommand(createDraft(ctx, { line: lane('MUD') }), null, ctx)).toBeNull();
    expect(buildDraftCommand(updateDraft(createDraft(ctx), { title: 'X' }), null, ctx)).toBeNull();
  });

  it('REQ_SUBGOAL_EDITOR: a new box inside another one, and the step inside it', () => {
    const d = updateDraft(createDraft(ctx, { line: lane('MUD') }), { title: 'Ask for the bank statement', newGroup: { on: true, name: 'Current account', parent: groupUid('BANK'), uid: 'g'.repeat(64) } });
    const c = buildDraftCommand(d, null, ctx);
    expect(c?.ops[0]).toEqual({ op: 'group.create', uid: 'g'.repeat(64), group: { id: 'CURRENT_ACCOUNT', name: 'Current account', parent: 'BANK' } });
    expect(c?.ops[1]).toMatchObject({ op: 'step.create', step: { group: 'CURRENT_ACCOUNT' } });
    const r = planEdit(doc, c?.ops ?? [], { now: NOW });
    expect(r.ok).toBe(true);
    expect(r.load?.plan?.nodes[c?.key ?? '']?.group).toBe('CURRENT_ACCOUNT');
  });

  it('box keys never collide', () => {
    expect(suggestGroupKey(doc, 'Papers')).toBe('PAPERS_2');
    expect(suggestGroupKey(doc, '2026')).toMatch(/^[A-Z]/);
  });
});

describe('editing a step', () => {
  it('an unchanged draft sends nothing; only what changed is sent', () => {
    const base = draftFromStep(ctx, stepUid('TRUCK'));
    expect(base).not.toBeNull();
    if (!base) return;
    expect(buildDraftCommand(base, base, ctx)).toBeNull();
    const c = buildDraftCommand(updateDraft(base, { title: 'Book the big truck' }), base, ctx);
    expect(c?.ops).toEqual([{ op: 'step.update', uid: stepUid('TRUCK'), set: { title: 'Book the big truck' } }]);
  });

  it('REQ_PRIORITY_EDIT: own priority, and back to the line’s (null removes it)', () => {
    const base = draftFromStep(ctx, stepUid('PAPERWORK'));
    if (!base) throw new Error('missing');
    expect(base.priority).toBe('low');
    expect(buildDraftCommand(updateDraft(base, { priority: 'inherit' }), base, ctx)?.ops).toEqual([{ op: 'step.update', uid: stepUid('PAPERWORK'), set: { priority: null } }]);
    const own = buildDraftCommand(updateDraft(base, { priority: 'very_high' }), base, ctx);
    expect(own?.ops[0]).toMatchObject({ set: { priority: 'very_high' } });
    // Restoring inheritance makes the step follow its line again
    const r = planEdit(doc, buildDraftCommand(updateDraft(base, { priority: 'inherit' }), base, ctx)?.ops ?? [], { now: NOW });
    expect(r.load?.plan?.nodes['PAPERWORK']?.priority ?? null).toBeNull();
  });

  it('the box is chosen by uid and written as its key; moving it out removes the field', () => {
    const base = draftFromStep(ctx, stepUid('TRUCK'));
    if (!base) throw new Error('missing');
    expect(base.group).toBe(groupUid('BANK'));
    expect(buildDraftCommand(updateDraft(base, { group: groupUid('PAPERS') }), base, ctx)?.ops[0]).toMatchObject({ set: { group: 'PAPERS' } });
    expect(buildDraftCommand(updateDraft(base, { group: '' }), base, ctx)?.ops[0]).toMatchObject({ set: { group: null } });
  });

  it('REQ_BLOCKING_UI: blocking targets chosen by uid are written as keys; an XOR key', () => {
    const base = draftFromStep(ctx, stepUid('BOXES'));
    if (!base) throw new Error('missing');
    const d = updateDraft(base, { blocks: { on: true, targets: [lane('HOUSE'), stepUid('PAPERWORK')], reason: 'Move in progress', when: 'doing' }, exclusive: 'truck' });
    const c = buildDraftCommand(d, base, ctx);
    expect(c?.ops[0]).toMatchObject({ set: { blocks: { targets: ['HOUSE', 'PAPERWORK'], reason: 'Move in progress', when: 'doing' }, exclusive: 'TRUCK' } });
    expect(planEdit(doc, c?.ops ?? [], { now: NOW }).ok).toBe(true);
    // Read back: the same uids
    const back = draftFromStep({ ...ctx, doc: planEdit(doc, c?.ops ?? [], { now: NOW }).edit.document }, stepUid('BOXES'));
    expect(back?.blocks.targets).toEqual([lane('HOUSE'), stepUid('PAPERWORK')]);
    // Removing the rule
    expect(buildDraftCommand(updateDraft(d, { blocks: { ...d.blocks, on: false }, exclusive: '' }), d, ctx)?.ops[0]).toMatchObject({ set: { blocks: null, exclusive: null } });
  });

  it('money is written exactly in the currency’s minor unit', () => {
    const base = draftFromStep(ctx, stepUid('BOXES'));
    if (!base) throw new Error('missing');
    const c = buildDraftCommand(updateDraft(base, { money: { on: true, currency: 'clp', amount: '150 000', mode: 'payment' } }), base, ctx);
    expect(c?.ops[0]).toMatchObject({ set: { money: { currency: 'CLP', amount: '150000', mode: 'payment' } } });
    const usd = buildDraftCommand(updateDraft(base, { money: { on: true, currency: 'USD', amount: '1200.5', mode: 'funds' } }), base, ctx);
    expect(usd?.ops[0]).toMatchObject({ set: { money: { currency: 'USD', amount: '1200.50', mode: 'funds' } } });
  });

  it('values hidden by the type stay in the draft and are not sent', () => {
    const base = draftFromStep(ctx, stepUid('DEC'));
    if (!base) throw new Error('missing');
    const asTask = updateDraft(base, { type: 'task' });
    expect(asTask.options.map((o) => o.name)).toEqual(['Books', 'Plants', 'Bicycle']);
    expect(buildDraftCommand(asTask, base, ctx)?.ops[0]).toMatchObject({ set: { type: 'task', options: null, selection: null } });
    // Back to a decision: everything is as it was (nothing to send)
    expect(buildDraftCommand(updateDraft(asTask, { type: 'decision' }), base, ctx)).toBeNull();
  });
});

describe('REQ_DECISION_ROUTES_UI · reducing the cardinality in the editor', () => {
  const state: StateMap = { DEC: rec({ chosen: ['Books', 'Plants'] }) };
  const withState: DraftContext = { ...ctx, ev: evaluatePlan(plan, state, NOW) };

  it('multiple → single with two routes chosen needs the route that stays', () => {
    const base = draftFromStep(withState, stepUid('DEC'));
    if (!base) throw new Error('missing');
    const single = updateDraft(base, { selection: 'single' });
    expect(validateDraft(single, withState).map((p) => p.code)).toContain('route-to-keep');
    const kept = updateDraft(single, { keepRoute: 'Plants' });
    expect(validateDraft(kept, withState).map((p) => p.code)).not.toContain('route-to-keep');
    const c = buildDraftCommand(kept, base, withState);
    expect(c?.intents).toEqual([{ type: 'choose-many', nodeId: 'DEC', options: ['Plants'], close: false }]);
    expect(c?.ops).toEqual([{ op: 'step.update', uid: stepUid('DEC'), set: { selection: null } }]);
  });

  it('cancelling the change (back to multiple) asks nothing and sends nothing', () => {
    const base = draftFromStep(withState, stepUid('DEC'));
    if (!base) throw new Error('missing');
    const back = updateDraft(updateDraft(base, { selection: 'single' }), { selection: 'multiple' });
    expect(validateDraft(back, withState)).toEqual([]);
    expect(buildDraftCommand(back, base, withState)).toBeNull();
  });
});

describe('the draft’s own checks', () => {
  const blank = () => createDraft(ctx, { line: lane('MUD') });
  const codes = (d: NodeDraft) => validateDraft(d, ctx).map((p) => p.code);

  it('title and line', () => {
    expect(codes(createDraft(ctx))).toEqual(['title-missing', 'line-missing']);
    expect(codes(updateDraft(blank(), { title: 'X' }))).toEqual([]);
  });

  it('a decision without options, and an option typed but not added', () => {
    const d = updateDraft(blank(), { title: 'X', type: 'decision', pending: { option: 'Yes', tag: '' } });
    expect(codes(d)).toEqual(['options-missing', 'option-pending']);
  });

  it('money: currency, decimals of the currency, zero', () => {
    const money = (currency: string, amount: string) => codes(updateDraft(blank(), { title: 'X', money: { on: true, currency, amount, mode: 'payment' } }));
    expect(money('XX', '10')).toEqual(['money-currency']);
    expect(money('CLP', '10.5')).toEqual(['money-amount']);
    expect(money('CLP', '0')).toEqual(['money-amount']);
    expect(money('CLP', 'abc')).toEqual(['money-amount']);
    expect(money('USD', '10.50')).toEqual([]);
  });

  it('quantity: a unit and an amount above zero', () => {
    const qty = (unit: string, required: string) => codes(updateDraft(blank(), { title: 'X', quantity: { on: true, unit, required } }));
    expect(qty('', '5')).toEqual(['quantity-unit']);
    expect(qty('km', '0')).toEqual(['quantity-amount']);
    expect(qty('km', '-1')).toEqual(['quantity-amount']);
    expect(qty('km', '2,5')).toEqual([]);
  });

  it('blocking rules: targets, never itself; an XOR key', () => {
    const d = updateDraft(blank(), { title: 'X' });
    expect(codes(updateDraft(d, { blocks: { on: true, targets: [], reason: '', when: '' } }))).toEqual(['blocks-targets']);
    expect(codes(updateDraft(d, { blocks: { on: true, targets: [d.uid], reason: '', when: '' } }))).toEqual(['blocks-self']);
    expect(codes(updateDraft(d, { exclusive: '1 room' }))).toEqual(['exclusive-key']);
    expect(codes(updateDraft(d, { exclusive: 'room' }))).toEqual([]);
  });

  it('a step that is both a requirement and a dependent', () => {
    const d = updateDraft(blank(), { title: 'X', req: { mode: 'all', items: [{ step: 'BOXES', option: '', label: '', strong: false }], text: '' }, dependents: ['BOXES'] });
    expect(codes(d)).toEqual(['dependent-also-required']);
  });

  it('REQ_SUBGOAL_EDITOR: a box never goes into itself or one of its descendants', () => {
    expect(canPlaceGroup(ctx, groupUid('PAPERS'), groupUid('BANK'))).toBe(false);
    expect(canPlaceGroup(ctx, groupUid('PAPERS'), groupUid('PAPERS'))).toBe(false);
    expect(canPlaceGroup(ctx, groupUid('BANK'), '')).toBe(true);
    expect(canPlaceGroup(ctx, 'z'.repeat(64), '')).toBe(false);
  });
});

/* ───────────── The parity matrix (REQ_EDITOR_QA) ───────────── */

type Answers = Array<Partial<NodeDraft>>;

/** The guided mode: one stage after the other, going back to change an earlier answer */
function simpleFlow(start: NodeDraft, answers: Answers): { draft: NodeDraft; session: EditorSession } {
  let d = start;
  let s = startSession('simple', d);
  const stages = ['type', 'location', 'properties', 'requirements'] as const;
  answers.forEach((a, i) => {
    s = goToStage(s, stages[i % stages.length] ?? 'type');
    d = updateDraft(d, a);
  });
  // Back to the first stage, then the review
  s = goToStage(goToStage(s, 'type'), 'review');
  return { draft: d, session: s };
}

/** The direct mode: the same answers in the order of its sections (the last first) */
function advancedFlow(start: NodeDraft, answers: Answers): NodeDraft {
  return [...answers].reverse().reduce<NodeDraft>((d, a) => updateDraft(d, a), start);
}

/** Half the answers in one mode, then the mode changes and the rest are given in the other */
function switchedFlow(start: NodeDraft, answers: Answers): { draft: NodeDraft; session: EditorSession } {
  let d = start;
  let s = startSession('simple', d);
  const half = Math.ceil(answers.length / 2);
  for (const a of answers.slice(0, half)) d = updateDraft(d, a);
  s = switchMode(goToStage(s, 'properties'), 'advanced', d);
  for (const a of answers.slice(half)) d = updateDraft(d, a);
  s = switchMode(s, 'simple', d);
  return { draft: d, session: s };
}

const relDate = { ...EMPTY_DATE, mode: 'relative' as const, step: 'PAPERWORK', field: 'done', sign: '+' as const, amount: '3', unit: 'bd' as const };

const MATRIX: Array<{ name: string; edit?: string; answers: Answers }> = [
  {
    name: 'a multiple decision inside a sub-box, with a relative date (business days after a requirement)',
    answers: [
      { title: 'Choose a move', type: 'decision' },
      { line: lane('MUD'), group: groupUid('BANK') },
      { options: ['Truck', 'Movers', 'Friends'].map((name) => ({ name, note: '', expires: { ...EMPTY_DATE }, detour: false })), selection: 'multiple', date: relDate, priority: 'very_high' },
      { req: { mode: 'all', items: [{ step: 'PAPERWORK', option: '', label: '', strong: false }], text: '' } },
    ],
  },
  {
    name: 'a payment that blocks another line while it is being done',
    answers: [
      { title: 'Pay the rent', type: 'task' },
      { line: lane('HOUSE'), newGroup: { on: true, name: 'Payments', parent: '', uid: 'p'.repeat(64) } },
      { money: { on: true, currency: 'CLP', amount: '450000', mode: 'payment' }, due: { ...EMPTY_DATE, mode: 'day', day: '2026-12-05' } },
      { blocks: { on: true, targets: [lane('MUD')], reason: 'No funds', when: 'doing' }, exclusive: 'BOX' },
    ],
  },
  {
    name: 'editing a step: dates as a range, a new requirement and back to the line’s priority',
    edit: 'PAPERWORK',
    answers: [
      { title: 'Sign the rental contract' },
      { line: lane('HOUSE') },
      { priority: 'inherit', dateRange: true, date: { ...EMPTY_DATE, mode: 'time', day: '2026-11-30', time: '23:00' }, dateTo: { ...EMPTY_DATE, mode: 'time', day: '2026-12-01', time: '01:00' } },
      { req: { mode: 'any', items: ['BOXES', 'TRUCK'].map((step) => ({ step, option: '', label: '', strong: false })), text: '' } },
    ],
  },
];

describe('REQ_EDITOR_QA · both modes produce the same command and the same checks', () => {
  for (const row of MATRIX) {
    it(row.name, () => {
      const start = row.edit ? draftFromStep(ctx, stepUid(row.edit)) : createDraft(ctx);
      if (!start) throw new Error('missing');
      const base = row.edit ? start : null;
      const simple = simpleFlow(start, row.answers);
      const advanced = advancedFlow(start, row.answers);
      const switched = switchedFlow(start, row.answers);
      const commands = [simple.draft, advanced, switched.draft].map((d) => buildDraftCommand(d, base, ctx));
      expect(commands[0]).not.toBeNull();
      expect(commands[1]).toEqual(commands[0]);
      expect(commands[2]).toEqual(commands[0]);
      const problems = [simple.draft, advanced, switched.draft].map((d) => validateDraft(d, ctx));
      expect(problems[1]).toEqual(problems[0]);
      expect(problems[2]).toEqual(problems[0]);
      const checks = commands.map((c) => planEdit(doc, c?.ops ?? [], { now: NOW }));
      expect(checks[0]?.ok).toBe(true);
      expect(checks[1]?.issues).toEqual(checks[0]?.issues);
      // The guided mode visited every stage and kept every answer when going back
      expect(simple.session.visited).toEqual(expect.arrayContaining(['type', 'location', 'properties', 'requirements']));
      expect(switched.session.mode).toBe('simple');
    });
  }
});

describe('REQ_EDITOR_SIMPLE / ADVANCED · the place when the mode changes', () => {
  const d = updateDraft(createDraft(ctx), { type: 'decision' });

  it('a stage maps to the section that shows its first field, and back', () => {
    let s = goToStage(startSession('simple', d), 'properties');
    s = switchMode(s, 'advanced', d);
    expect(s.section).toBe('options');
    expect(switchMode(s, 'simple', d).stage).toBe('properties');
    const req = switchMode(goToStage(startSession('simple', d), 'requirements'), 'advanced', d);
    expect(req.section).toBe('connections');
    // A section that does not apply falls back to the basics
    const task = updateDraft(d, { type: 'task' });
    expect(switchMode(goToStage(startSession('simple', task), 'properties'), 'advanced', task).section).toBe('dates');
  });

  it('the sections follow the kind of step', () => {
    expect(listSections(createDraft(ctx))).not.toContain('options');
    expect(listSections(d)).toContain('options');
    expect(listSections(d)).not.toContain('amounts');
    expect(listSections(createDraft(ctx))).not.toContain('state');
  });

  it('missing answers wait until their stage is left, or «Save»', () => {
    const blank = createDraft(ctx);
    const problems = validateDraft(blank, ctx);
    const s = startSession('simple', blank);
    expect(visibleProblems(problems, s)).toEqual([]);
    expect(visibleProblems(problems, goToStage(s, 'location')).map((p) => p.code)).toEqual(['title-missing']);
    expect(visibleProblems(problems, { ...s, attempted: true })).toHaveLength(2);
    expect(visibleProblems(problems, { ...s, mode: 'advanced' })).toHaveLength(2);
  });

  it('«Save» with errors goes to the first one in the order of the mode', () => {
    const fields = ['req', 'line', 'title'] as const;
    const simple = placeOfFirstError(fields, startSession('simple', d));
    expect(simple?.field).toBe('title');
    expect(simple?.session.stage).toBe('type');
    expect(simple?.session.attempted).toBe(true);
    const advanced = placeOfFirstError(['money', 'req'], { ...startSession('advanced', d), mode: 'advanced' });
    expect(advanced?.field).toBe('req');
    expect(advanced?.session.section).toBe('connections');
    expect(orderFields(['money', 'req'], 'simple')).toEqual(['money', 'req']);
    expect(placeOfFirstError([], startSession('simple', d))).toBeNull();
  });
});
