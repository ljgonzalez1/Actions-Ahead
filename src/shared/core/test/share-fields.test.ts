import { describe, expect, it } from 'vitest';
import { evaluatePlan, isoOf, type NodeRecord } from '../src/index.ts';
import { loadPlanDocument, loadPlanText, localizeShareDates, shareDocument } from '../src/file/index.ts';
import type { PlanDocument } from '../src/file/document.ts';
import { describeIssues } from './helpers.ts';
import { local } from './waits.helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

/** The texts of a shared document without its uids: a random uid may hold any short word («South») */
const withoutUids = (text: string): string => text.replace(/[A-Za-z0-9]{64}/g, '');

/**
 * REQ_SHARE, REQ_CASES_EDGE: every field of a shared step that can point outside the tabs
 * shared — requirements in all their forms, blocks, suggestions, dates of every kind, date inputs,
 * options that expire, the timeline and the plan's own goal and start — is rewritten so that nothing
 * outside travels, while the shared steps keep their dates and states.
 */

const NOW = local('2026-11-10 12:00');
const SEED = 'abcdefghij012345';

const YAML = `format: ${FORMAT_VERSION}
plan:
  title: Fields
  goal: SECRET
  start: 2026-11-01
lines:
  - id: HIDDEN
    name: Private line
    steps:
      - { id: SECRET, title: Secret step, date: 2026-11-05 }
      - { id: CHOOSE, type: decision, title: Secret choice, options: [North, South] }
      - id: HIDDEN_DATE
        title: Secret date
        input: { type: date, label: When }
  - id: VISIBLE
    name: Visible
    goal: FINISH
    steps:
      - { id: BOXES, title: Buy boxes }
      - id: ALL_OF_IT
        title: Step with everything
        requires: { all: [BOXES, { any: [SECRET, CHOOSE=South] }] }
        blocked_if: CHOOSE=North
        suggested: [SECRET, BOXES]
        not_before: SECRET + 1 d
        due: SECRET.done + 4 d
        deadline: HIDDEN_DATE.value + 30 d
        date: { from: SECRET + 2 d, to: SECRET + 3 d }
        expected: { from: SECRET.done + 1 d, to: SECRET.done + 2 d }
      - id: DATED
        title: Own date
        requires: BOXES
        input: { type: date, label: Date, min: SECRET, max: SECRET + 60 d }
      - id: OPTION
        type: decision
        title: Option with expiry
        requires: BOXES
        options:
          - { name: One, expires: SECRET + 40 d }
          - Two
      - { id: FINISH, type: milestone, title: End, requires: ALL_OF_IT and DATED and OPTION }
timeline:
  - { date: SECRET + 5 d, text: Visible milestone, step: BOXES }
  - { date: 2026-12-01, text: Secret milestone, step: SECRET }
`;

const rec = (p: Partial<NodeRecord>): NodeRecord => ({ checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null, ...p });

function owner() {
  const r = loadPlanText(YAML, { now: NOW });
  if (!r.ok || !r.plan || !r.document) throw new Error(describeIssues(r));
  const plan = r.plan;
  const uid = (id: string) => plan.nodes[id]?.uid ?? '';
  const records: Record<string, NodeRecord> = {
    [uid('SECRET')]: rec({ checked: true, doneAt: local('2026-11-06 09:00').toISOString() }),
    [uid('CHOOSE')]: rec({ choice: 'South', doneAt: local('2026-11-06 10:00').toISOString() }),
    [uid('HIDDEN_DATE')]: rec({ checked: true, value: '2026-11-20', doneAt: local('2026-11-07 10:00').toISOString() }),
    [uid('BOXES')]: rec({ checked: true, doneAt: local('2026-11-08 10:00').toISOString() }),
  };
  const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, records[n.uid]]));
  return { doc: r.document, plan, records, ev: evaluatePlan(plan, byKey, NOW) };
}

