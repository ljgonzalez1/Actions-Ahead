import { applyOps, evaluatePlan, toISODate, type CompiledPlan, type NodeRecord } from '@plan/core';
import { loadPlanText, type PlanDocument } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FORMAT_VERSION } from '@plan/config';

/**
 * Section 4 of the spec (calendar), REQ_RECURRENCE_CALENDAR, REQ_CALENDAR_NODE, REQ_CALENDAR_REAL,
 * REQ_CALENDAR_CONVERGENCE, REQ_PRIORITY_HIGHLIGHT (calendar part): date arithmetic across months,
 * years and daylight saving in several zones; occurrences of a series with exceptions in a future month;
 * «Summary real» with «Decide for E»; «Create event» from a month after December and from an hour
 * slot that crosses midnight; coming back to the same view, day, filters and scroll; an offline future
 * view from the cached plan alone; dates that do not depend on the month of the server.
 */

vi.mock('../src/i18n/index.ts', () => ({ t: () => localeSync('en_US').m }));

let math: typeof import('../src/views/agenda/calendarMath.ts');
let data: typeof import('../src/views/agenda/calendarData.ts');
let memory: typeof import('../src/views/agenda/calendarMemory.ts');

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] ??= globalThis;
  g['matchMedia'] ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  g['document'] ??= { documentElement: {}, cookie: '', addEventListener: () => undefined, visibilityState: 'visible' };
  math = await import('../src/views/agenda/calendarMath.ts');
  data = await import('../src/views/agenda/calendarData.ts');
  memory = await import('../src/views/agenda/calendarMemory.ts');
});

const ORIGINAL_TZ = process.env['TZ'];
afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env['TZ'];
  else process.env['TZ'] = ORIGINAL_TZ;
});

const NOW = new Date('2026-11-10T12:00:00');

function load(text: string): { plan: CompiledPlan; document: PlanDocument } {
  const r = loadPlanText(text, { now: NOW });
  if (!r.plan || !r.document) throw new Error(r.issues.map((i) => `${i.code} ${JSON.stringify(i.params)}`).join('\n'));
  return { plan: r.plan, document: r.document };
}

const decideLabel = (title: string) => `Decide for ${title}`;

/* ───────────── Date arithmetic ───────────── */

describe('calendar date math: months, years and daylight saving (section 4)', () => {
  it('previous / next month cross the year in both directions; a jump takes a month or a date', () => {
    const dec = new Date(2026, 11, 15);
    const jan = math.shiftMonth(dec, 1);
    expect([jan.getFullYear(), jan.getMonth(), jan.getDate()]).toEqual([2027, 0, 1]);
    const back = math.shiftMonth(new Date(2027, 0, 31), -1);
    expect([back.getFullYear(), back.getMonth()]).toEqual([2026, 11]);
    // Several months ahead, even far: always the first day of that month
    expect(toISODate(math.shiftMonth(dec, 26))).toBe('2029-02-01');
    // The same day clamped to a shorter month (31 Jan → 28 Feb, 29 in a leap year)
    expect(toISODate(math.shiftMonthKeepDay(new Date(2027, 0, 31), 1))).toBe('2027-02-28');
    expect(toISODate(math.shiftMonthKeepDay(new Date(2028, 0, 31), 1))).toBe('2028-02-29');
    expect(toISODate(math.parseJump('2027-03')!)).toBe('2027-03-01');
    expect(toISODate(math.parseJump('2030-12-24')!)).toBe('2030-12-24');
    for (const bad of ['2026-02-30', '2026-13', '1899-01', 'tomorrow', '', '2026-1-5']) expect(math.parseJump(bad)).toBeNull();
    expect(math.toIsoMonth(new Date(2027, 0, 9))).toBe('2027-01');
  });

  it('the month grid of December reaches into January of the next year; a week is 7 local days', () => {
    const r = math.visibleRange('month', new Date(2026, 11, 1), 1);
    const days = math.daysOf(r.from, r.to);
    expect(days).toHaveLength(42);
    expect(days[0]).toBe('2026-11-30');
    expect(days).toContain('2026-12-31');
    expect(days.at(-1)).toBe('2027-01-10');
    const w = math.visibleRange('week', new Date(2026, 11, 31), 1);
    expect(math.daysOf(w.from, w.to)).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    // «next» from the last week of the year goes to the first week of the next one
    expect(toISODate(math.stepCursor('week', new Date(2026, 11, 31), 1))).toBe('2027-01-07');
    expect(toISODate(math.stepCursor('month', new Date(2026, 11, 31), 1))).toBe('2027-01-01');
  });

  it.each([
    ['America/Santiago', '2026-09-05', '2026-04-04'],
    ['Europe/Madrid', '2026-03-28', '2026-10-24'],
    ['America/New_York', '2026-03-07', '2026-10-31'],
    ['UTC', '2026-03-28', '2026-10-24'],
  ])('weeks across daylight saving in %s keep 7 whole local days', (zone, spring, autumn) => {
    process.env['TZ'] = zone;
    for (const start of [spring, autumn]) {
      const day = math.parseIsoDay(start)!;
      const w = math.visibleRange('week', day, 1);
      const days = math.daysOf(w.from, w.to);
      expect(days).toHaveLength(7);
      expect(new Set(days).size).toBe(7);
      // Consecutive days, whatever length (23 or 25 h) one of them has
      for (let i = 1; i < days.length; i++)
        expect(math.parseIsoDay(days[i]!)!.getDate()).toBe(new Date(math.parseIsoDay(days[i - 1]!)!.getFullYear(), math.parseIsoDay(days[i - 1]!)!.getMonth(), math.parseIsoDay(days[i - 1]!)!.getDate() + 1).getDate());
      expect(toISODate(math.stepCursor('week', math.stepCursor('week', day, 1), -1))).toBe(toISODate(day));
    }
  });

  it('«Create event» proposals: a day of the month view is all day; an hour slot may cross midnight', () => {
    expect(math.proposeDay('2027-01-15')).toEqual({ date: '2027-01-15', time: null, durationMin: null, endDate: '2027-01-15', endTime: null });
    expect(math.proposeSlot('2026-11-12', 10 * 60)).toEqual({ date: '2026-11-12', time: '10:00', durationMin: 60, endDate: '2026-11-12', endTime: '11:00' });
    // 23:00 + 90 min → 00:30 of the next day; 31 December → 1 January
    expect(math.proposeSlot('2026-12-31', 23 * 60, 90)).toEqual({ date: '2026-12-31', time: '23:00', durationMin: 90, endDate: '2027-01-01', endTime: '00:30' });
    expect(math.proposeSlot('2026-11-12', 24 * 60)).toBeNull();
    expect(math.proposeSlot('2026-11-12', -1)).toBeNull();
    expect(math.proposeSlot('2026-02-31', 60)).toBeNull();
    expect(math.proposeDay('nope')).toBeNull();
    expect(math.parseTime('07:05')).toBe(425);
    expect(math.parseTime('24:00')).toBeNull();
  });
});

