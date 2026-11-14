import { lerpPoints, polylinePath, type DiagramLayout, type LayoutNode } from '@plan/core';
import { bodyPath } from './shapes.ts';

/**
 * Transitions of the diagram (a line collapses, expands, is archived or comes back) without
 * rendering React on every frame: the layouts before and after are computed once, and every frame
 * only writes the attributes that move (positions, sizes, track paths) of the elements that are
 * on the screen. Elements outside the screen jump to their final place at the end. When it
 * ends, React renders the final layout once.
 */

export interface Registry {
  stations: Map<string, SVGGElement>;
  bodies: Map<string, SVGPathElement>;
  tracks: Map<number, SVGPathElement[]>;
  lanes: Map<string, SVGRectElement>;
  heads: Map<string, SVGGElement>;
}

export const newRegistry = (): Registry => ({ stations: new Map(), bodies: new Map(), tracks: new Map(), lanes: new Map(), heads: new Map() });

export interface Viewport {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

function overlaps(v: Viewport, ax: number, ay: number, bx: number, by: number): boolean {
  return Math.max(ax, bx) >= v.x0 && Math.min(ax, bx) <= v.x1 && Math.max(ay, by) >= v.y0 && Math.min(ay, by) <= v.y1;
}

interface NodeTween {
  g: SVGGElement;
  body: SVGPathElement | undefined;
  a: LayoutNode;
  b: LayoutNode;
  morph: boolean;
}

interface TrackTween {
  els: SVGPathElement[];
  a: number[];
  b: number[];
  buf: number[];
}

interface RectTween {
  el: SVGRectElement;
  a: { x: number; y: number; w: number; h: number };
  b: { x: number; y: number; w: number; h: number };
}

interface HeadTween {
  el: SVGGElement;
  dx: number;
  dy: number;
}

/**
 * Animates from layout `a` to layout `b` (same elements: hidden lines are only hidden in the final
 * render). `root` carries «is-animating» meanwhile (the canvas of effects waits). Returns a function
 * that stops it.
 */
export function animateLayout(reg: Registry, root: Element, a: DiagramLayout, b: DiagramLayout, view: Viewport, ms: number, onDone: () => void): () => void {
  const nodes: NodeTween[] = [];
  for (const [id, g] of reg.stations) {
    const na = a.nodes[id];
    const nb = b.nodes[id];
    if (!na || !nb) continue;
    const moved = na.x !== nb.x || na.y !== nb.y || na.w !== nb.w || na.h !== nb.h;
    if (!moved) continue;
    if (!overlaps(view, na.x, na.y, nb.x, nb.y)) continue;
    const morph = na.w !== nb.w || na.h !== nb.h;
    if (morph) g.classList.add('morphing');
    nodes.push({ g, body: reg.bodies.get(id), a: na, b: nb, morph });
  }
  const tracks: TrackTween[] = [];
  const byIndexA = new Map(a.edges.map((e) => [e.index, e]));
  const byIndexB = new Map(b.edges.map((e) => [e.index, e]));
  for (const [index, els] of reg.tracks) {
    const ea = byIndexA.get(index);
    const eb = byIndexB.get(index);
    if (!ea || !eb || ea.pts.length !== eb.pts.length || ea.d === eb.d) continue;
    const box = [Math.min(ea.box[0], eb.box[0]), Math.min(ea.box[1], eb.box[1]), Math.max(ea.box[2], eb.box[2]), Math.max(ea.box[3], eb.box[3])] as const;
    if (!overlaps(view, box[0], box[1], box[2], box[3])) continue;
    tracks.push({ els, a: ea.pts, b: eb.pts, buf: new Array<number>(ea.pts.length) });
  }
  const rects: RectTween[] = [];
  const lanesB = new Map(b.lanes.map((l) => [l.id, l]));
  for (const la of a.lanes) {
    const el = reg.lanes.get(la.id);
    const lb = lanesB.get(la.id);
    if (!el || !lb || (la.x === lb.x && la.y === lb.y && la.w === lb.w && la.h === lb.h)) continue;
    rects.push({ el, a: la, b: lb });
  }
  const heads: HeadTween[] = [];
  for (const la of a.lanes) {
    const el = reg.heads.get(la.id);
    const lb = lanesB.get(la.id);
    if (!el || !lb || (la.x === lb.x && la.y === lb.y)) continue;
    heads.push({ el, dx: lb.x - la.x, dy: lb.y - la.y });
    if (la.w !== lb.w) el.classList.add('morphing');
  }

  root.classList.add('is-animating');
  const start = performance.now();
  let raf = 0;
  let stopped = false;
  const R = a.rem;

  const frame = (now: number) => {
    if (stopped) return;
    const p = Math.min(1, (now - start) / ms);
    const t = ease(p);
    for (const n of nodes) {
      const w = mix(n.a.w, n.b.w, t);
      const h = mix(n.a.h, n.b.h, t);
      n.g.setAttribute('transform', `translate(${(mix(n.a.x, n.b.x, t) - w / 2).toFixed(1)} ${(mix(n.a.y, n.b.y, t) - h / 2).toFixed(1)})`);
      if (n.morph && n.body) n.body.setAttribute('d', bodyPath(t < 0.5 ? n.a.shape : n.b.shape, w, h, R));
    }
    for (const tr of tracks) {
      const pts = lerpPoints(tr.a, tr.b, t, tr.buf);
      if (!pts) continue;
      const d = polylinePath(pts);
      for (const el of tr.els) el.setAttribute('d', d);
    }
    for (const r of rects) {
      r.el.setAttribute('x', mix(r.a.x, r.b.x, t).toFixed(1));
      r.el.setAttribute('y', mix(r.a.y, r.b.y, t).toFixed(1));
      r.el.setAttribute('width', Math.max(0, mix(r.a.w, r.b.w, t)).toFixed(1));
      r.el.setAttribute('height', Math.max(0, mix(r.a.h, r.b.h, t)).toFixed(1));
    }
    for (const hd of heads) hd.el.style.transform = `translate(${(hd.dx * t).toFixed(1)}px, ${(hd.dy * t).toFixed(1)}px)`;
    if (p < 1) raf = requestAnimationFrame(frame);
    else finish();
  };

  const finish = () => {
    stopped = true;
    root.classList.remove('is-animating');
    for (const n of nodes) n.g.classList.remove('morphing');
    for (const hd of heads) {
      hd.el.style.transform = '';
      hd.el.classList.remove('morphing');
    }
    onDone();
  };

  raf = requestAnimationFrame(frame);
  return () => {
    if (stopped) return;
    cancelAnimationFrame(raf);
    finish();
  };
}
