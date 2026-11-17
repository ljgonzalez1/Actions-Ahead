import { CONTEXT_MENU, FORMAT_VERSION, LABEL_ZOOM, LONG_PRESS, RENDER_PHASES } from '@plan/config';
import { evaluatePlan, layoutDiagram, type CompiledPlan, type DiagramLayout } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDevicePrefsBackend } from '../src/app/devicePrefsAdapter.ts';
import { clearUndo, pushUndo, redoLast, undoLast, canUndoStep, UNDO_LIMIT } from '../src/app/undo.ts';
import { visibleIn } from '../src/views/diagram/cull.ts';
import { contextTargetAt, laneAtColumn, segmentDistance, stationAbove } from '../src/views/diagram/hitTest.ts';
import { canMoveLane, DEFAULT_LANE_ORDER, loadLaneOrder, moveLane, nameCollator, orderLanes, reconcileManual, saveLaneOrder } from '../src/views/diagram/laneOrder.ts';
import { LongPress } from '../src/views/diagram/longPress.ts';
import { filterNeighbours, foldText, neighboursOf } from '../src/views/diagram/neighbours.ts';
import { drawsEdges, LAST_PHASE, PhaseRunner, PHASES, stationDetail, type PhaseHost } from '../src/views/diagram/renderPhases.ts';
import { indexLayout, SpatialIndex, visibleWithIndex } from '../src/views/diagram/spatialIndex.ts';
import { syntheticPlanText } from './synthetic.ts';

const measure = (t: string) => t.length * 7;
const R = 16;

function compile(text: string): CompiledPlan {
  const r = loadPlanText(text, { now: new Date('2026-11-05T12:00:00Z') });
  if (!r.plan) throw new Error(r.issues.map((i) => `${i.code} ${JSON.stringify(i.params)}`).join('\n'));
  return r.plan;
}

/* ───────────── REQ_ORDER_CRITERIA, REQ_ORDER_ARROWS ───────────── */