/* ───────────── Occurrences, categories, highlight ───────────── */

const SERIES = `format: ${FORMAT_VERSION}
plan:
  title: Routine
  start: "2026-11-01"
lines:
  - id: HEALTH
    name: Health
    priority: high
    steps:
      - id: SWIM
        title: Swim
        recurrence:
          every: 1 w
          on: [tue]
          from: "2026-11-03 08:00"
          zone: America/Santiago
          duration: 45 min
          exceptions:
            - { original: "2027-02-09 08:00", moved_to: "2027-02-11 19:00" }
            - { original: "2027-02-16 08:00", cancelled: true }
            - { original: "2027-03-02 08:00", moved_to: "2027-02-27 10:00" }
      - { id: CONTROL, title: Medical check, date: "2026-11-11 09:00" }
`;

describe('occurrences of a series in the calendar (REQ_RECURRENCE_CALENDAR)', () => {
  it('a future month with no other events: every occurrence on its local date, a moved one once, a cancelled one gone, one moved in from March', () => {
    const { plan } = load(SERIES);
    const ev = evaluatePlan(plan, {}, NOW);
    const r = math.visibleRange('month', new Date(2027, 1, 1), 1);
    const d = data.buildCalendarData({ plan, ev, from: r.from, to: r.to, summary: 'full', decideLabel });
    const occ = d.entries.filter((e) => e.occurrence).filter((e) => e.date.date.getMonth() === 1);
    const local = (e: (typeof occ)[number]) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(e.date.date).replace(' ', 'T');
    expect(occ.map(local)).toEqual(['2027-02-02T08:00', '2027-02-11T19:00', '2027-02-23T08:00', '2027-02-27T10:00']);
    // Keys keep the original start (results and reminders stay linked)
    expect(occ.map((e) => e.occurrence)).toEqual(['2027-02-02T08:00', '2027-02-09T08:00', '2027-02-23T08:00', '2027-03-02T08:00']);
    // The series is drawn through its occurrences only (no duplicate entry of its own first date)
    expect(d.entries.filter((e) => e.node === 'SWIM' && !e.occurrence)).toEqual([]);
    expect(new Set(d.entries.map((e) => e.key)).size).toBe(d.entries.length);
  });

  it('each occurrence has its own category (its own result), and the step is opened with its uid and occurrence', () => {
    const { plan } = load(SERIES);
    const state: Record<string, NodeRecord> = applyOps({}, [{ nodeId: 'SWIM', action: 'occurrence', patch: { occurrences: { '2026-11-03T08:00': { status: 'done', at: '2026-11-03T09:00:00.000Z' } } } }], NOW.toISOString());
    const ev = evaluatePlan(plan, state, NOW);
    const r = math.visibleRange('month', new Date(2026, 10, 1), 1);
    const d = data.buildCalendarData({ plan, ev, from: r.from, to: r.to, summary: 'full', decideLabel });
    const done = d.entries.find((e) => e.occurrence === '2026-11-03T08:00')!;
    const next = d.entries.find((e) => e.occurrence === '2026-11-10T08:00')!;
    expect(d.category.get(done.key)).toBe('done');
    expect(d.category.get(next.key)).not.toBe('done');
    expect(data.eventTarget(plan, next.key, next.node, d.decisions)).toEqual({ uid: plan.nodes['SWIM']!.uid, occurrence: '2026-11-10T08:00' });
    // Counters by category for the filter chips
    const counts = data.countCategories(
      d.entries.map((e) => ({ key: e.key }) as never),
      d.category,
    );
    expect(counts.done).toBe(1);
  });

  it('highlight by priority with core’s predicate: a high-priority event 48 h before its start, inclusive, never once done', () => {
    const { plan } = load(SERIES);
    const r = { from: new Date(2026, 10, 1), to: new Date(2026, 11, 1) };
    const at = (iso: string) => data.buildCalendarData({ plan, ev: evaluatePlan(plan, {}, new Date(iso)), ...r, summary: 'full', decideLabel });
    const key = 'CONTROL.date';
    expect(at('2026-11-09T08:59:59').highlighted.has(key)).toBe(false);
    expect(at('2026-11-09T09:00:00').highlighted.has(key)).toBe(true);
    expect(at('2026-11-11T09:00:00').highlighted.has(key)).toBe(true);
    const done = applyOps({}, [{ nodeId: 'CONTROL', action: 'check', patch: { checked: true } }], '2026-11-09T10:00:00.000Z');
    expect(data.buildCalendarData({ plan, ev: evaluatePlan(plan, done, new Date('2026-11-10T09:00:00')), ...r, summary: 'full', decideLabel }).highlighted.has(key)).toBe(false);
  });

  it('dates do not depend on the month of the server (now) nor on a connection: the cached plan alone gives a month two years ahead', () => {
    const { plan } = load(SERIES);
    const r = math.visibleRange('month', new Date(2028, 10, 1), 1);
    const fromNovember = data.buildCalendarData({ plan, ev: evaluatePlan(plan, {}, NOW), from: r.from, to: r.to, summary: 'full', decideLabel });
    const fromJune = data.buildCalendarData({ plan, ev: evaluatePlan(plan, {}, new Date('2027-06-15T12:00:00')), from: r.from, to: r.to, summary: 'full', decideLabel });
    const keys = (x: typeof fromNovember) => x.entries.filter((e) => e.occurrence).map((e) => e.key);
    expect(keys(fromNovember).length).toBeGreaterThanOrEqual(4);
    expect(keys(fromNovember)).toEqual(keys(fromJune));
    // A range far from every event is empty, never invented
    const empty = data.buildCalendarData({
      plan: load(SERIES.replace(/      - id: SWIM[\s\S]*?cancelled: true }\n.*\n/, '')).plan,
      ev: evaluatePlan(plan, {}, NOW),
      from: new Date(2031, 0, 1),
      to: new Date(2031, 1, 1),
      summary: 'full',
      decideLabel,
    });
    expect(empty.entries.filter((e) => e.date.date.getFullYear() === 2031)).toEqual([]);
  });
});

