import { DIAGRAM_PERF, FLOW_FX, HALO_FX, ZOOM } from '@plan/config';
import { evaluatePlan, layoutDiagram, type CompiledPlan, type NodeRecord } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { cullRect, visibleIn } from '../src/views/diagram/cull.ts';
import { buildScene, cubicBezier, drawFx, flowMarks, fxModeOf, haloFrame, PathCache, type FlowItem, type FxColors, type FxContext, type FxFrame, type FxScene } from '../src/views/diagram/fx.ts';
import { FxLoop, type FxHost } from '../src/views/diagram/fxLoop.ts';
import { haloOf, pulseOf } from '../src/views/diagram/halo.ts';
import { stageCovers, stagePadOf, stageTransform } from '../src/views/diagram/usePanZoom.ts';

/**
 * APP_RUTAS_RENDIMIENTO, APP_DIAGRAMA_RENDIMIENTO: the canvas of effects (triangles along the
 * routes in progress, halos), its loop, the stages moved by the compositor, and culling. Covers the
 * canvas being there and not being there (the SVG draws the effects then).
 */

const R = 16;
const COLORS: FxColors = { flow: '#fff', plain: '#00f', next: '#00f', upcoming: '#fa0', roadblock: '#f00' };

/** A 2D context that only records what is asked of it */
function recorder() {
  const calls: string[] = [];
  const fills: Array<{ alpha: number; triangles: number }> = [];
  let triangles = 0;
  const ctx: FxContext<string> = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    setTransform: () => calls.push('setTransform'),
    clearRect: () => calls.push('clearRect'),
    beginPath: () => {
      triangles = 0;
    },
    moveTo: () => {
      triangles++;
    },
    lineTo: () => undefined,
    closePath: () => undefined,
    fill: () => {
      fills.push({ alpha: ctx.globalAlpha, triangles });
    },
    arc: () => calls.push('arc'),
    save: () => undefined,
    restore: () => undefined,
    translate: () => undefined,
    scale: () => undefined,
    stroke: (path?: string) => calls.push(path ? `stroke:${path}` : 'stroke'),
  } as FxContext<string>;
  return { ctx, calls, fills };
}

const flow = (pts: number[], start = 0, taken = false): FlowItem => {
  const cum = new Float64Array(pts.length / 2);
  for (let i = 1; i < cum.length; i++) cum[i] = (cum[i - 1] ?? 0) + Math.hypot((pts[2 * i] ?? 0) - (pts[2 * i - 2] ?? 0), (pts[2 * i + 1] ?? 0) - (pts[2 * i - 1] ?? 0));
  const xs = pts.filter((_, i) => i % 2 === 0);
  const ys = pts.filter((_, i) => i % 2 === 1);
  return { pts, cum, length: cum[cum.length - 1] ?? 0, start, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], taken };
};

const frame = (over: Partial<FxFrame> = {}): FxFrame => ({ view: { x: 0, y: 0, k: 1 }, width: 800, height: 600, dpr: 1, time: 0, motion: true, flows: true, halos: true, colors: COLORS, ...over });

describe('graphics available or not', () => {
  const env = (o: { ctx?: unknown; throws?: boolean; canvas?: boolean; path2d?: boolean; forced?: boolean }) => ({
    createCanvas: () =>
      o.canvas === false
        ? null
        : {
            getContext: () => {
              if (o.throws) throw new Error('blocked');
              return 'ctx' in o ? o.ctx : {};
            },
          },
    path2d: () => o.path2d ?? true,
    forcedColors: () => o.forced ?? false,
  });
  it('uses the canvas only when a 2D context and Path2D exist and colours are not forced', () => {
    expect(fxModeOf(env({}))).toBe('canvas');
    expect(fxModeOf(env({ ctx: null }))).toBe('svg');
    expect(fxModeOf(env({ throws: true }))).toBe('svg');
    expect(fxModeOf(env({ canvas: false }))).toBe('svg');
    expect(fxModeOf(env({ path2d: false }))).toBe('svg');
    expect(fxModeOf(env({ forced: true }))).toBe('svg');
    expect(
      fxModeOf({
        ...env({}),
        path2d: () => {
          throw new Error('no Path2D');
        },
      }),
    ).toBe('svg');
  });
});

