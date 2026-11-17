import { DIAGRAM_PERF, FORMAT_VERSION, HALO_FX, ZOOM } from '@plan/config';
import { evaluatePlan, layoutDiagram, type CompiledPlan, type NodeRecord } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { cullRect, visibleIn } from '../src/views/diagram/cull.ts';
import { buildScene, cubicBezier, drawFx, fxModeOf, haloFrame, PathCache, type FxColors, type FxContext, type FxFrame, type FxScene } from '../src/views/diagram/fx.ts';
import { FxLoop, type FxHost } from '../src/views/diagram/fxLoop.ts';
import { haloOf, pulseOf } from '../src/views/diagram/halo.ts';
import { stageCovers, stagePadOf, stageTransform } from '../src/views/diagram/usePanZoom.ts';

/**
 * REQ_ROUTES_PERFORMANCE, REQ_DIAGRAM_PERFORMANCE: the canvas of effects (the halos), its loop, the
 * stages moved by the compositor, and culling. Covers the canvas being there and not being there
 * (the SVG draws the halos then). the triangles that moved along the routes are gone (static
 * tracks, owner's request); these tests check that nothing of them is drawn any more.
 */

const R = 16;
const COLORS: FxColors = { plain: '#00f', next: '#00f', upcoming: '#fa0', roadblock: '#f00' };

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

const frame = (over: Partial<FxFrame> = {}): FxFrame => ({ view: { x: 0, y: 0, k: 1 }, width: 800, height: 600, dpr: 1, time: 0, motion: true, halos: true, colors: COLORS, ...over });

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
    halos: [
      { x: 200, y: 300, w: 120, h: 40, kind: 'next', dot: false, d: 'M0 0H120V40H0Z' },
      { x: 300, y: 300, w: 12, h: 12, kind: 'upcoming', dot: true, d: '' },
      { x: 9000, y: 9000, w: 120, h: 40, kind: 'plain', dot: false, d: 'M0 0H120V40H0Z' },
    ],
  };

  it('draws the halos on screen only, and never a moving mark on a track (static tracks)', () => {
    const r = recorder();
    const res = drawFx(r.ctx, scene, frame(), new PathCache((d) => d));
    expect(res.halos).toBe(2);
    expect(r.calls).toContain('stroke:M0 0H120V40H0Z');
    expect(r.calls).toContain('arc');
    expect(res.animated).toBe(true);
    // Nothing is filled: this canvas has no filled shapes
    expect(r.fills).toEqual([]);
    expect(Object.keys(res).sort()).toEqual(['animated', 'halos']);
  });

  it('draws nothing that moves when nothing is on screen, or when told not to', () => {
    const away = recorder();
    expect(drawFx(away.ctx, scene, frame({ view: { x: -20_000, y: -20_000, k: 1 } }), new PathCache((d) => d))).toMatchObject({ animated: false, halos: 0 });
    const none = recorder();
    expect(drawFx(none.ctx, scene, frame({ halos: false }), new PathCache((d) => d))).toMatchObject({ animated: false, halos: 0 });
    expect(none.calls).toContain('clearRect');
    const still = recorder();
    const res = drawFx(still.ctx, scene, frame({ motion: false }), new PathCache((d) => d));
    expect(res.animated).toBe(false);
    expect(res.halos).toBeGreaterThan(0);
  });

  it('keeps each outline once', () => {
    const paths = new PathCache((d) => d);
    drawFx(recorder().ctx, scene, frame(), paths);
    drawFx(recorder().ctx, scene, frame({ time: 500 }), paths);
    expect(paths.size).toBe(1);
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
        stroke: (path?: string) => {
          now += cost;
          r.ctx.stroke(path);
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
  const scene: FxScene = { rem: R, halos: [{ x: 100, y: 100, w: 50, h: 20, kind: 'plain', dot: false, d: 'M0 0H50V20H0Z' }] };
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

  it('draws the halos zoomed out too', () => {
    const t = host();
    const loop = new FxLoop(t.h, state);
    loop.setScene(scene);
    loop.setStage({ ...stage, view: { x: 0, y: 0, k: ZOOM.farLevel * 0.9 } });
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
  const text = `format: ${FORMAT_VERSION}
plan:
  title: Test
  start: "2026-11-04"
lines:
  - id: A
    name: Line A
    steps:
      - { id: A1, title: One }
      - { id: A2, title: Two, requires: A1 }
      - { id: A3, title: Three, requires: A2 }
  - id: B
    name: Line B
    steps:
      - { id: B1, title: Four, auto: true }
      - { id: B2, title: Five, requires: B1 }
`;
  const plan = loadPlanText(text).plan as CompiledPlan;
  const doneRec: NodeRecord = { checked: true, choice: null, value: null, iteration: 0, doneAt: '2026-11-04T10:00:00.000Z', failedAck: null, updatedAt: '2026-11-04T10:00:00.000Z' };
  const now = new Date('2026-11-05T12:00:00Z');
  const ev = evaluatePlan(plan, { A1: doneRec }, now);
  const layout = layoutDiagram(plan, { rem: R, measure: (t: string) => t.length * 7 });

  it(`the scene has halos only: routes taken and in progress have no moving marks (${FORMAT_VERSION}, static tracks)`, () => {
    const scene = buildScene(layout, plan, ev);
    expect(Object.keys(scene).sort()).toEqual(['halos', 'rem']);
    // There are routes in progress and taken in this plan: still nothing moves along them
    expect(layout.edges.some((e) => ev.edges[e.index] === 'active' || ev.edges[e.index] === 'taken')).toBe(true);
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