/* ───────────── Summary real ───────────── */

const CONVERGE = (decisionDate = '') => `format: ${FORMAT_VERSION}
plan:
  title: Supplier
  start: "2026-11-01"
lines:
  - id: L
    name: Line
    goal: E
    steps:
      - { id: A, title: Prepare, date: "2026-11-12" }
      - { id: DEC, title: Choose a supplier, type: decision, requires: A, options: [One, Two, Three]${decisionDate ? `, date: "${decisionDate}"` : ''} }
      - { id: B, title: Supplier one, requires: "DEC=«One»", date: "2026-11-14" }
      - { id: C, title: Supplier two, requires: "DEC=«Two»", date: "2026-11-15" }
      - { id: D, title: Supplier three, requires: "DEC=«Three»", date: "2026-11-16" }
      - { id: E, title: Hand in, requires: B or C or D, date: "2026-11-20" }
      - { id: FINISHED, title: Already done, date: "2026-11-09" }
`;

describe('Complete / Summary real with the convergence (REQ_CALENDAR_REAL, REQ_CALENDAR_CONVERGENCE)', () => {
  const range = { from: new Date(2026, 10, 1), to: new Date(2026, 11, 1) };

  it('A → {B, C, D} → E: A, an undated «Decide for E» (never at a fictitious time) and E; the possible branches and what is done stay out', () => {
    const { plan } = load(CONVERGE());
    const state = applyOps({}, [{ nodeId: 'FINISHED', action: 'check', patch: { checked: true } }], NOW.toISOString());
    const ev = evaluatePlan(plan, state, NOW);
    const full = data.buildCalendarData({ plan, ev, ...range, summary: 'full', decideLabel });
    expect(full.entries.map((e) => e.node)).toEqual(['FINISHED', 'A', 'B', 'C', 'D', 'E']);
    const real = data.buildCalendarData({ plan, ev, ...range, summary: 'real', decideLabel });
    expect(real.entries.map((e) => e.node)).toEqual(['A', 'E']);
    expect(real.undated).toEqual([expect.objectContaining({ decision: 'DEC', destination: 'E', date: null, options: ['One', 'Two', 'Three'] })]);
    expect(real.entries.some((e) => data.isDecisionKey(e.key))).toBe(false);
    // Activating «Decide for E» opens the decision
    const d = real.undated[0]!;
    expect(data.eventTarget(plan, d.key, null, real.decisions)).toEqual({ uid: plan.nodes['DEC']!.uid, occurrence: null });
  });

  it('with the decision’s own date: «Decide for E» is dated with it; once chosen, the chosen route shows and the others stay hidden', () => {
    const { plan } = load(CONVERGE('2026-11-13'));
    const ev = evaluatePlan(plan, {}, NOW);
    const real = data.buildCalendarData({ plan, ev, ...range, summary: 'real', decideLabel });
    const decide = real.entries.find((e) => data.isDecisionKey(e.key))!;
    expect(decide).toMatchObject({ label: 'Decide for Hand in', node: 'DEC' });
    expect(toISODate(decide.date.date)).toBe('2026-11-13');
    expect(real.undated).toEqual([]);
    expect(real.category.get(decide.key)).toBe('todo');
    // A done and «Two» chosen: the chosen route (C) and the common destination (E); B and D stay hidden
    const chosen = applyOps(
      {},
      [
        { nodeId: 'A', action: 'check', patch: { checked: true } },
        { nodeId: 'DEC', action: 'choose', patch: { choice: 'Two' } },
      ],
      NOW.toISOString(),
    );
    const after = data.buildCalendarData({ plan, ev: evaluatePlan(plan, chosen, NOW), ...range, summary: 'real', decideLabel });
    expect(after.entries.map((e) => e.node)).toEqual(['FINISHED', 'C', 'E']);
    expect(after.entries.some((e) => data.isDecisionKey(e.key))).toBe(false);
  });
});