describe('every field of a shared step that points outside', () => {
  const o = owner();
  const out = shareDocument({ document: o.doc, plan: o.plan, ev: o.ev, records: o.records, lanes: new Set(['VISIBLE']), seed: SEED });
  const steps = Object.fromEntries((out.document.lines[0]?.steps ?? []).map((s) => [s.id, s]));
  const text = JSON.stringify(out);

  it('leaks no key, title, option or line of the rest of the plan', () => {
    for (const secret of ['SECRET', 'Secret step', 'CHOOSE', 'Secret choice', 'North', 'HIDDEN_DATE', 'Secret date', 'HIDDEN', 'Private line', 'Secret milestone']) expect(withoutUids(text)).not.toContain(secret);
  });

  it('rewrites requirements (all its forms) and blocks with anonymous steps, and drops suggestions outside', () => {
    const t = steps['ALL_OF_IT'];
    expect(JSON.stringify(t?.requires)).toMatch(/BOXES/);
    expect(JSON.stringify(t?.requires)).toMatch(/EXT_\d+/);
    expect(String(t?.blocked_if)).toMatch(/^EXT_\d+$/);
    expect(t?.suggested).toEqual(['BOXES']);
  });

  it('keeps dates counted from when something outside was done, and works out the others', () => {
    const t = steps['ALL_OF_IT'];
    expect(t?.due).toMatch(/^EXT_\d+\.done \+ 4 d$/);
    expect(t?.expected).toEqual({ from: expect.stringMatching(/^EXT_\d+\.done \+ 1 d$/), to: expect.stringMatching(/^EXT_\d+\.done \+ 2 d$/) });
    // Counted from a date or a value outside: the dates themselves
    expect(t?.not_before).toBe('2026-11-06');
    expect(t?.deadline).toBe('2026-12-20');
    expect(t?.date).toEqual({ from: '2026-11-07', to: '2026-11-08' });
    expect(steps['DATED']?.input).toMatchObject({ min: '2026-11-05', max: '2027-01-04' });
    expect(steps['OPTION']?.options).toEqual([{ name: 'One', expires: '2026-12-15' }, 'Two']);
  });

  it('keeps the timeline of the shared steps only, and drops the plan’s goal that points outside', () => {
    expect(out.document.timeline).toEqual([{ date: '2026-11-10', text: 'Visible milestone', step: 'BOXES' }]);
    expect(out.document.plan.goal).toBeUndefined();
    expect(out.document.plan.start).toBe('2026-11-01');
    expect(out.document.lines[0]?.goal).toBe('FINISH');
  });

  it('loads cleanly for the viewer, with the same dates and states as for the owner', () => {
    const view = loadPlanDocument(out.document, { now: NOW });
    expect(view.issues.filter((i) => i.severity === 'error')).toEqual([]);
    const plan = view.plan;
    if (!plan) throw new Error('no plan');
    const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, out.records[n.uid]]));
    const ev = evaluatePlan(plan, byKey, NOW);
    for (const id of ['BOXES', 'ALL_OF_IT', 'DATED', 'OPTION', 'FINISH']) expect(ev.nodes[id]?.status).toBe(o.ev.nodes[id]?.status);
    for (const field of ['date', 'notBefore', 'due', 'hard'] as const) {
      const mine = o.ev.dates.resolve(o.plan.nodes['ALL_OF_IT']?.timing[field] ?? null);
      const theirs = ev.dates.resolve(plan.nodes['ALL_OF_IT']?.timing[field] ?? null);
      expect(theirs && isoOf(theirs)).toBe(mine && isoOf(mine));
    }
  });
});

/* Fields: blocking events, retry loops and groups (boxes) */
const YAML_FIELDS = `format: ${FORMAT_VERSION}
plan:
  title: Blocks
groups:
  - { id: G_HOUSE, name: Visible house }
  - { id: G_ROOM, name: Visible room, parent: G_HOUSE }
  - { id: G_PRIVATE, name: Private group }
lines:
  - id: HIDDEN
    name: Private line
    steps:
      - { id: REUNION, title: Secret meeting, date: 2026-11-10 09:00, duration: 8 h, blocks: { targets: [PAINT], when: window } }
      - { id: EXIT, title: Secret exit, requires: TRY_OUT }
      - { id: NOTICE, title: Secret notice, group: G_PRIVATE }
  - id: VISIBLE
    name: Visible
    steps:
      - { id: PAINT, title: Paint, group: G_ROOM }
      - { id: WORKS, title: Works, date: 2026-11-20 08:00, duration: 4 h, blocks: { targets: [PAINT, REUNION, HIDDEN], when: window } }
      - id: TRY_OUT
        title: Test
        retry: { exit: [EXIT, READY], until: NOTICE }
      - { id: READY, title: Ready, requires: TRY_OUT }
      - { id: ONLY_OUTSIDE, title: Blocks only outside, date: 2026-11-21 08:00, duration: 1 h, blocks: { targets: [HIDDEN], when: window } }
`;

