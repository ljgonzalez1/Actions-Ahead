import { describe, expect, it, vi } from 'vitest';
import { HALO_FX } from '@plan/config';
import { cubicBezier, drawFx, flowMarks, fxModeOf, haloFrame, PathCache, type FxContext, type FxFrame, type FxScene } from '../src/views/diagram/fx.ts';
import { FxLoop } from '../src/views/diagram/fxLoop.ts';

const colors = { flow: 'green', plain: 'blue', next: 'purple', upcoming: 'orange', roadblock: 'red' };
const item = {
  pts: [0, 0, 400, 0], cum: new Float64Array([0, 400]), length: 400, start: 0,
  box: [0, 0, 400, 0] as [number, number, number, number], taken: false,
};
const scene: FxScene = {
  rem: 16,
  flows: [item],
  halos: [{ x: 30, y: 30, w: 40, h: 25, kind: 'plain', dot: false, d: 'M0 0H40V25Z' }],
};
const frame: FxFrame = {
  view: { x: 0, y: 0, k: 1 }, width: 500, height: 300, dpr: 1, time: 0,
  motion: true, flows: true, halos: true, colors,
};

function context() {
  const calls: string[] = [];
  const names = ['setTransform', 'clearRect', 'beginPath', 'moveTo', 'lineTo', 'closePath', 'fill', 'arc', 'save', 'restore', 'translate', 'scale', 'stroke'] as const;
  const output: Record<string, unknown> = { globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 0, lineJoin: '' };
  for (const name of names) output[name] = (...args: unknown[]) => { calls.push(`${name}:${args.length}`); };
  return { ctx: output as unknown as FxContext<string>, calls };
}

describe('canvas effect selection and numerical animation', () => {
  it('selects SVG for forced colours, unavailable APIs and exceptions', () => {
    expect(fxModeOf({ forcedColors: () => true, path2d: () => true, createCanvas: () => ({ getContext: () => ({}) }) })).toBe('svg');
    expect(fxModeOf({ forcedColors: () => false, path2d: () => false, createCanvas: () => null })).toBe('svg');
    expect(fxModeOf({ forcedColors: () => false, path2d: () => true, createCanvas: () => null })).toBe('svg');
    expect(fxModeOf({ forcedColors: () => { throw Error('blocked'); }, path2d: () => true, createCanvas: () => null })).toBe('svg');
  });

  it('uses canvas only if a usable 2D context and Path2D support are present', () => {
    expect(fxModeOf({ forcedColors: () => false, path2d: () => true, createCanvas: () => ({ getContext: () => ({ ok: true }) }) })).toBe('canvas');
  });

  it('caps flowing marks, never emits NaN, and is deterministic with motion disabled', () => {
    const moving: number[] = [];
    const still: number[] = [];
    const count = flowMarks(item, 16, 1000, true, moving, 2);
    expect(count).toBeLessThanOrEqual(2);
    expect(moving).toHaveLength(count * 4);
    expect(moving.every(Number.isFinite)).toBe(true);
    expect(flowMarks(item, 16, 0, false, still)).toBeGreaterThan(0);
    expect(flowMarks({ ...item, length: 0 }, 16, 0, true, [])).toBe(0);
  });

  it('clamps bezier endpoints and fades a halo only in its animated mode', () => {
    const curve = cubicBezier(0.25, 0.1, 0.25, 1);
    expect(curve(-5)).toBe(0);
    expect(curve(0)).toBe(0);
    expect(curve(1)).toBe(1);
    expect(curve(4)).toBe(1);
    expect(curve(0.4)).toBeGreaterThan(0);
    expect(curve(0.4)).toBeLessThan(1);
    expect(haloFrame('plain', 12345, false)).toMatchObject({ scale: 1 });
    expect(haloFrame('plain', 0, true)).not.toBeNull();
    expect(haloFrame('plain', HALO_FX.plain.durationMs * 0.98, true)).toBeNull();
  });

  it('reuses outline paths until the cache is explicitly cleared', () => {
    const make = vi.fn((d: string) => `compiled:${d}`);
    const cache = new PathCache(make);
    expect(cache.get('M1')).toBe('compiled:M1');
    expect(cache.get('M1')).toBe('compiled:M1');
    expect(cache.size).toBe(1);
    expect(make).toHaveBeenCalledTimes(1);
    cache.clear();
    cache.get('M1');
    expect(make).toHaveBeenCalledTimes(2);
  });
});

describe('canvas paint and frame orchestration', () => {
  it('clears the canvas and draws active tracks and halo without retaining alpha', () => {
    const { ctx, calls } = context();
    const result = drawFx(ctx, scene, frame, new PathCache((d) => d));
    expect(result.halos).toBe(1);
    expect(result.animated).toBe(true);
    expect(result.marks).toBeGreaterThanOrEqual(0);
    expect(calls.some((c) => c.startsWith('clearRect:'))).toBe(true);
    expect(calls.some((c) => c.startsWith('stroke:'))).toBe(true);
    expect(ctx.globalAlpha).toBe(1);
  });

  it('does not draw tracks outside the viewport or when zoom is nonpositive', () => {
    const { ctx } = context();
    expect(drawFx(ctx, scene, { ...frame, view: { x: 0, y: 0, k: 0 } }, new PathCache((d) => d))).toEqual({ animated: false, halos: 0, marks: 0 });
    const out = drawFx(ctx, scene, { ...frame, view: { x: -2000, y: -2000, k: 1 } }, new PathCache((d) => d));
    expect(out.halos).toBe(0);
    expect(out.marks).toBe(0);
    expect(out.animated).toBe(false);
  });

  it('resizes by device pixel ratio, schedules movement and cancels it at stop', () => {
    const { ctx } = context();
    const queued: Array<(n: number) => void> = [];
    const resize = vi.fn();
    const cancel = vi.fn();
    const host = {
      ctx, makePath: (d: string) => d, resize,
      frame: (cb: (n: number) => void) => { queued.push(cb); return queued.length; },
      cancel, now: () => 0,
    };
    const fx = new FxLoop(host, { motion: true, morphing: false, hidden: false, colors });
    fx.setStage({ view: { x: 0, y: 0, k: 1 }, width: 320, height: 180, dpr: 2 });
    expect(resize).toHaveBeenCalledWith(640, 360);
    const initialFrames = fx.frames;
    fx.setScene(scene);
    expect(fx.frames).toBe(initialFrames + 1);
    expect(fx.lastResult.animated).toBe(true);
    expect(queued.length).toBeGreaterThan(0);
    fx.setState({ hidden: true });
    expect(cancel).toHaveBeenCalled();
    const frozen = fx.frames;
    fx.setScene({ ...scene });
    expect(fx.frames).toBe(frozen);
    fx.stop();
    fx.setState({ hidden: false });
    expect(fx.frames).toBe(frozen);
  });
});
