import { START_LANE, type DiagramLayout, type LayoutEdge } from '@plan/core';
import type { SpatialIndex } from './spatialIndex.ts';

/**
 * REQ_MENU_NODE, REQ_MENU_LINE, REQ_MENU_BACKGROUND, REQ_INSERT_NODE: what is under a point of the
 * diagram, for the context menu (right click, Shift+F10, long press). A station wins over a track,
 * a track over the space of a line, and that over the background. The tracks are in a layer that does
 * not receive pointer events (it is under the canvas of effects), so they are found geometrically:
 * the closest one within a tolerance (screen px, so it is the same at every zoom).
 */

export type ContextTarget = { kind: 'node'; id: string } | { kind: 'edge'; index: number } | { kind: 'lane'; id: string } | { kind: 'background' };

/** Distance from (px, py) to the segment (ax, ay)–(bx, by) */
export function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Distance from a point to the polyline of a track */
export function trackDistance(e: Pick<LayoutEdge, 'pts'>, x: number, y: number): number {
  let best = Infinity;
  const p = e.pts;
  for (let i = 0; i + 3 < p.length; i += 2) best = Math.min(best, segmentDistance(x, y, p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0, p[i + 3] ?? 0));
  return best;
}

/**
 * The target at diagram point (x, y). `k`: the zoom (the tolerance is `tolerancePx` on screen).
 * `domNode`: the station the browser found under the pointer, if any (it is exact, shapes included).
 * `undrawn`: stations that are not drawn (inside a folded group, REQ_SUBGOAL_VIEW): never a target,
 * and neither are the tracks that only join them (both ends folded away).
 */
export function contextTargetAt(
  layout: DiagramLayout,
  index: SpatialIndex | null,
  x: number,
  y: number,
  k: number,
  tolerancePx: number,
  domNode: string | null = null,
  undrawn: ReadonlySet<string> = NONE,
): ContextTarget {
  if (domNode && layout.nodes[domNode] && !undrawn.has(domNode)) return { kind: 'node', id: domNode };
  const tol = tolerancePx / Math.max(k, 1e-6);
  const near = index ? index.near(x, y, tol) : null;
  // A station under the point (its box)
  for (const n of Object.values(layout.nodes)) {
    if (near && !near.has(n.id)) continue;
    if (undrawn.has(n.id)) continue;
    if (Math.abs(x - n.x) <= n.w / 2 && Math.abs(y - n.y) <= n.h / 2) return { kind: 'node', id: n.id };
  }
  const folded = undrawn.size ? foldedEnds(layout, undrawn) : null;
  // The closest track within the tolerance
  let best: { index: number; d: number } | null = null;
  for (const e of layout.edges) {
    if (near && !near.has(`e${e.index}`)) continue;
    if (e.kind === 'link') continue;
    if (folded?.has(e)) continue;
    const b = e.box;
    if (x < b[0] - tol || x > b[2] + tol || y < b[1] - tol || y > b[3] + tol) continue;
    const d = trackDistance(e, x, y);
    if (d <= tol && (!best || d < best.d)) best = { index: e.index, d };
  }
  if (best) return { kind: 'edge', index: best.index };
  // The space of a line (its box), the one under the pointer even if another one is selected
  for (const l of layout.lanes) if (l.id !== START_LANE && x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h) return { kind: 'lane', id: l.id };
  return { kind: 'background' };
}

const NONE: ReadonlySet<string> = new Set();

/** Tracks whose two ends are stations that are not drawn (found by the ends of their polylines) */
function foldedEnds(layout: DiagramLayout, undrawn: ReadonlySet<string>): Set<LayoutEdge> {
  const at = (px: number, py: number): boolean => {
    for (const id of undrawn) {
      const n = layout.nodes[id];
      if (n && Math.abs(px - n.x) <= n.w / 2 + 1 && Math.abs(py - n.y) <= n.h / 2 + 1) return true;
    }
    return false;
  };
  const out = new Set<LayoutEdge>();
  for (const e of layout.edges) if (at(e.from.x, e.from.y) && at(e.to.x, e.to.y)) out.add(e);
  return out;
}

/**
 * The station right above a point inside a line (the natural requirement of a node created there),
 * or null when there is none above it. Stations that are not drawn (folded groups) are skipped.
 */
export function stationAbove(layout: DiagramLayout, laneId: string, y: number, undrawn: ReadonlySet<string> = NONE): string | null {
  let best: { id: string; y: number } | null = null;
  for (const n of Object.values(layout.nodes)) {
    if (n.lane !== laneId || n.y >= y || undrawn.has(n.id)) continue;
    if (!best || n.y > best.y) best = { id: n.id, y: n.y };
  }
  return best?.id ?? null;
}

/** The line whose column holds an x (for the background between rows): null outside every column */
export function laneAtColumn(layout: DiagramLayout, x: number): string | null {
  for (const l of layout.lanes) if (l.id !== START_LANE && x >= l.x && x <= l.x + l.w) return l.id;
  return null;
}
