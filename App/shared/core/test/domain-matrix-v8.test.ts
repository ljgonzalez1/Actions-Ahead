/** Expanded AP2 acceptance checks. Integration/E2E requirements are separately tracked in docs. */
import { describe, expect, it } from 'vitest';
import {
  addBusinessDays, createDateResolver, evaluatePlan, makeCalendar,
  parseDateString, toISODate, type StateMap,
} from '../src/index.ts';
import { loadPlanText, renderYaml } from '../src/file/index.ts';
import { done, describeIssues, planWith } from './helpers.ts';

const NOW = new Date('2026-11-10T15:00:00Z');
const repetition = (chained: boolean) => planWith(`  - id: HOME
    name: Home
    goal: S
    steps:
      - id: S
        uid: ${'s'.repeat(64)}
        title: Training
        date: '2026-11-10'
        repeat: { times: 3, every: '1 w', chained: ${chained}, title: 'Session {n} of {total}' }
`);
const read = (yaml: string) => {
  const loaded = loadPlanText(yaml, { now: NOW });
  expect(loaded.ok, describeIssues(loaded)).toBe(true);
  expect(loaded.plan).toBeTruthy();
  return loaded;
};

// The legacy v8 repeat contract expands a series to N independent identities
// plus an aggregate milestone. These checks do not pretend there is an
// occurrence exception store or an RFC5545 recurring calendar.
describe('AP2_REC: repeat expansion, identities and per-occurrence state', () => {
  it('creates three occurrence IDs and one aggregate without colliding with the series UID', () => {
    const p = read(repetition(false)).plan!;
    for (const id of ['S_1', 'S_2', 'S_3', 'S']) expect(p.nodes[id], id).toBeDefined();
    expect(new Set(['S_1', 'S_2', 'S_3', 'S'].map((id) => p.nodes[id]!.uid)).size).toBe(4);
    expect(p.nodes.S_1?.series).toMatchObject({ of: 'S', n: 1, total: 3 });
    expect(p.nodes.S_3?.series).toMatchObject({ of: 'S', n: 3, total: 3 });
    expect(p.nodes.S?.series).toBeNull();
  });
  it('shifts future occurrences by calendar weeks without modifying their stable IDs', () => {
    const p = read(repetition(false)).plan!;
    const ev = evaluatePlan(p, {}, NOW);
    expect(['S_1','S_2','S_3'].map((id) => toISODate(ev.dates.field(id, 'date')!.date))).toEqual(['2026-11-10','2026-11-17','2026-11-24']);
  });
  it('keeps independent completion records and does not complete the aggregate early', () => {
    const p = read(repetition(false)).plan!;
    const onlyFirst: StateMap = { S_1: done('2026-11-10T15:00:00Z') };
    const ev = evaluatePlan(p, onlyFirst, NOW);
    expect(ev.nodes.S_1?.done).toBe(true);
    expect(ev.nodes.S_2?.done).toBe(false);
    expect(ev.nodes.S_3?.done).toBe(false);
    expect(ev.nodes.S?.done).toBe(false);
  });
  it('enforces the previous occurrence when the series is chained', () => {
    const p = read(repetition(true)).plan!;
    const ev = evaluatePlan(p, {}, NOW);
    expect(ev.nodes.S_1?.done).toBe(false);
    expect(ev.nodes.S_2?.status).not.toBe('available');
  });
  it('preserves generated UIDs across export/reimport of the unchanged source', () => {
    const first = read(repetition(false));
    const second = read(renderYaml(first.document!));
    for (const id of ['S_1', 'S_2', 'S_3', 'S']) expect(second.plan!.nodes[id]!.uid).toBe(first.plan!.nodes[id]!.uid);
  });
});