describe('triangles along a route', () => {
  const P = FLOW_FX.periodRem * R;
  const half = (FLOW_FX.lengthRem * R) / 2;
  const marks = (it: FlowItem, t: number, motion = true) => {
    const out: number[] = [];
    const n = flowMarks(it, R, t, motion, out);
    return Array.from({ length: n }, (_, i) => ({ x: out[4 * i] ?? 0, y: out[4 * i + 1] ?? 0, ux: out[4 * i + 2] ?? 0, uy: out[4 * i + 3] ?? 0 }));
  };

  it('are one period apart, point along the route and never stick out of its ends', () => {
    const m = marks(flow([0, 0, 10 * P, 0]), 0, false);
    expect(m.length).toBeGreaterThanOrEqual(9);
    for (let i = 1; i < m.length; i++) expect((m[i]?.x ?? 0) - (m[i - 1]?.x ?? 0)).toBeCloseTo(P, 6);
    for (const p of m) {
      expect(p).toMatchObject({ y: 0, ux: 1, uy: 0 });
      expect(p.x).toBeGreaterThanOrEqual(half);
      expect(p.x).toBeLessThanOrEqual(10 * P - half);
    }
  });

  it('move one period every periodMs, forwards, and repeat', () => {
    const it0 = flow([0, 0, 10 * P, 0]);
    const a = marks(it0, 0);
    const b = marks(it0, FLOW_FX.periodMs / 4);
    const c = marks(it0, FLOW_FX.periodMs);
    // A quarter of the period later, each triangle is a quarter of a period further on
    const shift = ((b[1]?.x ?? 0) - (a[1]?.x ?? 0) + P) % P;
    expect(shift).toBeCloseTo(P / 4, 6);
    expect(c.map((p) => p.x.toFixed(6))).toEqual(a.map((p) => p.x.toFixed(6)));
    // Still under reduced motion
    expect(marks(it0, 777, false)).toEqual(marks(it0, 0, false));
  });

  it('continue from one route of a line to the next (its start in the pattern)', () => {
    const a = marks(flow([0, 0, 10 * P, 0], 0), 0, false);
    const b = marks(flow([0, 0, 10 * P, 0], P * 3.25), 0, false);
    expect(((((b[1]?.x ?? 0) - (a[1]?.x ?? 0)) % P) + P) % P).toBeCloseTo(P / 4, 6);
  });

  it('turn the corners of a route, skip repeated points and stop at the room left', () => {
    const m = marks(flow([0, 0, 4 * P, 0, 4 * P, 0, 4 * P, 6 * P]), 0, false);
    expect(m.some((p) => p.ux === 1 && p.uy === 0)).toBe(true);
    expect(m.some((p) => p.ux === 0 && p.uy === 1 && p.x === 4 * P)).toBe(true);
    expect(m.every((p) => Number.isFinite(p.ux) && Number.isFinite(p.uy))).toBe(true);
    const out: number[] = [];
    expect(flowMarks(flow([0, 0, 100 * P, 0]), R, 0, false, out, 3)).toBe(3);
    // A route shorter than a triangle, or of no length: none
    expect(marks(flow([0, 0, half, 0]), 0)).toEqual([]);
    expect(marks(flow([5, 5, 5, 5]), 0)).toEqual([]);
  });
});

describe('halos', () => {
  it('pulse as the CSS keyframes «halo»: strong and small at the start, gone at 70 %', () => {
    expect(haloFrame('plain', 0, true)).toEqual({ opacity: HALO_FX.peakOpacity, scale: 1 });
    const mid = haloFrame('plain', HALO_FX.plain.durationMs * 0.35, true);
    expect(mid?.opacity).toBeGreaterThan(0);
    expect(mid?.opacity).toBeLessThan(HALO_FX.peakOpacity);
    expect(mid?.scale).toBeGreaterThan(1);
    expect(mid?.scale).toBeLessThan(1 + HALO_FX.growth);
    expect(haloFrame('plain', HALO_FX.plain.durationMs * 0.8, true)).toBeNull();
    // The next period starts again; the stronger pulses are faster
    expect(haloFrame('plain', HALO_FX.plain.durationMs, true)).toEqual(haloFrame('plain', 0, true));
    expect(haloFrame('upcoming', HALO_FX.upcoming.durationMs * 0.8, true)).toBeNull();
    expect(haloFrame('upcoming', HALO_FX.upcoming.durationMs, true)).toEqual({ opacity: HALO_FX.peakOpacity, scale: 1 });
    expect(haloFrame('plain', HALO_FX.upcoming.durationMs, true)?.opacity).toBeLessThan(0.1);
    // Reduced motion: a still ring, as the CSS without animation
    expect(haloFrame('next', 1234, false)).toEqual({ opacity: HALO_FX.next.staticOpacity, scale: 1 });
  });

  it('ease with the same curve as the CSS (cubic-bezier)', () => {
    const e = cubicBezier(0.2, 0, 0, 1);
    expect(e(0)).toBe(0);
    expect(e(1)).toBe(1);
    // Brute force: the y of the point of the curve whose x is 0.3
    let best = { dx: Infinity, y: 0 };
    for (let i = 0; i <= 100_000; i++) {
      const t = i / 100_000;
      const x = 3 * 0.2 * t * (1 - t) ** 2 + t ** 3;
      const y = 3 * t * t * (1 - t) + t ** 3;
      if (Math.abs(x - 0.3) < best.dx) best = { dx: Math.abs(x - 0.3), y };
    }
    expect(e(0.3)).toBeCloseTo(best.y, 3);
    const linear = cubicBezier(0, 0, 1, 1);
    expect(linear(0.42)).toBeCloseTo(0.42, 4);
  });
});

