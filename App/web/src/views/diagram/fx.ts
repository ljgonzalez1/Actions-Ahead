import { FLOW_FX, HALO_FX } from '@plan/config';
import type { CompiledPlan, DiagramLayout, Evaluation, LayoutNode } from '@plan/core';
import { haloOf, isDot, type HaloKind } from './halo.ts';
import { bodyPath } from './shapes.ts';

/**
 * APP_RUTAS_RENDIMIENTO, APP_DIAGRAMA_RENDIMIENTO: the effects of the diagram that move all the
 * time — the small triangles that run along the routes in progress and the halos (pulses) of the
 * steps that can be done — drawn on one <canvas> (Canvas 2D) placed between the two SVG layers of
 * the diagram (tracks below it, stations and labels above it).
 *
 * Before, each one was a CSS animation of an element of the SVG; animating «stroke-dashoffset»
 * made the browser compute styles and paint the whole drawing again on every frame, and the more
 * routes in progress, the more it cost. Now a frame is one pass over what is on screen: all the
 * triangles of one opacity go in a single path filled at once (two fills, whatever the number of
 * lines), the SVG does not change, and nothing off screen costs anything.
 *
 * Without Canvas 2D or Path2D (blocked, unsupported, a lost context) or with forced colours, the
 * SVG keeps drawing these effects with its CSS animations, as it always did (FxMode 'svg').
 */

export type FxMode = 'canvas' | 'svg';

/* ───────────── Availability ───────────── */

export interface FxEnvironment {
  /** A canvas to try (null: the page cannot make one) */
  createCanvas: () => { getContext: (id: '2d') => unknown } | null;
  /** Path2D exists and reads SVG path data */
  path2d: () => boolean;
  /** Forced colours (high contrast): the SVG follows the system colours, a canvas would not */
  forcedColors: () => boolean;
}

/** Whether the effects can be drawn on a canvas here; any failure means the SVG draws them */
export function fxModeOf(env: FxEnvironment): FxMode {
  try {
    if (env.forcedColors() || !env.path2d()) return 'svg';
    const c = env.createCanvas();
    return c && c.getContext('2d') ? 'canvas' : 'svg';
  } catch {
    return 'svg';
  }
}

/** The browser's environment */
export const browserFxEnvironment: FxEnvironment = {
  createCanvas: () => (typeof document === 'undefined' ? null : document.createElement('canvas')),
  path2d: () => {
    if (typeof Path2D !== 'function') return false;
    new Path2D('M0 0H1V1Z');
    return true;
  },
  forcedColors: () => typeof window !== 'undefined' && !!window.matchMedia?.('(forced-colors: active)').matches,
};

/* ───────────── Scene: what can move ───────────── */

export interface FlowItem {
  /** Polyline [x0, y0, x1, y1, …] (diagram px) and the length up to each point */
  pts: readonly number[];
  cum: Float64Array;
  length: number;
  /** Where the pattern starts on this route (continuous from one route of a line to the next) */
  start: number;
  /** [minX, minY, maxX, maxY] */
  box: readonly [number, number, number, number];
  /** A route already taken (fainter) rather than the one in progress */
  taken: boolean;
}

export interface HaloItem {
  /** Center and size of the station */
  x: number;
  y: number;
  w: number;
  h: number;
  kind: HaloKind;
  /** A collapsed station: a circle */
  dot: boolean;
  /** Outline of the station (relative to its top-left corner); empty for dots */
  d: string;
}

export interface FxScene {
  /** Text rem of the layout (px) */
  rem: number;
  flows: FlowItem[];
  halos: HaloItem[];
}

export const EMPTY_SCENE: FxScene = { rem: 16, flows: [], halos: [] };

function cumulative(pts: readonly number[]): Float64Array {
  const n = pts.length >> 1;
  const out = new Float64Array(Math.max(1, n));
  for (let i = 1; i < n; i++) out[i] = (out[i - 1] ?? 0) + Math.hypot((pts[2 * i] ?? 0) - (pts[2 * i - 2] ?? 0), (pts[2 * i + 1] ?? 0) - (pts[2 * i - 1] ?? 0));
  return out;
}

/** The routes in progress or taken (as the SVG decides them) and the halos of the steps */
export function buildScene(layout: DiagramLayout, plan: CompiledPlan, ev: Evaluation, drawRoutes = true): FxScene {
  const flows: FlowItem[] = [];
  for (const e of drawRoutes ? layout.edges : []) {
    const s = ev.edges[e.index] ?? 'pending';
    if ((s !== 'active' && s !== 'taken') || e.kind === 'link' || e.back || e.pts.length < 4) continue;
    const cum = cumulative(e.pts);
    flows.push({ pts: e.pts, cum, length: cum[cum.length - 1] ?? 0, start: e.flowStart, box: e.box, taken: s === 'taken' });
  }
  const halos: HaloItem[] = [];
  const R = layout.rem;
  for (const [id, geo] of Object.entries(layout.nodes)) {
    const node = plan.nodes[id];
    const ne = ev.nodes[id];
    if (!node || !ne) continue;
    const kind = haloOf(geo, node, ne, ev.suggested === id, R);
    if (!kind) continue;
    const dot = isDot(geo, R);
    halos.push({ x: geo.x, y: geo.y, w: geo.w, h: geo.h, kind, dot, d: dot ? '' : bodyPath(geo.shape as LayoutNode['shape'], geo.w, geo.h, R) });
  }
  return { rem: R, flows, halos };
}

