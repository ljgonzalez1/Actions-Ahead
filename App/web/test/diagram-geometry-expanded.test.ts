import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiagramLayout, LayoutNode } from '@plan/core';
import { cullRect, visibleIn } from '../src/views/diagram/cull.ts';
import { bodyPath } from '../src/views/diagram/shapes.ts';
import { animateLayout, newRegistry } from '../src/views/diagram/animate.ts';

function layout(nodes: Record<string, unknown> = {}, edges: unknown[] = []): DiagramLayout {
  return { width: 600, height: 400, rem: 16, nodes, edges, lanes: [], columns: [] } as unknown as DiagramLayout;
}
const station = (id: string, x: number, y: number, w = 20, h = 20) => ({ id, x, y, w, h, shape: 'pill' });

describe('diagram visibility', () => {
  it('uses tile-aligned rectangles under pan and zoom, with all four sides enclosing the screen', () => {
    for (const k of [0.5, 1, 2, 4]) {
      const view = { x: -75, y: 20, k };
      const r = cullRect(view, 320, 160);
      const tw = 160 / k;
      const th = 80 / k;
      for (const n of [r.x0 / tw, r.y0 / th, r.x1 / tw, r.y1 / th]) expect(n).toBeCloseTo(Math.round(n), 8);
      expect(r.x0).toBeLessThanOrEqual(-view.x / k);
      expect(r.x1).toBeGreaterThanOrEqual((320 - view.x) / k);
      expect(r.y0).toBeLessThanOrEqual(-view.y / k);
      expect(r.y1).toBeGreaterThanOrEqual((160 - view.y) / k);
    }
  });

  it('returns null for a viewport containing the complete graph (including boundaries)', () => {
    expect(visibleIn(layout({ a: station('a', 40, 40) }), { x0: 0, y0: 0, x1: 600, y1: 400 })).toBeNull();
  });

  it('keeps intersecting nodes and edge boxes, not distant elements', () => {
    const nodes = { inside: station('inside', 50, 50), touching: station('touching', 110, 50), outside: station('outside', 150, 50) };
    const edges = [
      { index: 3, box: [0, 25, 110, 40] },
      { index: 4, box: [110.1, 25, 150, 40] },
      { index: 5, box: [-20, 0, 0, 200] },
    ];
    const result = visibleIn(layout(nodes, edges), { x0: 0, y0: 0, x1: 100, y1: 100 });
    expect(result).toEqual(new Set(['inside', 'touching', 'e3', 'e5']));
  });

  it('handles empty graphs without false positive visibility', () => {
    expect(visibleIn(layout(), { x0: 100, y0: 100, x1: 200, y1: 200 })).toEqual(new Set());
  });
});

describe('station SVG paths', () => {
  it.each(['task', 'pill', 'cloud', 'note', 'junction', 'start', 'decision', 'doc'])(
    'produces a closed, finite outline for %s', (shape) => {
      const path = bodyPath(shape as LayoutNode['shape'], 120, 55, 16);
      expect(path.startsWith('M')).toBe(true);
      expect(path.endsWith('Z')).toBe(true);
      expect(path).not.toMatch(/NaN|Infinity|undefined/);
    },
  );
  it('uses the folded document and cut-corner decision outlines, and clamps narrow shapes', () => {
    expect(bodyPath('doc', 120, 55, 16)).toContain('Q');
    expect(bodyPath('decision', 120, 55, 16)).toContain('L');
    expect(bodyPath('junction', 8, 8, 16)).toContain('A');
    expect(bodyPath('note', 8, 8, 16)).not.toContain('NaN');
  });
});