describe('drawing a frame', () => {
  const scene: FxScene = {
    rem: R,
    flows: [flow([0, 100, 400, 100]), flow([0, 200, 400, 200], 0, true), flow([5000, 100, 5400, 100])],
    halos: [
      { x: 200, y: 300, w: 120, h: 40, kind: 'next', dot: false, d: 'M0 0H120V40H0Z' },
      { x: 300, y: 300, w: 12, h: 12, kind: 'upcoming', dot: true, d: '' },
      { x: 9000, y: 9000, w: 120, h: 40, kind: 'plain', dot: false, d: 'M0 0H120V40H0Z' },
    ],
  };

  it('fills all the triangles of one opacity at once, and leaves out what is off screen', () => {
    const r = recorder();
    const res = drawFx(r.ctx, scene, frame(), new PathCache((d) => d));
    expect(r.fills.map((f) => f.alpha)).toEqual([FLOW_FX.activeOpacity, FLOW_FX.takenOpacity]);
    expect(r.fills[0]?.triangles).toBeGreaterThan(10);
    expect(res.marks).toBe((r.fills[0]?.triangles ?? 0) + (r.fills[1]?.triangles ?? 0));
    // The route at x 5000 is off screen: no triangle of it
    expect(res.marks).toBeLessThan(2 * Math.ceil(400 / R));
    expect(res.halos).toBe(2);
    expect(r.calls).toContain('stroke:M0 0H120V40H0Z');
    expect(r.calls).toContain('arc');
    expect(res.animated).toBe(true);
  });

  it('draws nothing that moves when nothing is on screen, or when told not to', () => {
    const away = recorder();
    expect(drawFx(away.ctx, scene, frame({ view: { x: -20_000, y: -20_000, k: 1 } }), new PathCache((d) => d))).toMatchObject({ animated: false, marks: 0, halos: 0 });
    const none = recorder();
    expect(drawFx(none.ctx, scene, frame({ flows: false, halos: false }), new PathCache((d) => d))).toMatchObject({ animated: false, marks: 0 });
    expect(none.calls).toContain('clearRect');
    const still = recorder();
    const res = drawFx(still.ctx, scene, frame({ motion: false }), new PathCache((d) => d));
    expect(res.animated).toBe(false);
    expect(res.marks).toBeGreaterThan(0);
  });

  it('keeps each outline once, and never draws more triangles than the limit', () => {
    const paths = new PathCache((d) => d);
    drawFx(recorder().ctx, scene, frame(), paths);
    drawFx(recorder().ctx, scene, frame({ time: 500 }), paths);
    expect(paths.size).toBe(1);
    const long: FxScene = { rem: 0.01, flows: Array.from({ length: 20 }, (_, i) => flow([0, i, 700, i])), halos: [] };
    const res = drawFx(recorder().ctx, long, frame(), paths);
    expect(res.marks).toBe(FLOW_FX.maxMarks);
  });
});