/* ───────────── Motion ───────────── */

const mod = (a: number, b: number): number => ((a % b) + b) % b;

/**
 * The triangles of one route at time `t` (ms): for each one its center and the direction of the
 * route there (x, y, ux, uy appended to `out`). `motion` false: they stay still (reduced motion).
 * Returns how many were added, at most `room`.
 */
export function flowMarks(item: FlowItem, R: number, t: number, motion: boolean, out: number[], room = Infinity): number {
  const P = FLOW_FX.periodRem * R;
  if (P <= 0 || item.length <= 0) return 0;
  const half = (FLOW_FX.lengthRem * R) / 2;
  // As the dashes of the SVG: the pattern moves one period every periodMs, from where the line puts it
  const o = mod(mod(item.start, P) + (motion ? (t / FLOW_FX.periodMs) * P : 0), P);
  const first = o + (FLOW_FX.dashRem * R) / 2;
  const { pts, cum } = item;
  const n = cum.length;
  let seg = 1;
  let added = 0;
  for (let c = first - P * Math.floor((first - half) / P); c <= item.length - half && added < room; c += P) {
    if (c < half) continue;
    while (seg < n - 1 && (cum[seg] ?? 0) < c) seg++;
    const a = cum[seg - 1] ?? 0;
    const len = (cum[seg] ?? 0) - a;
    if (len <= 0) continue;
    const x0 = pts[2 * seg - 2] ?? 0;
    const y0 = pts[2 * seg - 1] ?? 0;
    const ux = ((pts[2 * seg] ?? 0) - x0) / len;
    const uy = ((pts[2 * seg + 1] ?? 0) - y0) / len;
    out.push(x0 + ux * (c - a), y0 + uy * (c - a), ux, uy);
    added++;
  }
  return added;
}

/** A cubic Bézier easing (as CSS cubic-bezier()): x → y */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const bx = (t: number) => 3 * x1 * t * (1 - t) * (1 - t) + 3 * x2 * t * t * (1 - t) + t * t * t;
  const by = (t: number) => 3 * y1 * t * (1 - t) * (1 - t) + 3 * y2 * t * t * (1 - t) + t * t * t;
  const dx = (t: number) => 3 * x1 * (1 - t) * (1 - t) + 6 * (x2 - x1) * t * (1 - t) + 3 * (1 - x2) * t * t;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    // Newton first, bisection when the slope is too flat
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = bx(t) - x;
      if (Math.abs(err) < 1e-6) return by(t);
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 40; i++) {
      const v = bx(t);
      if (Math.abs(v - x) < 1e-7) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return by(t);
  };
}

const easeEmph = cubicBezier(...HALO_FX.ease);

/** Opacity and scale of a halo at time `t` (ms), as the CSS keyframes «halo»; null: invisible now */
export function haloFrame(kind: HaloKind, t: number, motion: boolean): { opacity: number; scale: number } | null {
  const st = HALO_FX[kind];
  if (!motion) return { opacity: st.staticOpacity, scale: 1 };
  const f = mod(t, st.durationMs) / st.durationMs;
  if (f >= HALO_FX.fadeAt) return null;
  const e = easeEmph(f / HALO_FX.fadeAt);
  return { opacity: HALO_FX.peakOpacity * (1 - e), scale: 1 + HALO_FX.growth * e };
}

/* ───────────── Drawing ───────────── */

/** What drawing needs of a 2D context (a test can pass its own) */
export type FxContext<P> = Pick<
  CanvasRenderingContext2D,
  'setTransform' | 'clearRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'closePath' | 'fill' | 'arc' | 'save' | 'restore' | 'translate' | 'scale' | 'globalAlpha' | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineJoin'
> & {
  /** The current path, or an outline (a Path2D on a real canvas) */
  stroke(path?: P): void;
};

export interface FxColors {
  flow: string;
  plain: string;
  next: string;
  upcoming: string;
  roadblock: string;
}