/* «Create event» opens the common node editor (openCreateNode): its tests are in the editor's suites */

describe('the calendar keeps its place (REQ_CALENDAR_NODE: back from the diagram)', () => {
  it('view, day, picked day, Complete/Summary real, hidden categories and scroll come back as they were', () => {
    memory.resetCalendarMemory();
    const first = memory.readCalendarPlace(NOW, 'month');
    expect(first).toMatchObject({ view: 'month', summary: 'full', hidden: [], picked: '2026-11-10' });
    memory.saveCalendarPlace({ view: 'week', cursor: new Date(2027, 1, 3), picked: '2027-02-04', summary: 'real', hidden: ['done', 'cancelled'] });
    memory.rememberCalendarScroll('week', 612);
    // The calendar is unmounted (the person went to the diagram) and mounted again
    const back = memory.readCalendarPlace(NOW, 'month');
    expect(back.view).toBe('week');
    expect(toISODate(back.cursor)).toBe('2027-02-03');
    expect(back.picked).toBe('2027-02-04');
    expect(back.summary).toBe('real');
    expect(back.hidden).toEqual(['done', 'cancelled']);
    expect(memory.calendarScrollOf('week')).toBe(612);
    expect(memory.calendarScrollOf('list')).toBeUndefined();
  });

  it('the occurrence opened from the calendar is kept for the sheet of its step only', () => {
    const seen: number[] = [];
    const off = memory.subscribeSelectedOccurrence(() => seen.push(1));
    memory.setSelectedOccurrence({ uid: 'u'.repeat(64), key: '2026-11-10T08:00' });
    expect(memory.getSelectedOccurrence('u'.repeat(64))).toBe('2026-11-10T08:00');
    expect(memory.getSelectedOccurrence('v'.repeat(64))).toBeNull();
    memory.setSelectedOccurrence(null);
    expect(memory.getSelectedOccurrence('u'.repeat(64))).toBeNull();
    off();
    expect(seen).toHaveLength(2);
  });
});
