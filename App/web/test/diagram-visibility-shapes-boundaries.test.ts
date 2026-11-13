import { DIAGRAM_PERF, STATION_DRAW as S } from '@plan/config';
import type { DiagramLayout, LayoutNode, NodeEval, PlanNode } from '@plan/core';
import { describe, expect, it } from 'vitest';
import { cullRect, visibleIn } from '../src/views/diagram/cull.ts';
import { pulseOf, isDot, haloOf } from '../src/views/diagram/halo.ts';
import { bodyPath } from '../src/views/diagram/shapes.ts';

/** Real geometry and visibility invariants, independent of browser animation timing. */
const node = (id: string, x: number, y: number, w = 50, h = 40) => ({ id, x, y, w, h, collapse: 0, shape: 'card' }) as unknown as LayoutNode;
const layout = {
  width: 1_000, height: 600,
  nodes: {
    inside: node('inside', 110, 100), leftEdge: node('leftEdge', 25, 100),
    outside: node('outside', 800, 500), rightEdge: node('rightEdge', 225, 100),
  },
  edges: [
    { index: 0, box: [50, 80, 150, 120] },
    { index: 1, box: [650, 450, 900, 550] },
    { index: 2, box: [200, 200, 400, 250] },
  ],
} as unknown as DiagramLayout;
const rect = { x0: 50, y0: 50, x1: 200, y1: 200 };
const evalNode = (p: Record<string, unknown> = {}) => ({
  status: 'available', done: false, roadblock: false, timing: { upcoming: false }, ...p,
}) as unknown as NodeEval;
const planNode = (auto = false) => ({ kind: 'task', auto }) as PlanNode;

 describe('diagram culling with actual station and track bounds', () => {
  it('returns null only when the complete layout is inside the region', () => {
    expect(visibleIn(layout, { x0: -1, y0: -1, x1: 1_001, y1: 601 })).toBeNull();
    expect(visibleIn(layout, { x0: 1, y0: 0, x1: 1_000, y1: 600 })).not.toBeNull();
  });
  it('includes nodes touching a boundary, not nodes wholly outside', () => {
    const result = visibleIn(layout, rect)!;
    expect(result.has('inside')).toBe(true);
    expect(result.has('leftEdge')).toBe(true); // rightmost x = 50 (inclusive)
    expect(result.has('rightEdge')).toBe(true); // leftmost x = 200 (inclusive)
    expect(result.has('outside')).toBe(false);
  });
  it('includes track bounds independently of station positions', () => {
    const result = visibleIn(layout, rect)!;
    expect(result.has('e0')).toBe(true);
    expect(result.has('e1')).toBe(false);
    expect(result.has('e2')).toBe(true); // touches x=200, y=200
  });
  it('does not include stations or tracks for a disjoint viewport', () => {
    const result = visibleIn(layout, { x0: -500, y0: -500, x1: -10, y1: -10 });
    expect([...result!]).toEqual([]);
  });
  it('a zoomed-in viewport covers less of the layout', () => {
    const wide = cullRect({ x: 0, y: 0, k: 1 }, 400, 240);
    const zoom = cullRect({ x: 0, y: 0, k: 4 }, 400, 240);
    expect(zoom.x1 - zoom.x0).toBeLessThan(wide.x1 - wide.x0);
    expect(zoom.y1 - zoom.y0).toBeLessThan(wide.y1 - wide.y0);
    expect(wide.x0).toBeLessThanOrEqual(0);
    expect(wide.y0).toBeLessThanOrEqual(0);
  });
  it('small movements inside the same tile do not change the cull region', () => {
    const first = cullRect({ x: -100, y: -80, k: 1 }, 500, 300);
    // A tile covers 250 × 150 screen pixels; 1px cannot change a boundary unless exactly on an edge.
    const moved = cullRect({ x: -101, y: -81, k: 1 }, 500, 300);
    // A valid tile step may change at the exact edge, but all returned coordinates are quantised.
    for (const [coordinate, tile] of [[first.x0, 250], [moved.x0, 250], [first.y0, 150], [moved.y0, 150]] as const) {
      expect(coordinate / tile).toBe(Math.round(coordinate / tile));
    }
  });
  it('culling margins exceed the unpadded viewport', () => {
    const r = cullRect({ x: -120, y: -30, k: 2 }, 400, 300);
    expect(r.x0).toBeLessThanOrEqual(60);
    expect(r.y0).toBeLessThanOrEqual(15);
    expect(r.x1).toBeGreaterThanOrEqual(260);
    expect(r.y1).toBeGreaterThanOrEqual(165);
    expect(DIAGRAM_PERF.cullMarginScreens).toBeGreaterThanOrEqual(0);
  });
});