describe('the loop of the effects', () => {
  function host() {
    let now = 0;
    let nextId = 1;
    const queue = new Map<number, (t: number) => void>();
    const r = recorder();
    const sizes: Array<[number, number]> = [];
    let cost = 0;
    const h: FxHost<string> = {
      ctx: {
        ...r.ctx,
        fill: () => {
          now += cost;
          r.ctx.fill();
        },
      } as FxContext<string>,
      makePath: (d) => d,
      resize: (w, hh) => sizes.push([w, hh]),
      frame: (cb) => {
        const id = nextId++;
        queue.set(id, cb);
        return id;
      },
      cancel: (id) => queue.delete(id),
      now: () => now,
    };
    /** Runs the frames of `ms` milliseconds at 60 Hz */
    const run = (ms: number) => {
      const end = now + ms;
      while (now < end) {
        now += 1000 / 60;
        const cbs = [...queue.values()];
        queue.clear();
        for (const cb of cbs) cb(now);
      }
    };
    return { h, run, sizes, pending: () => queue.size, setCost: (c: number) => (cost = c) };
  }
  const scene: FxScene = { rem: R, flows: [flow([0, 100, 400, 100])], halos: [] };
  const stage = { view: { x: 0, y: 0, k: 1 }, width: 800, height: 600, dpr: 2 };
  const state = { motion: true, colors: COLORS, morphing: false, hidden: false };

  it('draws a new view at once and moves at fxFps', () => {
    const t = host();
    const loop = new FxLoop(t.h, state);
    loop.setScene(scene);
    loop.setStage(stage);
    expect(loop.frames).toBe(1);
    expect(t.sizes).toEqual([[1600, 1200]]);
    t.run(1000);
    expect(loop.frames).toBeGreaterThanOrEqual(DIAGRAM_PERF.fxFps - 2);
    expect(loop.frames).toBeLessThanOrEqual(DIAGRAM_PERF.fxFps + 2);
    // The same size does not resize the canvas again
    loop.setStage({ ...stage, view: { x: 10, y: 0, k: 1 } });
    expect(t.sizes.length).toBe(1);
    loop.stop();
    expect(t.pending()).toBe(0);
  });

  it('goes at half rate when frames are costly', () => {
    const t = host();
    t.setCost(DIAGRAM_PERF.fxFrameBudgetMs * 3);
    const loop = new FxLoop(t.h, state);
    loop.setScene(scene);
    loop.setStage(stage);
    t.run(2000);
    const perSecond = loop.frames / 2;
    expect(perSecond).toBeLessThanOrEqual(DIAGRAM_PERF.fxFps / 2 + 3);
  });

  it('stops when nothing moves: reduced motion, nothing on screen, the layout moving, the page hidden', () => {
    for (const [patch, st] of [
      [{ motion: false }, stage],
      [{}, { ...stage, view: { x: -10_000, y: 0, k: 1 } }],
      [{ morphing: true }, stage],
    ] as const) {
      const t = host();
      const loop = new FxLoop(t.h, { ...state, ...patch });
      loop.setScene(scene);
      loop.setStage(st);
      expect(t.pending()).toBe(0);
    }
    const t = host();
    const loop = new FxLoop(t.h, { ...state, hidden: true });
    loop.setScene(scene);
    loop.setStage(stage);
    expect(loop.frames).toBe(0);
    loop.setState({ hidden: false });
    expect(loop.frames).toBe(1);
    expect(t.pending()).toBe(1);
  });

  it('draws no triangles zoomed out (as the SVG), halos still', () => {
    const t = host();
    const loop = new FxLoop(t.h, state);
    loop.setScene({ ...scene, halos: [{ x: 100, y: 100, w: 50, h: 20, kind: 'plain', dot: false, d: 'M0 0' }] });
    loop.setStage({ ...stage, view: { x: 0, y: 0, k: ZOOM.farLevel * 0.9 } });
    expect(loop.lastResult.marks).toBe(0);
    expect(loop.lastResult.halos).toBe(1);
  });
});

describe('stages moved by the compositor', () => {
  const W = 1000;
  const H = 600;
  const pad = stagePadOf(W, H);

  it('show the drawn layers exactly at the new view', () => {
    const c = { x: 50, y: -20, k: 0.8 };
    const v = { x: 130, y: 40, k: 1.0 };
    const { s, dx, dy } = stageTransform(v, c);
    // A point of the diagram drawn at c, moved by the stage, lands where v puts it
    const u = { x: 333, y: 444 };
    expect(s * (c.x + c.k * u.x) + dx).toBeCloseTo(v.x + v.k * u.x, 9);
    expect(s * (c.y + c.k * u.y) + dy).toBeCloseTo(v.y + v.k * u.y, 9);
  });

  it('are drawn again when the screen would show past their room, or zoomed too much', () => {
    const c = { x: 0, y: 0, k: 1 };
    expect(pad).toEqual({ x: Math.round(W * DIAGRAM_PERF.stagePad), y: Math.round(H * DIAGRAM_PERF.stagePad) });
    expect(stageCovers(c, c, W, H, pad, DIAGRAM_PERF.stageMaxScale)).toBe(true);
    expect(stageCovers({ ...c, x: pad.x - 1 }, c, W, H, pad, DIAGRAM_PERF.stageMaxScale)).toBe(true);
    expect(stageCovers({ ...c, x: pad.x + 5 }, c, W, H, pad, DIAGRAM_PERF.stageMaxScale)).toBe(false);
    expect(stageCovers({ ...c, y: -(pad.y + 5) }, c, W, H, pad, DIAGRAM_PERF.stageMaxScale)).toBe(false);
    // Zooming in around the middle stays covered until the limit of sharpness
    const zoomIn = (k: number) => ({ k, x: W / 2 - (W / 2) * k, y: H / 2 - (H / 2) * k });
    expect(stageCovers(zoomIn(1.5), c, W, H, pad, DIAGRAM_PERF.stageMaxScale)).toBe(true);
    expect(stageCovers(zoomIn(DIAGRAM_PERF.stageMaxScale * 1.05), c, W, H, pad, DIAGRAM_PERF.stageMaxScale)).toBe(false);
    // Zooming out uncovers the edges soon
    expect(stageCovers(zoomIn(0.9), c, W, H, pad, DIAGRAM_PERF.stageMaxScale)).toBe(true);
    expect(stageCovers(zoomIn(0.6), c, W, H, pad, DIAGRAM_PERF.stageMaxScale)).toBe(false);
  });
});