describe('REQ_ORDER_CRITERIA · order of the lines', () => {
  const lane = (uid: string, name: string, priority: 'very_high' | 'high' | 'normal' | 'low', order: number) => ({ uid: uid.padEnd(64, 'x'), id: uid, name, priority, order, synthetic: false });
  const lanes = [
    lane('A', 'Health', 'normal', 0),
    lane('B', 'Éclair recipes', 'low', 1),
    lane('C', 'banking', 'high', 2),
    lane('D', 'Line 10', 'normal', 3),
    lane('E', 'Line 2', 'normal', 4),
    { ...lane('S', 'start', 'normal', -1), synthetic: true },
  ];
  const es = nameCollator('en-US');
  const ids = (uids: string[]) => uids.map((u) => u[0]);

  it('as in the plan (the start line is never a column)', () => {
    expect(ids(orderLanes(lanes, DEFAULT_LANE_ORDER, es))).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('by priority, the order of the schema, ties kept in the plan order (stable)', () => {
    expect(ids(orderLanes(lanes, { criterion: 'priority', manual: [] }, es))).toEqual(['C', 'A', 'D', 'E', 'B']);
  });

  it('by name with the collator of the language: accents and case folded, numbers in numeric order', () => {
    expect(ids(orderLanes(lanes, { criterion: 'name', manual: [] }, es))).toEqual(['C', 'B', 'A', 'E', 'D']);
  });

  it('manual: reconciled with lines added (at the end) and removed (dropped)', () => {
    const manual = ['E', 'GONE', 'A'].map((u) => u.padEnd(64, 'x'));
    expect(ids(orderLanes(lanes, { criterion: 'manual', manual }, es))).toEqual(['E', 'A', 'B', 'C', 'D']);
    expect(reconcileManual(['x', 'y', 'x'], ['y', 'z'])).toEqual(['y', 'z']);
  });

  it('the arrows move one place among the lines shown; the ends are disabled', () => {
    const order = ['a', 'b', 'c', 'd'];
    // Tab shows a, c, d: moving c left swaps it with a (b keeps its place among all the lines)
    expect(moveLane(order, ['a', 'c', 'd'], 'c', -1)).toEqual(['c', 'b', 'a', 'd']);
    expect(moveLane(order, ['a', 'c', 'd'], 'a', -1)).toBeNull();
    expect(moveLane(order, ['a', 'c', 'd'], 'd', 1)).toBeNull();
    expect(canMoveLane(['a', 'c', 'd'], 'a')).toEqual({ left: false, right: true });
    expect(canMoveLane(['a', 'c', 'd'], 'd')).toEqual({ left: true, right: false });
    expect(canMoveLane(['a'], 'a')).toEqual({ left: false, right: false });
  });

  it('is kept per device and plan; unreadable values fall back to the plan order', () => {
    const data = new Map<string, string>();
    setDevicePrefsBackend({ read: (k) => data.get(k) ?? null, write: (k, v) => void data.set(k, v), remove: (k) => void data.delete(k) });
    const p = 'p'.repeat(64);
    saveLaneOrder(p, { criterion: 'name', manual: ['a'.repeat(64), 'not-a-uid'] });
    expect(loadLaneOrder(p)).toEqual({ criterion: 'name', manual: ['a'.repeat(64)] });
    expect(loadLaneOrder('q'.repeat(64))).toEqual(DEFAULT_LANE_ORDER);
    data.set(`laneOrder:${p}`, '{"criterion":"chaos"}');
    expect(loadLaneOrder(p).criterion).toBe('plan');
  });

  it('a new order moves columns only: keys, stations and connections are the same', () => {
    const plan = compile(syntheticPlanText(60, { lines: 4 }));
    const a = layoutDiagram(plan, { rem: R, measure });
    const b = layoutDiagram(plan, { rem: R, measure, columnOrder: ['L3', 'L1'] });
    expect(Object.keys(b.nodes).sort()).toEqual(Object.keys(a.nodes).sort());
    expect(b.edges.map((e) => e.index).sort((x, y) => x - y)).toEqual(a.edges.map((e) => e.index).sort((x, y) => x - y));
    const colOf = (l: DiagramLayout, lane: string) => l.lanes.find((x) => x.id === lane)!.x;
    expect(colOf(b, 'L3')).toBeLessThan(colOf(b, 'L1'));
    expect(colOf(b, 'L1')).toBeLessThan(colOf(b, 'L0'));
    expect(colOf(a, 'L0')).toBeLessThan(colOf(a, 'L3'));
  });
});

/* ───────────── REQ_SCALE_RENDER: the spatial index ───────────── */

describe('REQ_SCALE_RENDER · spatial index for culling and hit tests', () => {
  let plan: CompiledPlan;
  let layout: DiagramLayout;
  beforeAll(() => {
    plan = compile(syntheticPlanText(1000, { lines: 20, crossEvery: 3 }));
    layout = layoutDiagram(plan, { rem: R, measure });
  });

  it('finds exactly what the plain scan finds, for many rectangles', () => {
    const index = indexLayout(layout);
    expect(index.size).toBe(Object.keys(layout.nodes).length + layout.edges.length);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 60; i++) {
      const x0 = rnd() * layout.width;
      const y0 = rnd() * layout.height;
      const r = { x0, y0, x1: x0 + rnd() * 2500, y1: y0 + rnd() * 1500 };
      const brute = visibleIn(layout, r);
      const fast = visibleWithIndex(layout, index, r);
      expect(fast === null ? null : [...fast].sort()).toEqual(brute === null ? null : [...brute].sort());
    }
    // The whole plan inside: everything is drawn (null)
    expect(visibleWithIndex(layout, index, { x0: -1, y0: -1, x1: layout.width + 1, y1: layout.height + 1 })).toBeNull();
  });

  it('keeps items that span huge areas apart and still finds them', () => {
    const idx = new SpatialIndex(
      [
        { key: 'small', x0: 10, y0: 10, x1: 20, y1: 20 },
        { key: 'wide', x0: -50_000, y0: 0, x1: 50_000, y1: 100 },
      ],
      100,
      16,
    );
    expect([...idx.query({ x0: 30_000, y0: 50, x1: 30_010, y1: 60 })]).toEqual(['wide']);
    expect([...idx.query({ x0: 0, y0: 0, x1: 30, y1: 30 })].sort()).toEqual(['small', 'wide']);
    expect(idx.near(15, 15, 1).has('small')).toBe(true);
    expect(idx.query({ x0: 0, y0: 500, x1: 10, y1: 510 }).size).toBe(0);
  });
});

/* ───────────── REQ_MENU_NODE, _LINEA, _FONDO: what is under the pointer ───────────── */

describe('REQ_MENU_* · hit test of the context menus', () => {
  let plan: CompiledPlan;
  let layout: DiagramLayout;
  beforeAll(() => {
    plan = compile(syntheticPlanText(24, { lines: 3, crossEvery: 2 }));
    layout = layoutDiagram(plan, { rem: R, measure });
  });

  it('a station wins (the DOM one first), then a track within the tolerance, then the space of a line, then the background', () => {
    const index = indexLayout(layout);
    const n = layout.nodes['L1_S2']!;
    expect(contextTargetAt(layout, index, n.x, n.y, 1, CONTEXT_MENU.edgeTolerancePx)).toEqual({ kind: 'node', id: 'L1_S2' });
    expect(contextTargetAt(layout, index, -999, -999, 1, CONTEXT_MENU.edgeTolerancePx, 'L0_S1')).toEqual({ kind: 'node', id: 'L0_S1' });
    // A point in the middle of the longest straight piece of a track: that track (or a station drawn over it)
    let best = { x: 0, y: 0, len: 0, index: -1 };
    for (const e of layout.edges) {
      if (e.kind === 'link') continue;
      for (let i = 0; i + 3 < e.pts.length; i += 2) {
        const len = Math.hypot((e.pts[i + 2] ?? 0) - (e.pts[i] ?? 0), (e.pts[i + 3] ?? 0) - (e.pts[i + 1] ?? 0));
        if (len > best.len) best = { x: ((e.pts[i] ?? 0) + (e.pts[i + 2] ?? 0)) / 2, y: ((e.pts[i + 1] ?? 0) + (e.pts[i + 3] ?? 0)) / 2, len, index: e.index };
      }
    }
    expect(best.index).toBeGreaterThanOrEqual(0);
    const onTrack = contextTargetAt(layout, index, best.x, best.y, 1, CONTEXT_MENU.edgeTolerancePx);
    expect(['edge', 'node']).toContain(onTrack.kind);
    if (onTrack.kind === 'edge') expect(layout.edges.some((x) => x.index === onTrack.index)).toBe(true);
    // Far from everything inside a column: its line; outside the columns: the background
    const lane = layout.lanes.find((l) => l.id === 'L2')!;
    const inLane = contextTargetAt(layout, index, lane.x + 2, lane.y + lane.h - 2, 1, 2);
    expect(['lane', 'edge', 'node']).toContain(inLane.kind);
    expect(contextTargetAt(layout, index, layout.width + 500, layout.height + 500, 1, CONTEXT_MENU.edgeTolerancePx)).toEqual({ kind: 'background' });
    expect(laneAtColumn(layout, lane.x + 1)).toBe('L2');
    expect(laneAtColumn(layout, layout.width + 100)).toBeNull();
  });

  it('the tolerance is in screen pixels: zoomed out it covers more of the diagram', () => {
    expect(segmentDistance(5, 5, 0, 0, 10, 0)).toBe(5);
    expect(segmentDistance(-3, 4, 0, 0, 10, 0)).toBe(5);
    const e = layout.edges.find((x) => x.kind !== 'link' && x.pts.length >= 4 && (x.pts[0] ?? 0) === (x.pts[2] ?? 0) && Math.abs((x.pts[3] ?? 0) - (x.pts[1] ?? 0)) > 30)!;
    if (!e) return;
    const x = (e.pts[0] ?? 0) + 20;
    const y = ((e.pts[1] ?? 0) + (e.pts[3] ?? 0)) / 2;
    const near = (k: number) => contextTargetAt(layout, null, x, y, k, 9);
    // 20 px away: not on the track at zoom 1 (9 px), on it at zoom 0.3 (30 px of diagram)
    expect(near(1).kind === 'edge' && near(1).kind).not.toBe('edge');
    expect(['edge', 'node']).toContain(near(0.3).kind);
  });

  it('the step above the pointer in a line is proposed as the requirement of a node created there', () => {
    const lane = layout.lanes.find((l) => l.id === 'L0')!;
    const below = layout.nodes['L0_S3']!;
    expect(stationAbove(layout, 'L0', below.y + 5)).toBe('L0_S3');
    expect(stationAbove(layout, 'L0', lane.y)).toBeNull();
  });
  it('a station folded away in a group is never the target, nor the step above, nor a track that only joins folded ones', () => {
    const index = indexLayout(layout);
    const n = layout.nodes['L1_S2']!;
    const folded = new Set(['L1_S2']);
    // Not the station any more (the pointer is over the box of its folded group)
    expect(contextTargetAt(layout, index, n.x, n.y, 1, CONTEXT_MENU.edgeTolerancePx, 'L1_S2', folded)).not.toEqual({ kind: 'node', id: 'L1_S2' });
    const below = layout.nodes['L0_S3']!;
    expect(stationAbove(layout, 'L0', below.y + 5, new Set(['L0_S3']))).not.toBe('L0_S3');
    // A track between two folded stations is not offered either
    const e = layout.edges.find((x) => x.kind !== 'link' && x.pts.length >= 4)!;
    const ends = Object.values(layout.nodes).filter((s) => [e.from, e.to].some((p) => Math.abs(p.x - s.x) <= s.w / 2 + 1 && Math.abs(p.y - s.y) <= s.h / 2 + 1));
    const both = new Set(ends.map((s) => s.id));
    const mid = { x: ((e.pts[0] ?? 0) + (e.pts[2] ?? 0)) / 2, y: ((e.pts[1] ?? 0) + (e.pts[3] ?? 0)) / 2 };
    const hit = contextTargetAt(layout, index, mid.x, mid.y, 1, CONTEXT_MENU.edgeTolerancePx, null, both);
    expect(hit.kind === 'edge' && hit.index === e.index).toBe(false);
  });
});

/* ───────────── REQ_MENU_LONG_PRESS ───────────── */

describe('REQ_MENU_LONG_PRESS · long press', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const touch = (id: number, x: number, y: number) => ({ pointerId: id, pointerType: 'touch', clientX: x, clientY: y });
  const make = () => {
    const opened: Array<[number, number]> = [];
    let t = 0;
    const lp = new LongPress({ ...LONG_PRESS, onPress: (x, y) => opened.push([x, y]), now: () => t });
    return { lp, opened, at: (ms: number) => (t = ms) };
  };

  it('a still finger opens the menu once, at the place first touched', () => {
    const { lp, opened } = make();
    lp.down(touch(1, 100, 200));
    lp.move(touch(1, 104, 203));
    vi.advanceTimersByTime(LONG_PRESS.delayMs);
    expect(opened).toEqual([[100, 200]]);
    vi.advanceTimersByTime(LONG_PRESS.delayMs * 3);
    expect(lp.fired).toBe(1);
  });

  it('lifting early, moving beyond the tolerance, a second finger or a cancelled pointer: no menu', () => {
    const cases: Array<(lp: LongPress) => void> = [(lp) => lp.up(touch(1, 100, 200)), (lp) => lp.move(touch(1, 100 + LONG_PRESS.tolerancePx + 1, 200)), (lp) => lp.down(touch(2, 300, 200)), (lp) => lp.up({ ...touch(1, 100, 200) })];
    for (const act of cases) {
      const { lp, opened } = make();
      lp.down(touch(1, 100, 200));
      vi.advanceTimersByTime(LONG_PRESS.delayMs / 2);
      act(lp);
      vi.advanceTimersByTime(LONG_PRESS.delayMs * 2);
      expect(opened).toEqual([]);
    }
  });

  it('a mouse or a pen uses the right click, never a long press', () => {
    const { lp, opened } = make();
    lp.down({ pointerId: 1, pointerType: 'mouse', clientX: 1, clientY: 1 });
    vi.advanceTimersByTime(LONG_PRESS.delayMs * 2);
    expect(opened).toEqual([]);
  });

  it('after opening, the browser contextmenu and the tap of the release are swallowed (no double opening)', () => {
    const { lp, at } = make();
    at(0);
    lp.down(touch(1, 10, 10));
    at(LONG_PRESS.delayMs);
    vi.advanceTimersByTime(LONG_PRESS.delayMs);
    expect(lp.swallows()).toBe(true);
    lp.consume();
    expect(lp.swallows()).toBe(false);
    lp.down(touch(1, 10, 10));
    at(LONG_PRESS.delayMs * 2);
    vi.advanceTimersByTime(LONG_PRESS.delayMs);
    at(LONG_PRESS.delayMs * 2 + LONG_PRESS.swallowMs + 1);
    expect(lp.swallows()).toBe(false);
  });
});