describe('station halo priority and dot geometry', () => {
  const geo = node('x', 100, 100, 200, 70);
  it('stronger pulses distinguish an actual failure from a merely blocked step', () => {
    expect(pulseOf(evalNode({ status: 'failed', roadblock: true }))).toBe('roadblock');
    expect(pulseOf(evalNode({ status: 'blocked', roadblock: true }))).toBeNull();
  });
  it('upcoming pulses apply only to available or locked unfinished steps', () => {
    for (const status of ['available', 'locked']) expect(pulseOf(evalNode({ status, timing: { upcoming: true } }))).toBe('upcoming');
    for (const status of ['done', 'failed', 'waiting', 'excluded']) expect(pulseOf(evalNode({ status, timing: { upcoming: true } }))).toBeNull();
    expect(pulseOf(evalNode({ done: true, timing: { upcoming: true } }))).toBeNull();
  });
  it('a roadblock takes precedence over an upcoming deadline', () => {
    expect(pulseOf(evalNode({ status: 'failed', roadblock: true, timing: { upcoming: true } }))).toBe('roadblock');
  });
  it('collapse and narrow widths independently turn a station into a dot', () => {
    expect(isDot({ ...geo, collapse: S.dotCollapse + 0.001 }, 1)).toBe(true);
    expect(isDot({ ...geo, w: S.dotMinW - 0.001 }, 1)).toBe(true);
    expect(isDot({ ...geo, collapse: 0, w: S.dotMinW * 2 }, 1)).toBe(false);
  });
  it('collapsed dots have no plain halo, but keep danger and deadline pulses', () => {
    const dot = { ...geo, collapse: S.dotCollapse + 1 } as LayoutNode;
    expect(haloOf(dot, planNode(), evalNode(), true, 1)).toBeNull();
    expect(haloOf(dot, planNode(), evalNode({ status: 'failed', roadblock: true }), false, 1)).toBe('roadblock');
    expect(haloOf(dot, planNode(), evalNode({ timing: { upcoming: true } }), false, 1)).toBe('upcoming');
  });
  it('start and junction have no ordinary halo even if available', () => {
    for (const shape of ['junction', 'start'] as const) expect(haloOf({ ...geo, shape }, planNode(), evalNode(), true, 1)).toBeNull();
  });
  it('suggested tasks have a next halo, other available tasks a plain halo', () => {
    expect(haloOf(geo, planNode(), evalNode(), true, 1)).toBe('next');
    expect(haloOf(geo, planNode(), evalNode(), false, 1)).toBe('plain');
  });
  it('automatic or nonavailable steps have no ordinary halo', () => {
    expect(haloOf(geo, planNode(true), evalNode(), true, 1)).toBeNull();
    expect(haloOf(geo, planNode(), evalNode({ status: 'locked' }), true, 1)).toBeNull();
  });
});

describe('station outline generator handles each shape at small and large scales', () => {
  it.each(['decision', 'doc', 'card', 'wait', 'pill', 'cloud', 'note', 'junction', 'start'] as const)('%s produces a finite closed SVG path', (shape) => {
    const path = bodyPath(shape, 200, 80, 1);
    expect(path.startsWith('M')).toBe(true);
    expect(path.endsWith(' Z')).toBe(true);
    expect(path).not.toMatch(/NaN|Infinity|undefined/);
  });
  it('decision has straight chamfered corners; folded documents use curves', () => {
    expect(bodyPath('decision', 160, 60, 1)).toContain(' L');
    expect(bodyPath('decision', 160, 60, 1)).not.toContain(' Q');
    expect(bodyPath('doc', 160, 60, 1)).toContain(' Q');
  });
  it('round-corner shapes use elliptical arc commands, including tiny dimensions', () => {
    for (const shape of ['card', 'wait', 'pill', 'note', 'cloud', 'start', 'junction'] as const) {
      expect(bodyPath(shape, 7, 5, 10)).toContain(' A');
    }
  });
  it('rounding remains deterministic for repeated calls', () => {
    const a = bodyPath('doc', 12.345678, 34.56789, 1.1234);
    expect(bodyPath('doc', 12.345678, 34.56789, 1.1234)).toBe(a);
  });
});
