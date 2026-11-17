import { layoutDiagram, layoutGroupBoxes, listStepContainers, type CompiledPlan } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_SUBGOAL_VIEW (+ the QA cases of REQ_SUBGOAL_QA that concern the view): the boxes and sub-boxes
 * drawn in the diagram — one rectangle per run of a box's stations in a column, never covering a step
 * it does not contain, sub-boxes inside their parent, empty boxes not drawn — and the navigation by uid
 * that opens exactly the collapsed boxes that hide a step (third level of a collapsed box).
 */

vi.mock('../src/i18n/index.ts', () => ({ t: () => localeSync('en_US').m }));

let folds: typeof import('../src/views/diagram/groupFolds.ts');
let boxesUi: typeof import('../src/views/diagram/GroupBoxes.tsx');
let nav: typeof import('../src/app/navigate.ts');
let store: typeof import('../src/app/store.ts');
let planMod: typeof import('../src/app/plan.ts');

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] ??= globalThis;
  g['matchMedia'] ??= () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  g['document'] ??= { documentElement: {}, cookie: '', addEventListener: () => undefined, visibilityState: 'visible' };
  folds = await import('../src/views/diagram/groupFolds.ts');
  boxesUi = await import('../src/views/diagram/GroupBoxes.tsx');
  nav = await import('../src/app/navigate.ts');
  store = await import('../src/app/store.ts');
  planMod = await import('../src/app/plan.ts');
});

const TEXT = `format: ${FORMAT_VERSION}
plan:
  title: Moving
  start: "2026-11-01"
groups:
  - { id: BOX, name: Moving }
  - { id: SUB, name: Kitchen, parent: BOX }
  - { id: SUBSUB, name: Dishes, parent: SUB }
  - { id: VACIA, name: Empty }
lines:
  - id: L
    name: House
    steps:
      - { id: A, title: One, group: BOX }
      - { id: B, title: Two, group: SUB, requires: A }
      - { id: C, title: Three, group: SUBSUB, requires: B }
      - { id: OUTSIDE, title: Outside the box, requires: C }
      - { id: D, title: Four, group: BOX, requires: OUTSIDE }
  - id: M
    name: Bank
    steps:
      - { id: E, title: Five, group: SUBSUB }
`;

function compile(): CompiledPlan {
  const r = loadPlanText(TEXT, { now: new Date('2026-11-10T12:00:00') });
  if (!r.plan) throw new Error(r.issues.map((i) => i.code).join(', '));
  return r.plan;
}

const layoutOf = (plan: CompiledPlan) => layoutDiagram(plan, { rem: 16, measure: (t) => t.length * 7 });
const inside = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