describe('AP2_FECHAS_HABILES: derived completion time and calendar changes', () => {
  const plan = (holidays: string[]) => planWith(`  - id: ADMIN
    name: Administration
    goal: NEXT
    steps:
      - { id: FORM, title: Filing }
      - { id: NEXT, title: Next step, requires: FORM, date: 'FORM.done + 2 bd' }
`, `  holidays: [${holidays.map((d) => `'${d}'`).join(', ')}]\n`);
  it('has no derived instant before the filing completes', () => {
    const ev = evaluatePlan(read(plan([])).plan!, {}, NOW);
    expect(ev.dates.field('NEXT', 'date')).toBeNull();
  });
  it('counts Friday completion and Monday holiday, and recalculates after correction', () => {
    const p = read(plan(['2026-11-16'])).plan!;
    const friday = evaluatePlan(p, { FORM: done('2026-11-13T12:00:00Z') }, NOW);
    expect(toISODate(friday.dates.field('NEXT', 'date')!.date)).toBe('2026-11-18');
    const corrected = evaluatePlan(p, { FORM: done('2026-11-12T12:00:00Z') }, NOW);
    expect(toISODate(corrected.dates.field('NEXT', 'date')!.date)).toBe('2026-11-17');
    expect(evaluatePlan(p, {}, NOW).dates.field('NEXT', 'date')).toBeNull();
  });
  it('changing holidays recalculates the derived date without rewriting the expression', () => {
    const state = { FORM: done('2026-11-13T12:00:00Z') };
    const regular = evaluatePlan(read(plan([])).plan!, state, NOW);
    const holiday = evaluatePlan(read(plan(['2026-11-16'])).plan!, state, NOW);
    expect(toISODate(regular.dates.field('NEXT','date')!.date)).toBe('2026-11-17');
    expect(toISODate(holiday.dates.field('NEXT','date')!.date)).toBe('2026-11-18');
    expect(renderYaml(read(plan(['2026-11-16'])).document!)).toContain('FORM.done + 2 bd');
  });
  it('accepts zero working days and rejects circular date dependencies at evaluation', () => {
    const cal = makeCalendar([1,2,3,4,5], []);
    const d = new Date(2026, 10, 13, 9, 30);
    expect(addBusinessDays(d, 0, cal).getTime()).toBe(d.getTime());
    const timing = (expr: string) => ({ date: parseDateString(expr), dateEnd: null, notBefore: null, due: null, hard: null, auto: null, expectFrom: null, expectTo: null, validity: null, duration: null });
    const nodes = {
      A: { timing: timing('B + 1 bd') },
      B: { timing: timing('A + 1 bd') },
    };
    const resolver = createDateResolver({ nodes, start: '2026-11-10', holidays: [], workdays: [1,2,3,4,5] }, {}, NOW);
    expect(resolver.field('A','date')).toBeNull();
    expect(resolver.field('B','date')).toBeNull();
  });
});

describe('AP2_TIMERS: derived waiting and server-equivalent evaluation', () => {
  const waitPlan = read(planWith(`  - id: TIMER
    name: Timer
    goal: W
    steps:
      - { id: A, title: Prerequisite }
      - { id: W, type: wait, title: Automatic, requires: A, auto_complete: '2026-11-11 05:00' }
`)).plan!;
  it('waits until the scheduled instant even if the requirement is already done', () => {
    const state = { A: done('2026-11-10T12:00:00Z') };
    const before = evaluatePlan(waitPlan, state, new Date(2026,10,11,4,59,59));
    const after = evaluatePlan(waitPlan, state, new Date(2026,10,11,5,0,0));
    expect(before.nodes.W?.done).toBe(false);
    expect(after.nodes.W?.done).toBe(true);
  });
  it('does not complete if requirements arrive only after the scheduled instant until they become done', () => {
    const after = new Date(2026,10,11,10);
    expect(evaluatePlan(waitPlan, {}, after).nodes.W?.done).toBe(false);
    expect(evaluatePlan(waitPlan, { A: done('2026-11-11T13:00:00Z') }, after).nodes.W?.done).toBe(true);
  });
  it('does not duplicate completion state when reevaluated at the same time', () => {
    const state = { A: done('2026-11-10T12:00:00Z') };
    const instant = new Date(2026,10,11,8);
    const first = evaluatePlan(waitPlan, state, instant);
    const again = evaluatePlan(waitPlan, state, instant);
    expect(first.dates.field('W','done')?.date.getTime()).toBe(again.dates.field('W','done')?.date.getTime());
    expect(first.nodes.W?.done).toBe(true);
  });
});
