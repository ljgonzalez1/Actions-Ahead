import { describe, expect, it } from 'vitest';
import { loadPlanText } from '../src/file/index.ts';
import { agendaMonth, agendaWeek, buildTimeline, dueNotifications, evaluatePlan, layoutDiagram, summarizeChanges, type CompiledPlan } from '../src/index.ts';
import { at, done, loadYaml, planWith } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

const U = (c: string) => c.repeat(64);
const NOW = at('2026-11-04T10:00:00');
/** Fake text measure: every character is this many px wide */
const CHAR_PX = 7;
const measure = (t: string) => t.length * CHAR_PX;
const MONDAY = 1;
const SUNDAY = 0;

const base = (extra = '') =>
  `format: ${FORMAT_VERSION}\nplan:\n  uid: "${U('p')}"\n  title: Plan\n  start: "2026-11-04"\nlines:\n  - uid: "${U('l')}"\n    id: A\n    name: Line A\n    goal: A2\n    steps:\n      - { uid: "${U('a')}", id: A1, title: One }\n      - { uid: "${U('b')}", id: A2, title: Two, requires: A1 }\n${extra}`;

describe('uid reconciliation (an upload over the current plan)', () => {
  const prev = loadPlanText(base()).definition!;
  const uidOf = (r: ReturnType<typeof loadPlanText>, key: string) => r.definition!.tasks.find((t) => t.id === key)!.uid;

  it('a step that lost its uid gets it back by its key', () => {
    const r = loadPlanText(base().replace(`uid: "${U('a')}", `, ''), { previous: prev });
    expect(uidOf(r, 'A1')).toBe(U('a'));
    expect(r.fixes.some((f) => f.value === U('a'))).toBe(true);
    expect(r.issues.some((i) => i.code === 'uid-recovered')).toBe(true);
  });

  it('a repeated uid: the element that had it keeps it', () => {
    const r = loadPlanText(base(`      - { uid: "${U('a')}", id: A3, title: Copy, requires: A2 }\n`), { previous: prev });
    expect(uidOf(r, 'A1')).toBe(U('a'));
    expect(uidOf(r, 'A3')).not.toBe(U('a'));
  });

  it('a slightly altered uid is restored', () => {
    const altered = `${U('a').slice(0, 62)}zz`;
    const r = loadPlanText(base().replace(`uid: "${U('a')}"`, `uid: "${altered}"`), { previous: prev });
    expect(uidOf(r, 'A1')).toBe(U('a'));
  });
});

describe('change summary', () => {
  it('creates, renames, connects and tells which progress is lost (as codes)', () => {
    const prev = loadPlanText(base()).definition!;
    const next = loadPlanText(
      base()
        .replace('title: Two, requires: A1', 'title: Two (new name), requires: "A1 and A0"')
        .replace(`      - { uid: "${U('a')}", id: A1, title: One }\n`, `      - { uid: "${U('a')}", id: A1, title: One }\n      - { uid: "${U('c')}", id: A0, title: New }\n`),
    ).definition!;
    const s = summarizeChanges(prev, next, {});
    expect(s.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'step-new', params: { title: 'New', line: 'Line A' } }),
        expect.objectContaining({ code: 'step-renamed', params: { from: 'Two', to: 'Two (new name)' } }),
        expect.objectContaining({ code: 'step-requires', params: { title: 'Two (new name)', ref: 'New' } }),
      ]),
    );
    const removed = loadPlanText(base().replace(`      - { uid: "${U('b')}", id: A2, title: Two, requires: A1 }\n`, '').replace('goal: A2', 'goal: A1')).definition!;
    const s2 = summarizeChanges(prev, removed, { [U('b')]: done() });
    expect(s2.lostProgress).toBe(1);
    expect(s2.counts.delete).toBe(1);
    expect(s2.items.some((i) => i.code === 'step-deleted-progress')).toBe(true);
  });

  it('reports tabs, priorities, progress written in the file and files that go with deleted steps', () => {
    const tabs = (list: string) => `tabs:\n${list}`;
    const withTabs = (t: string, extra = '') => base(extra).replace('lines:\n', `${t}lines:\n`);
    const prev = loadPlanText(withTabs(tabs(`  - { uid: "${U('t')}", id: HOUSE, name: House }\n  - { uid: "${U('u')}", id: VIAJE, name: Trip }\n`))).definition!;
    const next = loadPlanText(
      withTabs(tabs(`  - { uid: "${U('t')}", id: HOUSE, name: Home }\n  - { uid: "${U('v')}", id: HEALTH, name: Health }\n`))
        .replace('    name: Line A\n', '    name: Line A\n    priority: high\n    tabs: [HOUSE, HEALTH]\n')
        .replace(`id: A1, title: One }`, `id: A1, title: One, state: done }`)
        .replace(`      - { uid: "${U('b')}", id: A2, title: Two, requires: A1 }\n`, '')
        .replace('goal: A2', 'goal: A1'),
    ).definition!;
    const s = summarizeChanges(prev, next, {}, { [U('b')]: 2 });
    const byCode = (c: string) => s.items.filter((i) => i.code === c).map((i) => i.params);
    expect(byCode('tab-renamed')).toEqual([{ from: 'House', to: 'Home' }]);
    expect(byCode('tab-new')).toEqual([{ name: 'Health' }]);
    expect(byCode('tab-deleted')).toEqual([{ name: 'Trip' }]);
    expect(byCode('line-priority')).toEqual([{ name: 'Line A', from: 'normal', to: 'high' }]);
    expect(byCode('line-tabs')).toEqual([{ name: 'Line A', tabs: 'Health, Home' }]);
    expect(byCode('step-done')).toEqual([{ title: 'One' }]);
    expect(byCode('files-lost')).toEqual([{ title: 'Two', count: 2 }]);
    // Declaring it pending unchecks a step that was done
    const undone = loadPlanText(base().replace(`id: A1, title: One }`, `id: A1, title: One, state: pending }`)).definition!;
    expect(summarizeChanges(prev, undone, { [U('a')]: done() }).items.map((i) => i.code)).toContain('step-undone');
  });
});

