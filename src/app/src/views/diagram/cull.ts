import { DIAGRAM_PERF } from '@plan/config';
import type { DiagramLayout } from '@plan/core';
import type { Viewport } from './animate.ts';
import type { View } from './usePanZoom.ts';

/**
 * Culling of big plans: only the stations and tracks around the view (plus a margin) are drawn.
 * The part drawn grows by tiles (a share of the screen), so small moves do not change it.
 */

/** Stations and tracks drawn (keys: station ids and «e» + track index); null: all of them */
export type Visible = ReadonlySet<string> | null;

/** Culling works on tiles of this share of the screen */
const CULL_TILE = 0.5;

/** The part of the diagram drawn around view `v` of a w × h screen (tiles of CULL_TILE screens, plus the margin) */
export function cullRect(v: View, w: number, h: number): Viewport {
  const tileW = (w * CULL_TILE) / v.k;
  const tileH = (h * CULL_TILE) / v.k;
  const margin = DIAGRAM_PERF.cullMarginScreens;
  return {
    x0: Math.floor((-v.x / v.k - (w * margin) / v.k) / tileW) * tileW,
    y0: Math.floor((-v.y / v.k - (h * margin) / v.k) / tileH) * tileH,
    x1: Math.ceil(((-v.x + w) / v.k + (w * margin) / v.k) / tileW) * tileW,
    y1: Math.ceil(((-v.y + h) / v.k + (h * margin) / v.k) / tileH) * tileH,
  };
}

/** Stations and tracks inside `r` (keys: station ids and «e» + track index); null: the whole plan is inside */
export function visibleIn(layout: DiagramLayout, r: Viewport): Visible {
  if (r.x0 <= 0 && r.y0 <= 0 && r.x1 >= layout.width && r.y1 >= layout.height) return null;
  const out = new Set<string>();
  for (const n of Object.values(layout.nodes)) if (n.x + n.w / 2 >= r.x0 && n.x - n.w / 2 <= r.x1 && n.y + n.h / 2 >= r.y0 && n.y - n.h / 2 <= r.y1) out.add(n.id);
  for (const e of layout.edges) if (e.box[2] >= r.x0 && e.box[0] <= r.x1 && e.box[3] >= r.y0 && e.box[1] <= r.y1) out.add(`e${e.index}`);
  return out;
}