describe('boxes and sub-boxes in the diagram (REQ_SUBGOAL_VIEW)', () => {
  it('one rectangle per run of stations in a column: a step of no box between two members splits it', () => {
    const plan = compile();
    const layout = layoutOf(plan);
    const boxes = layoutGroupBoxes(plan, layout);
    expect(boxes.map((b) => b.id)).toEqual(['BOX', 'SUB', 'SUBSUB']);
    const caja = boxes.find((b) => b.id === 'BOX')!;
    expect(caja.depth).toBe(0);
    expect(caja.inner).toBe(2);
    // OUTSIDE sits between C and D in line L: the box of BOX has two pieces there, and one in line M (E)
    const fuera = layout.nodes['OUTSIDE']!;
    for (const s of caja.segments) {
      const covers = fuera.x >= s.x && fuera.x <= s.x + s.w && fuera.y >= s.y && fuera.y <= s.y + s.h;
      expect(covers).toBe(false);
    }
    expect(caja.segments.length).toBe(3);
    expect(caja.steps.sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
    // Every member is inside one of its rectangles
    for (const id of caja.steps) {
      const n = layout.nodes[id]!;
      expect(caja.segments.some((s) => inside({ x: n.x - n.w / 2, y: n.y - n.h / 2, w: n.w, h: n.h }, s))).toBe(true);
    }
  });

  it('a sub-box is drawn inside its parent at every level; an empty box has no rectangle', () => {
    const plan = compile();
    const boxes = layoutGroupBoxes(plan, layoutOf(plan));
    const by = (id: string) => boxes.find((b) => b.id === id)!;
    for (const [child, parent] of [
      ['SUB', 'BOX'],
      ['SUBSUB', 'SUB'],
    ] as const)
      for (const s of by(child).segments) expect(by(parent).segments.some((p) => inside(s, p))).toBe(true);
    expect(by('SUBSUB').depth).toBe(2);
    expect(boxes.find((b) => b.id === 'VACIA')).toBeUndefined();
    expect(listStepContainers(plan, 'C')).toEqual(['SUBSUB', 'SUB', 'BOX']);
    expect(listStepContainers(plan, 'OUTSIDE')).toEqual([]);
  });

  it('a collapsed box hides its stations (and those of its sub-boxes); opening it shows them again', () => {
    const plan = compile();
    const boxes = layoutGroupBoxes(plan, layoutOf(plan));
    const sub = plan.groups!['SUB']!.uid;
    expect([...boxesUi.stationsInCollapsed(boxes, new Set([sub]))].sort()).toEqual(['B', 'C', 'E']);
    expect(boxesUi.stationsInCollapsed(boxes, new Set()).size).toBe(0);
  });
});

describe('navigation by uid opens the collapsed boxes that hide a step', () => {
  beforeEach(() => {
    folds.resetGroupFolds();
  });

  it('expandContainersOf opens exactly the collapsed ancestors and says which (nothing when none hides it)', () => {
    const plan = compile();
    const caja = plan.groups!['BOX']!.uid;
    const subsub = plan.groups!['SUBSUB']!.uid;
    folds.setGroupCollapsed(plan, caja, true);
    folds.setGroupCollapsed(plan, subsub, true);
    folds.setGroupCollapsed(plan, plan.groups!['VACIA']!.uid, true);
    expect(folds.isHiddenByGroup(plan, 'C', folds.collapsedGroups(plan))).toBe(true);
    const opened = folds.expandContainersOf(plan, plan.nodes['C']!.uid);
    expect(opened.sort()).toEqual([caja, subsub].sort());
    // An unrelated collapsed box stays collapsed
    expect([...folds.collapsedGroups(plan)]).toEqual([plan.groups!['VACIA']!.uid]);
    expect(folds.expandContainersOf(plan, plan.nodes['OUTSIDE']!.uid)).toEqual([]);
    expect(folds.expandContainersOf(plan, 'n'.repeat(64))).toEqual([]);
  });

  it('a step on the third level of a collapsed box, reached by navigateToUid (board, search, calendar): its boxes open before it is focused', () => {
    const r = loadPlanText(TEXT);
    store.update({ data: planMod.compile(r.document!, []), prefs: { ...store.getState().prefs, tab: null }, tabs: [], lineTabs: {}, lines: {}, share: null, device: { sidebarOpen: true, view: 'board' } });
    const plan = store.getState().data!.plan;
    const off = folds.installGroupExpander();
    const calls: string[] = [];
    const later: Array<() => void> = [];
    nav.setNavigateEffects({
      openTab: () => calls.push('tab'),
      expandLine: () => void calls.push('line'),
      setView: (v) => {
        calls.push(`view:${v}`);
        store.update((st) => ({ device: { ...st.device, view: v } }));
      },
      openNode: (id) => calls.push(`open:${id}`),
      openArchive: () => calls.push('archive'),
      notify: (msg) => calls.push(`notify:${msg}`),
      later: (fn) => void later.push(fn),
    });
    try {
      folds.setGroupCollapsed(plan, plan.groups!['BOX']!.uid, true);
      folds.setGroupCollapsed(plan, plan.groups!['SUB']!.uid, true);
      const res = nav.navigateToUid(plan.nodes['C']!.uid);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.expanded.sort()).toEqual([plan.groups!['BOX']!.uid, plan.groups!['SUB']!.uid].sort());
      expect(folds.collapsedGroups(plan).size).toBe(0);
      // The focus waits for the boxes to open (and for the diagram view)
      expect(calls).toEqual(['view:diagram']);
      later.forEach((fn) => fn());
      expect(calls).toEqual(['view:diagram', 'open:C']);
      // «Back» returns to the board it came from
      expect(nav.navigateBack()).toBe(true);
      expect(calls.at(-1)).toBe('view:board');
    } finally {
      off();
      nav.setNavigateEffects(null);
      nav.clearNavigationHistory();
    }
  });
});