/* ───────────── REQ_RENDER_PHASES ───────────── */

describe('REQ_RENDER_PHASES · drawing in stages', () => {
  function host() {
    const queue: Array<() => void> = [];
    const marks: string[] = [];
    const measures: string[] = [];
    const h: PhaseHost = {
      schedule: (fn) => {
        queue.push(fn);
        return fn;
      },
      cancel: (id) => {
        const i = queue.indexOf(id as () => void);
        if (i >= 0) queue.splice(i, 1);
      },
      mark: (n) => marks.push(n),
      measure: (n) => measures.push(n),
    };
    const flush = (n = Infinity) => {
      for (let i = 0; i < n && queue.length; i++) queue.shift()?.();
    };
    return { h, flush, marks, measures, pending: () => queue.length };
  }

  it('goes through the stages in the order of the spec, yielding between them, and measures them', () => {
    const t = host();
    const seen: number[] = [];
    const r = new PhaseRunner(t.h, (p) => seen.push(p));
    r.start('plan|', true);
    expect(seen).toEqual([0]);
    t.flush();
    expect(seen).toEqual(PHASES.map((_, i) => i));
    expect(PHASES).toEqual(['lanes', 'groups', 'boxes', 'edges', 'titles', 'texts', 'thumbs']);
    expect(RENDER_PHASES.order).toEqual(PHASES);
    expect(t.measures).toEqual(expect.arrayContaining(['ap:render:lanes', 'ap:render:boxes', 'ap:render:usable', 'ap:render:total']));
    expect(r.done).toBe(true);
  });

  it('a new tab cancels the stale work and starts again; the same view (a live change) does not restart', () => {
    const t = host();
    const r = new PhaseRunner(t.h, () => undefined);
    r.start('plan|', true);
    t.flush(2);
    r.start('plan|', true);
    expect(r.current).toBe(2);
    r.start('plan|tab2', true);
    expect(r.current).toBe(0);
    expect(t.pending()).toBe(1);
    t.flush();
    expect(r.log.filter((x) => x.key === 'plan|tab2').map((x) => x.phase)).toEqual([...PHASES]);
  });

  it('waits for a stage whose data is not ready, and goes on when it arrives', () => {
    const t = host();
    let thumbsReady = false;
    const r = new PhaseRunner(
      t.h,
      () => undefined,
      (p) => p !== 'thumbs' || thumbsReady,
    );
    r.start('k', true);
    t.flush();
    expect(PHASES[r.current]).toBe('texts');
    thumbsReady = true;
    r.poke();
    t.flush();
    expect(r.done).toBe(true);
  });

  it('small plans and the picture are drawn at once; finish() draws everything now', () => {
    const t = host();
    const r = new PhaseRunner(t.h, () => undefined);
    r.start('small', false);
    expect(r.current).toBe(LAST_PHASE);
    r.start('big', true);
    r.finish();
    expect(r.current).toBe(LAST_PHASE);
    expect(t.pending()).toBe(0);
  });

  it('what each stage draws', () => {
    expect(stationDetail(0)).toBeNull();
    expect(stationDetail(PHASES.indexOf('boxes'))).toBe('box');
    expect(drawsEdges(PHASES.indexOf('boxes'))).toBe(false);
    expect(drawsEdges(PHASES.indexOf('edges'))).toBe(true);
    expect(stationDetail(PHASES.indexOf('titles'))).toBe('title');
    expect(stationDetail(PHASES.indexOf('texts'))).toBe('text');
    expect(stationDetail(LAST_PHASE)).toBe('full');
  });
});