describe('diagram', () => {
  const plan = loadYaml(
    planWith(
      '  - id: A\n    name: A\n    goal: A3\n    steps:\n      - { id: A1, title: "One with a rather long title" }\n      - { id: A2, title: Two }\n      - { id: A3, title: Three, requires: "A1 and A2" }\n' +
        '  - id: B\n    name: B\n    goal: B1\n    steps:\n      - { id: B1, title: "Depends on A", requires: A3 }\n',
    ),
  ).plan as CompiledPlan;
  const REM = 16;

  it('collapsing a line narrows it and shrinks its stations', () => {
    const open = layoutDiagram(plan, { rem: REM, measure });
    const closed = layoutDiagram(plan, { rem: REM, measure, lanes: { A: { collapse: 1, vanish: 0 } } });
    const colA = (l: typeof open) => l.columns.find((c) => c.lanes.includes('A'))!;
    expect(colA(closed).w).toBeLessThan(colA(open).w / 3);
    expect(closed.nodes['A1']!.w).toBeLessThan(open.nodes['A1']!.w / 4);
    expect(closed.height).toBeLessThan(open.height);
    // Connections are kept
    expect(closed.edges.some((e) => plan.edges[e.index]?.from === 'A3' && plan.edges[e.index]?.to === 'B1')).toBe(true);
  });

  it('an archived line is not drawn; what comes from it arrives as a stub', () => {
    const l = layoutDiagram(plan, { rem: REM, measure, hidden: new Set(['A']) });
    expect(l.nodes['A1']).toBeUndefined();
    expect(l.stubs.some((s) => plan.edges[s.index]?.to === 'B1')).toBe(true);
  });

  it('every track carries its length (no moving marks: static tracks)', () => {
    const l = layoutDiagram(plan, { rem: REM, measure });
    const toB1 = l.edges.find((e) => plan.edges[e.index]?.to === 'B1')!;
    expect(toB1.length).toBeGreaterThan(0);
    expect('flowStart' in toB1).toBe(false);
  });
});

describe('calendar and reminders', () => {
  const plan = loadYaml(
    planWith(
      '  - id: A\n    name: A\n    goal: TRIP\n    steps:\n      - { id: APPT, title: Appointment, date: "2026-11-06 15:00" }\n      - { id: TRIP, title: Trip, date: { from: "2026-11-27", to: "2026-12-02" }, requires: APPT }\n',
    ),
  ).plan as CompiledPlan;
  const NOVEMBER = 10;

  it('a month with bars for the ranges (also across weeks), for either first weekday', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    for (const weekStart of [MONDAY, SUNDAY]) {
      const m = agendaMonth(2026, NOVEMBER, buildTimeline(plan, ev), plan, ev, weekStart);
      expect(m.weeks[0]!.days[0]!.date.getDay()).toBe(weekStart);
      const bars = m.weeks.flatMap((w) => w.bars).filter((b) => b.event.node === 'TRIP');
      expect(bars.length).toBe(2);
      expect(bars[0]!.continuesAfter).toBe(true);
      const appt = m.weeks.flatMap((w) => w.days).find((d) => d.iso === '2026-11-06');
      expect(appt?.events.some((e) => e.node === 'APPT')).toBe(true);
    }
  });

  it('a week strip (phones)', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    const w = agendaWeek(at('2026-11-05T12:00:00'), buildTimeline(plan, ev), plan, ev, MONDAY);
    expect(w.days.map((d) => d.iso)[0]).toBe('2026-11-02');
    expect(w.days.find((d) => d.iso === '2026-11-06')?.events.map((e) => e.node)).toContain('APPT');
  });

  it('reminders 48, 24, 12, 6 and 3 hours before (as data: words come from the interface)', () => {
    const ev = evaluatePlan(plan, {}, NOW);
    const list = dueNotifications(plan, ev, at('2026-11-04T00:00:00'), at('2026-11-06T23:00:00')).filter((n) => n.nodeId === 'APPT' && n.field === 'date');
    expect(list.map((n) => n.offsetH)).toEqual([48, 24, 12, 6, 3]);
    expect(list[0]).toMatchObject({ step: 'Appointment', line: 'A', dateOnly: false });
  });
});

describe('decisions', () => {
  const dec = (next: string) =>
    planWith(
      `  - id: D\n    name: Decide\n    goal: D2\n    steps:\n      - { id: D1, type: decision, title: "With whom?", options: ["Ana", "Beto"] }\n      - { id: D2, title: Hire, requires: '${next}' }\n`,
    );

  it('when the next step accepts any option, no «option-unused»', () => {
    const r = loadYaml(dec('D1'));
    expect(r.plan).not.toBeNull();
    expect(r.issues.filter((i) => i.code === 'option-unused')).toHaveLength(0);
  });

  it('one warning for every option that leads nowhere', () => {
    const r = loadYaml(dec('D1="Ana"'));
    const w = r.issues.filter((i) => i.code === 'option-unused');
    expect(w).toHaveLength(1);
    expect(w[0]?.params).toMatchObject({ step: 'D1', option: 'Beto' });
  });
});
