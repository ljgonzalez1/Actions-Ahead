import { HALO_FX } from '@plan/config';
import type { CompiledPlan, DiagramLayout, Evaluation, LayoutNode } from '@plan/core';
import { haloOf, isDot, type HaloKind } from './halo.ts';
import { bodyPath } from './shapes.ts';

/**
 * APP_RUTAS_RENDIMIENTO, APP_DIAGRAMA_RENDIMIENTO: the halos (pulses) of the steps that can be done,
 * the only effect of the diagram that moves all the time, drawn on one <canvas> (Canvas 2D) placed
 * between the two SVG layers of the diagram (tracks below it, stations and labels above it).
 *
 * v0.8.1 (owner's request): the small triangles that ran along the routes in progress are gone. They
 * cost a frame of drawing for every route on screen against a static line that says the same; the
 * tracks are static now (their status is in their colour, width and dashes). The canvas stays for
 * the halos: drawn there, one pass over what is on screen at DIAGRAM_PERF.fxFps, they do not make
 * the browser style and repaint the SVG on every frame, as a CSS animation of each halo would.
 *
 * Without Canvas 2D or Path2D (blocked, unsupported, a lost context) or with forced colours, the
 * SVG keeps drawing the halos with its CSS animation, as it always did (FxMode 'svg').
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
  halos: HaloItem[];
}

export const EMPTY_SCENE: FxScene = { rem: 16, halos: [] };

/** The halos of the steps (as the SVG decides them, see halo.ts) */
export function buildScene(layout: DiagramLayout, plan: CompiledPlan, ev: Evaluation): FxScene {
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
  return { rem: R, halos };
}

/* ───────────── Motion ───────────── */

const mod = (a: number, b: number): number => ((a % b) + b) % b;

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
export type FxContext<P> = Pick<CanvasRenderingContext2D, 'setTransform' | 'clearRect' | 'beginPath' | 'arc' | 'save' | 'restore' | 'translate' | 'scale' | 'globalAlpha' | 'strokeStyle' | 'lineWidth' | 'lineJoin'> & {
  /** The current path, or an outline (a Path2D on a real canvas) */
  stroke(path?: P): void;
};

export interface FxColors {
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
  /** Draw the halos (not while the layout moves) */
  halos: boolean;
  colors: FxColors;
}

export interface FxResult {
  /** Something that moves was drawn (the loop goes on) */
  animated: boolean;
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

/** Draws one frame of the effects (the canvas is cleared first) */
export function drawFx<P>(ctx: FxContext<P>, scene: FxScene, f: FxFrame, paths: PathCache<P>): FxResult {
  const { view: v, dpr } = f;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, Math.ceil(f.width * dpr), Math.ceil(f.height * dpr));
  const res: FxResult = { animated: false, halos: 0 };
  if (v.k <= 0 || !f.halos) return res;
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

  ctx.globalAlpha = 1;
  return res;
}