/* ───────────── REQ_GRAPH_NEIGHBORS ───────────── */

describe('REQ_GRAPH_NEIGHBORS · requirements and successors of a step', () => {
  it('a step with 100 requirements and 50 successors lists all of them, in the order of the plan', () => {
    const plan = compile(syntheticPlanText(20, { lines: 2, hub: { requires: 100, successors: 50 } }));
    const ev = evaluatePlan(plan, {}, new Date('2026-11-05T12:00:00Z'));
    const t0 = performance.now();
    const n = neighboursOf({ plan, ev, tabs: [], lineTabs: {}, outside: null }, 'HUB');
    const ms = performance.now() - t0;
    expect(n.requires).toHaveLength(100);
    expect(n.successors).toHaveLength(50);
    expect(n.requires[0]).toMatchObject({ title: 'Requirement 0', lineName: 'Centre', kind: 'flow', outside: false, tab: null });
    expect(new Set(n.successors.map((x) => x.uid)).size).toBe(50);
    // The filter folds accents and case, and finds by line too
    expect(filterNeighbours(n.requires, 'requirement 99')).toHaveLength(1);
    // «4» anywhere in the title: 4, 14, 24, 34 and 40–49
    expect(filterNeighbours(n.successors, 'NEXT 4')).toHaveLength(14);
    expect(filterNeighbours(n.successors, 'next centre 49').map((x) => x.id)).toEqual(['H_NEXT_49']);
    expect(filterNeighbours(n.successors, '')).toHaveLength(50);
    expect(ms).toBeLessThan(500);
  });

  it('says where a neighbour is when the open tab does not show its line, and handles loops and options', () => {
    const plan = compile(`format: ${FORMAT_VERSION}
plan:
  title: Test
  start: "2026-11-04"
lines:
  - id: A
    name: House
    steps:
      - { id: DEC, type: decision, title: Rent?, options: [Yes, No] }
      - { id: SIGNATURE, title: Sign, requires: 'DEC=«Yes»' }
  - id: B
    name: Bank
    steps:
      - { id: LOAN, title: Loan, requires: SIGNATURE }
      - { id: SAVINGS, title: Savings, suggested: [SIGNATURE] }
`);
    const tab = { uid: 't'.repeat(64), id: 'T', name: 'Finances', icon: null, color: null, position: 0 } as unknown as Parameters<typeof neighboursOf>[0]['tabs'][number];
    const laneB = plan.lanes.find((l) => l.id === 'B')!;
    const n = neighboursOf({ plan, ev: null, tabs: [tab], lineTabs: { [laneB.uid]: [tab.uid] }, outside: new Set(['B']) }, 'SIGNATURE');
    expect(n.requires).toEqual([expect.objectContaining({ id: 'DEC', option: 'Yes', outside: false })]);
    expect(n.successors.map((s) => [s.id, s.kind, s.tab, s.outside]).sort()).toEqual([
      ['LOAN', 'flow', 'Finances', true],
      ['SAVINGS', 'soft', 'Finances', true],
    ]);
    expect(foldText('Éclair NAÏVE')).toBe('eclair naive');
    // A step that is gone has no neighbours (and no error)
    expect(neighboursOf({ plan, ev: null, tabs: [], lineTabs: {}, outside: null }, 'GONE')).toEqual({ requires: [], successors: [] });
  });
});