describe(`${FORMAT_VERSION} fields of a shared step that point outside`, () => {
  const r = loadPlanText(YAML_FIELDS, { now: NOW });
  if (!r.ok || !r.plan || !r.document) throw new Error(describeIssues(r));
  const plan = r.plan;
  const document = r.document;
  const ev = evaluatePlan(plan, {}, NOW);
  const out = shareDocument({ document, plan, ev, records: {}, lanes: new Set(['VISIBLE']), seed: SEED });
  const steps = Object.fromEntries((out.document.lines[0]?.steps ?? []).map((s) => [s.id, s]));
  const text = JSON.stringify(out);

  it('name nothing outside: blocked steps and lines, retry exits and conditions, groups of other steps', () => {
    for (const secret of ['REUNION', 'Secret meeting', 'EXIT', 'Secret exit', 'NOTICE', 'Secret notice', 'HIDDEN', 'Private line', 'G_PRIVATE', 'Private group']) expect(withoutUids(text)).not.toContain(secret);
    expect(steps['WORKS']?.blocks).toMatchObject({ targets: ['PAINT'], when: 'window' });
    expect(steps['ONLY_OUTSIDE']?.blocks).toBeUndefined();
    expect(steps['TRY_OUT']?.retry?.exit).toEqual(['READY']);
    expect(String(steps['TRY_OUT']?.retry?.until)).toMatch(/^EXT_\d+$/);
  });

  it('a line whose goal is a step outside keeps no goal (its key never travels)', () => {
    const r2 = loadPlanText(YAML_FIELDS.replace('    name: Visible\n', '    name: Visible\n    goal: EXIT\n'), { now: NOW });
    if (!r2.ok || !r2.plan || !r2.document) throw new Error(describeIssues(r2));
    const o2 = shareDocument({ document: r2.document, plan: r2.plan, ev: evaluatePlan(r2.plan, {}, NOW), records: {}, lanes: new Set(['VISIBLE']), seed: SEED });
    expect(o2.document.lines[0]?.goal).toBeUndefined();
    expect(JSON.stringify(o2)).not.toContain('EXIT');
    expect(loadPlanDocument(o2.document, { now: NOW }).issues.filter((i) => i.severity === 'error' || i.severity === 'fatal')).toEqual([]);
  });

  it('keep the groups that hold shared steps, with their parents', () => {
    expect(out.document.groups?.map((g) => g.id)).toEqual(['G_HOUSE', 'G_ROOM']);
    expect(steps['PAINT']?.group).toBe('G_ROOM');
  });

  it('a step held now by a blocking event outside stays blocked for the viewer, and the copy loads', () => {
    expect(ev.nodes['PAINT']?.blockedBy.map((b) => b.controller)).toEqual(['REUNION']);
    expect(steps['PAINT']?.blocked).toBe(true);
    expect(steps['WORKS']?.blocked).toBeUndefined();
    const view = loadPlanDocument(out.document, { now: NOW });
    expect(view.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal')).toEqual([]);
    const vplan = view.plan;
    if (!vplan) throw new Error('no plan');
    const vev = evaluatePlan(vplan, {}, NOW);
    expect(vev.nodes['PAINT']?.status).toBe(ev.nodes['PAINT']?.status);
  });

  it('a step already done is not sent as blocked by an event outside: the viewer keeps it done', () => {
    const doneAt = local('2026-11-10 08:00').toISOString();
    const records: Record<string, NodeRecord> = { PAINT: { checked: true, choice: null, value: null, iteration: 0, doneAt, failedAck: null, updatedAt: doneAt } };
    const paintUid = plan.nodes['PAINT']?.uid ?? '';
    const evDone = evaluatePlan(plan, records, NOW);
    expect(evDone.nodes['PAINT']).toMatchObject({ done: true, blockedBy: [{ controller: 'REUNION' }] });
    const o2 = shareDocument({ document, plan, ev: evDone, records: { [paintUid]: records['PAINT'] }, lanes: new Set(['VISIBLE']), seed: SEED });
    const paint = o2.document.lines[0]?.steps.find((x) => x.id === 'PAINT');
    expect(paint?.blocked).toBeUndefined();
    const vplan = loadPlanDocument(o2.document, { now: NOW }).plan;
    if (!vplan) throw new Error('no plan');
    const byKey: Record<string, NodeRecord> = {};
    for (const [u, rec] of Object.entries(o2.records)) {
      const k = vplan.uidToId[u];
      if (k) byKey[k] = rec;
    }
    expect(evaluatePlan(vplan, byKey, NOW).nodes['PAINT']).toMatchObject({ done: true, status: 'done' });
  });
});

describe('a shared step whose XOR group is occupied from outside', () => {
  const XOR = `format: ${FORMAT_VERSION}
plan:
  title: Room
lines:
  - id: HIDDEN
    name: Private line
    steps:
      - { id: CHOIR, title: Secret rehearsal, exclusive: ROOM }
  - id: VISIBLE
    name: Visible
    steps:
      - { id: THEATRE, title: Theatre rehearsal, exclusive: ROOM }
`;
  const r = loadPlanText(XOR, { now: NOW });
  if (!r.ok || !r.plan || !r.document) throw new Error(describeIssues(r));
  const plan = r.plan;
  const document = r.document;
  const started = local('2026-11-10 09:00').toISOString();
  const records: Record<string, NodeRecord> = { CHOIR: { checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: started, phase: 'doing', startedAt: started } };

  it('is sent as blocked, without naming the occupant, so the viewer sees it waiting too', () => {
    const ev = evaluatePlan(plan, records, NOW);
    expect(ev.nodes['THEATRE']).toMatchObject({ status: 'blocked', blockReason: { kind: 'exclusive', occupant: 'CHOIR' } });
    const out = shareDocument({ document, plan, ev, records: {}, lanes: new Set(['VISIBLE']), seed: SEED });
    const theatre = out.document.lines[0]?.steps.find((x) => x.id === 'THEATRE');
    expect(theatre?.blocked).toBe(true);
    expect(withoutUids(JSON.stringify(out))).not.toContain('CHOIR');
    const vplan = loadPlanDocument(out.document, { now: NOW }).plan;
    if (!vplan) throw new Error('no plan');
    expect(evaluatePlan(vplan, {}, NOW).nodes['THEATRE']?.status).toBe('blocked');
  });

  it('with the group free (nobody occupies it) it is sent as it is', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    const out = shareDocument({ document, plan, ev, records: {}, lanes: new Set(['VISIBLE']), seed: SEED });
    expect(out.document.lines[0]?.steps.find((x) => x.id === 'THEATRE')?.blocked).toBeUndefined();
  });
});