describe('the plan as effects, halos and culling', () => {
  const text = `format: 5
plan:
  title: Prueba
  start: "2026-11-04"
lines:
  - id: A
    name: Línea A
    steps:
      - { id: A1, title: Uno }
      - { id: A2, title: Dos, requires: A1 }
      - { id: A3, title: Tres, requires: A2 }
  - id: B
    name: Línea B
    steps:
      - { id: B1, title: Cuatro, auto: true }
      - { id: B2, title: Cinco, requires: B1 }
`;
  const plan = loadPlanText(text).plan as CompiledPlan;
  const doneRec: NodeRecord = { checked: true, choice: null, value: null, iteration: 0, doneAt: '2026-11-04T10:00:00.000Z', failedAck: null, updatedAt: '2026-11-04T10:00:00.000Z' };
  const now = new Date('2026-11-05T12:00:00Z');
  const ev = evaluatePlan(plan, { A1: doneRec }, now);
  const layout = layoutDiagram(plan, { rem: R, measure: (t: string) => t.length * 7 });

  it('flows on the routes taken and in progress, as the SVG draws them', () => {
    const scene = buildScene(layout, plan, ev);
    const statuses = scene.flows.map((f) => f.taken);
    const svgFlows = layout.edges.filter((e) => (ev.edges[e.index] === 'active' || ev.edges[e.index] === 'taken') && e.kind !== 'link' && !e.back);
    expect(scene.flows.length).toBe(svgFlows.length);
    expect(statuses).toContain(true);
    expect(statuses).toContain(false);
    for (const f of scene.flows) expect(f.length).toBeCloseTo(f.cum[f.cum.length - 1] ?? 0, 9);
  });

  it('halos where the SVG would draw them (available steps, not automatic ones; the suggested one is «next»)', () => {
    const scene = buildScene(layout, plan, ev);
    for (const [id, geo] of Object.entries(layout.nodes)) {
      const node = plan.nodes[id];
      const ne = ev.nodes[id];
      if (!node || !ne) continue;
      const k = haloOf(geo, node, ne, ev.suggested === id, layout.rem);
      expect(scene.halos.some((h) => h.x === geo.x && h.y === geo.y)).toBe(k !== null);
      if (ne.status === 'available' && !node.auto && geo.shape !== 'junction' && geo.shape !== 'start' && !pulseOf(ne)) expect(k).toBe(ev.suggested === id ? 'next' : 'plain');
      if (node.auto || geo.shape === 'start') expect(k === null || k === 'upcoming' || k === 'roadblock').toBe(true);
    }
    expect(scene.halos.length).toBeGreaterThan(0);
  });

  it('culling draws what is around the view, and everything when the view holds the whole plan', () => {
    expect(visibleIn(layout, { x0: -10, y0: -10, x1: layout.width + 10, y1: layout.height + 10 })).toBeNull();
    const someNode = Object.values(layout.nodes)[1];
    if (!someNode) throw new Error('no node');
    const v = visibleIn(layout, { x0: someNode.x - 1, y0: someNode.y - 1, x1: someNode.x + 1, y1: someNode.y + 1 });
    expect(v?.has(someNode.id)).toBe(true);
    expect(v?.size).toBeLessThan(Object.keys(layout.nodes).length + layout.edges.length);
    // Tiles: a small move does not change the part drawn
    const a = cullRect({ x: 0, y: 0, k: 1 }, 1000, 600);
    expect(cullRect({ x: -3, y: 2, k: 1 }, 1000, 600)).toEqual(a);
    expect(a.x1 - a.x0).toBeGreaterThanOrEqual(1000 * (1 + 2 * DIAGRAM_PERF.cullMarginScreens));
  });
});