/* ───────────── REQ_TOOLS: undo / redo with a revision check ───────────── */

describe('REQ_TOOLS · undo and redo', () => {
  beforeEach(() => clearUndo());

  it('undoes and redoes a reversible change while the plan is as it left it', async () => {
    let checked = true;
    pushUndo({
      label: 'completed A',
      steps: ['A'],
      conflict: () => (checked ? null : 'changed'),
      undo: async () => ((checked = false), true),
      redo: async () => ((checked = true), true),
      redoConflict: () => (checked ? 'changed' : null),
    });
    expect(canUndoStep('A')).toBe(true);
    expect(await undoLast()).toEqual({ ok: true, label: 'completed A' });
    expect(checked).toBe(false);
    expect(await redoLast()).toEqual({ ok: true, label: 'completed A' });
    expect(checked).toBe(true);
  });

  it('refuses to undo a change edited afterwards (another session): it is dropped, with the reason', async () => {
    const undo = vi.fn(async () => true);
    pushUndo({ label: 'inserted N', steps: ['B'], conflict: () => 'B was edited on another device', undo, redo: null });
    expect(await undoLast('B')).toEqual({ ok: false, reason: 'conflict', label: 'inserted N', detail: 'B was edited on another device' });
    expect(undo).not.toHaveBeenCalled();
    expect(await undoLast()).toEqual({ ok: false, reason: 'empty' });
  });

  it('a failed undo keeps the entry; the stack is bounded; the last change of a step can be undone from its menu', async () => {
    let ok = false;
    pushUndo({ label: 'x', steps: ['X'], conflict: () => null, undo: async () => ok, redo: null });
    expect(await undoLast()).toMatchObject({ ok: false, reason: 'failed' });
    ok = true;
    expect(await undoLast()).toMatchObject({ ok: true });
    for (let i = 0; i < UNDO_LIMIT + 5; i++) pushUndo({ label: `c${i}`, steps: [`S${i}`], conflict: () => null, undo: async () => true, redo: null });
    expect(canUndoStep('S0')).toBe(false);
    expect(await undoLast('S10')).toEqual({ ok: true, label: 'c10' });
    expect(canUndoStep('S10')).toBe(false);
  });
});