/* Stand-ins: done exactly when the atom they replace is met for the owner */
const YAML_ATOMS = `format: ${FORMAT_VERSION}
plan:
  title: Umbrales
lines:
  - id: HIDDEN
    name: Private line
    steps:
      - { id: ROUTES, type: decision, title: Secret routes, selection: multiple, options: [North, South, East] }
      - { id: PROGRESS, title: Secret progress, quantity: { unit: km, required: 100 } }
  - id: VISIBLE
    name: Visible
    steps:
      - { id: VIA_SOUTH, title: Through the south, requires: ROUTES=South }
      - { id: VIA_EAST, title: Through the east, requires: ROUTES=East }
      - { id: HALF, title: Halfway, requires: "PROGRESS>=40%" }
      - { id: ALL_A, title: With everything, requires: PROGRESS }
`;

describe('anonymous steps stand for the condition, not only for the step', () => {
  const r = loadPlanText(YAML_ATOMS, { now: NOW });
  if (!r.ok || !r.plan || !r.document) throw new Error(describeIssues(r));
  const plan = r.plan;
  const uid = (id: string) => plan.nodes[id]?.uid ?? '';
  const records: Record<string, NodeRecord> = {
    [uid('ROUTES')]: rec({ choice: 'North', chosen: ['North', 'South'], doneAt: local('2026-11-06 10:00').toISOString() }),
    [uid('PROGRESS')]: rec({ contributions: [{ id: 'c1', amount: 50, at: null }] }),
  };
  const byKey = Object.fromEntries(Object.entries(plan.nodes).map(([k, n]) => [k, records[n.uid]]));
  const ev = evaluatePlan(plan, byKey, NOW);
  const out = shareDocument({ document: r.document, plan, ev, records, lanes: new Set(['VISIBLE']), seed: SEED });

  it('a second option chosen, a partial threshold and the whole step get the owner’s answer each', () => {
    expect(ev.nodes['VIA_SOUTH']?.status).toBe('available');
    expect(ev.nodes['HALF']?.status).toBe('available');
    expect(ev.nodes['ALL_A']?.status).toBe('locked');
    const view = loadPlanDocument(out.document, { now: NOW });
    const vplan = view.plan;
    if (!vplan) throw new Error(JSON.stringify(view.issues));
    const vByKey = Object.fromEntries(Object.entries(vplan.nodes).map(([k, n]) => [k, out.records[n.uid]]));
    const vev = evaluatePlan(vplan, vByKey, NOW);
    for (const id of ['VIA_SOUTH', 'VIA_EAST', 'HALF', 'ALL_A']) expect(vev.nodes[id]?.status, id).toBe(ev.nodes[id]?.status);
    // The threshold and the whole step are different conditions: two anonymous steps
    const steps = Object.fromEntries((out.document.lines[0]?.steps ?? []).map((s) => [s.id, s]));
    expect(steps['HALF']?.requires).not.toEqual(steps['ALL_A']?.requires);
    expect(JSON.stringify(out)).not.toContain('PROGRESS');
  });
});