export interface FxFrame {
  /** Live view: screen = view.x + view.k × diagram */
  view: { x: number; y: number; k: number };
  /** Size of the canvas (CSS px) and device pixels per CSS px */
  width: number;
  height: number;
  dpr: number;
  /** ms */
  time: number;
  /** false: everything still (reduced motion) */
  motion: boolean;
  /** Draw the triangles (not when zoomed out or while the layout moves) and the halos */
  flows: boolean;
  halos: boolean;
  colors: FxColors;
}

export interface FxResult {
  /** Something that moves was drawn (the loop goes on) */
  animated: boolean;
  marks: number;
  halos: number;
}

/** Path2D of each outline, made once (a test passes its own maker) */
export class PathCache<P> {
  private readonly map = new Map<string, P>();
  constructor(private readonly make: (d: string) => P) {}
  get(d: string): P {
    let p = this.map.get(d);
    if (!p) {
      p = this.make(d);
      this.map.set(d, p);
    }
    return p;
  }
  get size(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
}

const marksBuf: number[] = [];

/** Draws one frame of the effects (the canvas is cleared first) */
export function drawFx<P>(ctx: FxContext<P>, scene: FxScene, f: FxFrame, paths: PathCache<P>): FxResult {
  const { view: v, dpr } = f;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, Math.ceil(f.width * dpr), Math.ceil(f.height * dpr));
  const res: FxResult = { animated: false, marks: 0, halos: 0 };
  if (v.k <= 0 || (!f.flows && !f.halos)) return res;
  ctx.setTransform(dpr * v.k, 0, 0, dpr * v.k, dpr * v.x, dpr * v.y);
  const R = scene.rem;
  // The part of the diagram on screen
  const x0 = -v.x / v.k;
  const y0 = -v.y / v.k;
  const x1 = (f.width - v.x) / v.k;
  const y1 = (f.height - v.y) / v.k;

  if (f.halos && scene.halos.length) {
    ctx.lineJoin = 'round';
    for (const hItem of scene.halos) {
      const grow = 1 + HALO_FX.growth;
      const rx = (hItem.w / 2) * grow + R;
      const ry = (hItem.h / 2) * grow + R;
      if (hItem.x + rx < x0 || hItem.x - rx > x1 || hItem.y + ry < y0 || hItem.y - ry > y1) continue;
      res.animated ||= f.motion;
      const fr = haloFrame(hItem.kind, f.time, f.motion);
      if (!fr) continue;
      ctx.globalAlpha = fr.opacity;
      ctx.strokeStyle = f.colors[hItem.kind];
      ctx.lineWidth = HALO_FX[hItem.kind].widthRem * R;
      ctx.save();
      ctx.translate(hItem.x, hItem.y);
      ctx.scale(fr.scale, fr.scale);
      if (hItem.dot) {
        ctx.beginPath();
        ctx.arc(0, 0, Math.min(hItem.w, hItem.h) / 2, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.translate(-hItem.w / 2, -hItem.h / 2);
        ctx.stroke(paths.get(hItem.d));
      }
      ctx.restore();
      res.halos++;
    }
  }

  if (f.flows && scene.flows.length) {
    const half = (FLOW_FX.lengthRem * R) / 2;
    const side = (FLOW_FX.widthRem * R) / 2;
    ctx.fillStyle = f.colors.flow;
    // Routes in progress, then routes taken: one path (one fill) each
    for (const taken of [false, true]) {
      ctx.beginPath();
      let count = 0;
      for (const it of scene.flows) {
        if (it.taken !== taken) continue;
        const b = it.box;
        if (b[2] + half < x0 || b[0] - half > x1 || b[3] + half < y0 || b[1] - half > y1) continue;
        // A route on screen keeps the loop going even when no triangle of it shows at this moment
        res.animated ||= f.motion;
        marksBuf.length = 0;
        const n = flowMarks(it, R, f.time, f.motion, marksBuf, FLOW_FX.maxMarks - res.marks - count);
        for (let i = 0; i < n; i++) {
          const cx = marksBuf[4 * i] ?? 0;
          const cy = marksBuf[4 * i + 1] ?? 0;
          if (cx + half < x0 || cx - half > x1 || cy + half < y0 || cy - half > y1) continue;
          const ux = marksBuf[4 * i + 2] ?? 0;
          const uy = marksBuf[4 * i + 3] ?? 0;
          // Tip ahead, base behind, across the route
          ctx.moveTo(cx + ux * half, cy + uy * half);
          ctx.lineTo(cx - ux * half - uy * side, cy - uy * half + ux * side);
          ctx.lineTo(cx - ux * half + uy * side, cy - uy * half - ux * side);
          ctx.closePath();
          count++;
        }
        if (res.marks + count >= FLOW_FX.maxMarks) break;
      }
      if (count) {
        ctx.globalAlpha = taken ? FLOW_FX.takenOpacity : FLOW_FX.activeOpacity;
        ctx.fill();
        res.marks += count;
      }
    }
  }
  ctx.globalAlpha = 1;
  return res;
}