/* ───────────── REQ_TYPOGRAPHY_ZOOM ───────────── */

describe('REQ_TYPOGRAPHY_ZOOM · big titles zoomed out', () => {
  let farTitle: typeof import('../src/views/diagram/Station.tsx').farTitle;
  beforeAll(async () => {
    ({ farTitle } = await import('../src/views/diagram/Station.tsx'));
  });

  it('fill the box: one line when the title fits, two smaller lines otherwise, never wider than the box', () => {
    const w = 14 * R;
    const h = 4.5 * R;
    const one = farTitle('Pay', w, h, 0.75 * R, R)!;
    expect(one.lines).toEqual(['Pay']);
    expect(one.size).toBeLessThanOrEqual(LABEL_ZOOM.maxRem * R);
    const two = farTitle('Book an appointment to renew the identity card', w, h, 0.75 * R, R)!;
    expect(two.lines.length).toBeLessThanOrEqual(LABEL_ZOOM.bigTitleLines);
    expect(two.size).toBeLessThan(one.size + 1e-9);
    for (const l of two.lines) expect(l.length * two.size * 0.56).toBeLessThanOrEqual(w - 1.5 * R + 1);
    // Legible at the zoom the stations lose their content (lod-min): bigger than the label (13 px)
    expect(two.size * LABEL_ZOOM.bigTitleZoom).toBeGreaterThan(13 * LABEL_ZOOM.bigTitleZoom);
    expect(farTitle('   ', w, h, R, R)).toBeNull();
    expect(farTitle('Something', 4, 4, 1, R)).toBeNull();
  });

  it('keeps the appearance threshold apart from the sharpness: below hideTextZoom nothing is drawn', () => {
    expect(LABEL_ZOOM.hideTextZoom).toBeLessThan(LABEL_ZOOM.bigTitleZoom);
  });
});