describe('the viewer’s copy of the dates', () => {
  it('turns every instant into this device’s wall-clock time, and leaves plain dates and expressions alone', () => {
    const instant = '2026-11-07T01:30:00.000Z';
    const localIso = isoOf({ date: new Date(instant), dateOnly: false });
    const doc = {
      format: FORMAT_VERSION,
      plan: { title: 'X' },
      lines: [
        {
          uid: 'u'.repeat(64),
          id: 'L',
          name: 'L',
          steps: [
            {
              uid: 'v'.repeat(64),
              id: 'A',
              title: 'A',
              date: { from: instant, to: '2026-11-09' },
              expected: instant,
              not_before: instant,
              due: 'EXT_1.done + 2 d',
              deadline: instant,
              auto_complete: instant,
              input: { type: 'date', min: instant, max: '2026-12-01' },
              options: [{ name: 'X', expires: instant }, 'Y', { name: 'Z' }],
            },
          ],
        },
      ],
      timeline: [
        { date: instant, end: instant, text: 'T' },
        { date: '2026-11-10', text: 'U' },
      ],
    } as unknown as PlanDocument;
    const out = localizeShareDates(doc);
    const s = out.lines[0]?.steps[0];
    expect(s?.date).toEqual({ from: localIso, to: '2026-11-09' });
    expect(s?.expected).toBe(localIso);
    expect(s?.not_before).toBe(localIso);
    expect(s?.due).toBe('EXT_1.done + 2 d');
    expect(s?.deadline).toBe(localIso);
    expect(s?.auto_complete).toBe(localIso);
    expect(s?.input).toMatchObject({ min: localIso, max: '2026-12-01' });
    expect(s?.options).toEqual([{ name: 'X', expires: localIso }, 'Y', { name: 'Z' }]);
    expect(out.timeline).toEqual([
      { date: localIso, end: localIso, text: 'T' },
      { date: '2026-11-10', text: 'U' },
    ]);
    // The input is never changed
    expect(doc.lines[0]?.steps[0]?.not_before).toBe(instant);
  });
});