describe('diagram movement', () => {
  afterEach(() => vi.unstubAllGlobals());

  function mockAnimation() {
    const callbacks: Array<(now: number) => void> = [];
    const canceled: number[] = [];
    vi.stubGlobal('performance', { now: () => 0 });
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => { callbacks.push(cb); return callbacks.length; });
    vi.stubGlobal('cancelAnimationFrame', (n: number) => { canceled.push(n); });
    const element = () => {
      const attrs = new Map<string, string>();
      const classes = new Set<string>();
      return {
        attrs, classes,
        style: { transform: '' },
        classList: { add: (s: string) => classes.add(s), remove: (s: string) => classes.delete(s) },
        setAttribute: (name: string, value: string) => attrs.set(name, value),
      };
    };
    return { callbacks, canceled, element };
  }

  it('transitions visible positions and widths, clears temporary classes and calls completion once', () => {
    const { callbacks, element } = mockAnimation();
    const reg = newRegistry();
    const root = element();
    const g = element();
    const body = element();
    reg.stations.set('n', g as unknown as SVGGElement);
    reg.bodies.set('n', body as unknown as SVGPathElement);
    const from = layout({ n: station('n', 50, 50, 30, 20) });
    const to = layout({ n: station('n', 150, 100, 40, 30) });
    const done = vi.fn();
    const cancel = animateLayout(reg, root as unknown as Element, from, to, { x0: 0, y0: 0, x1: 300, y1: 300 }, 100, done);
    expect(root.classes.has('is-animating')).toBe(true);
    expect(g.classes.has('morphing')).toBe(true);
    callbacks[0]!(50);
    expect(g.attrs.get('transform')).toMatch(/^translate\(/);
    expect(body.attrs.get('d')).toMatch(/^M/);
    callbacks[1]!(100);
    expect(g.attrs.get('transform')).toBe('translate(130.0 85.0)');
    expect(g.classes.has('morphing')).toBe(false);
    expect(root.classes.has('is-animating')).toBe(false);
    expect(done).toHaveBeenCalledTimes(1);
    cancel();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('stops early and invokes completion exactly once; offscreen objects are untouched', () => {
    const { callbacks, canceled, element } = mockAnimation();
    const reg = newRegistry();
    const moved = element();
    const root = element();
    reg.stations.set('out', moved as unknown as SVGGElement);
    const from = layout({ out: station('out', 400, 400) });
    const to = layout({ out: station('out', 500, 500) });
    const done = vi.fn();
    const cancel = animateLayout(reg, root as unknown as Element, from, to, { x0: 0, y0: 0, x1: 100, y1: 100 }, 250, done);
    cancel();
    callbacks[0]!(250);
    expect(canceled).toEqual([1]);
    expect(moved.attrs.size).toBe(0);
    expect(done).toHaveBeenCalledTimes(1);
    expect(root.classes.has('is-animating')).toBe(false);
  });

  it('interpolates track paths and line frames without remounting them', () => {
    const { callbacks, element } = mockAnimation();
    const reg = newRegistry();
    const path = element();
    const lane = element();
    const head = element();
    reg.tracks.set(7, [path as unknown as SVGPathElement]);
    reg.lanes.set('line', lane as unknown as SVGRectElement);
    reg.heads.set('line', head as unknown as SVGGElement);
    const from = layout({}, [{ index: 7, pts: [0, 0, 20, 20], box: [0, 0, 20, 20], d: 'M0,0L20,20' }]);
    const to = layout({}, [{ index: 7, pts: [0, 0, 40, 40], box: [0, 0, 40, 40], d: 'M0,0L40,40' }]);
    (from as unknown as { lanes: unknown[] }).lanes = [{ id: 'line', x: 0, y: 0, w: 40, h: 50 }];
    (to as unknown as { lanes: unknown[] }).lanes = [{ id: 'line', x: 20, y: 15, w: 100, h: 70 }];
    const done = vi.fn();
    animateLayout(reg, element() as unknown as Element, from, to, { x0: 0, y0: 0, x1: 200, y1: 200 }, 100, done);
    callbacks[0]!(100);
    expect(path.attrs.get('d')).toBeTruthy();
    expect(lane.attrs.get('width')).toBe('100.0');
    expect(lane.attrs.get('height')).toBe('70.0');
    expect(head.style.transform).toBe('');
    expect(done).toHaveBeenCalledTimes(1);
  });
});
