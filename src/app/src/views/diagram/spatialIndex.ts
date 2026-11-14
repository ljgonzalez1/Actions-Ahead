import { SPATIAL_INDEX } from '@plan/config';
import type { DiagramLayout } from '@plan/core';
import type { Viewport } from './animate.ts';

/**
 * AP2_ESCALA_RENDER: a uniform grid over the diagram, built once per layout, to find the stations
 * and tracks inside a rectangle without going through all of them (culling while panning a plan
 * of thousands of steps, the hit test of the context menus). The answer is exactly the one of the
 * plain scan (cull.ts `visibleIn`): an item is returned when its box overlaps the rectangle.
 *
 * Tracks whose box spans a huge area (a route crossing the whole plan) are not put in every cell:
 * they go to a short list checked on every query.
 */

export interface IndexedItem {
  /** «id» of a station, or «e» + index of a track */
  key: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export class SpatialIndex {
  private readonly cells = new Map<number, IndexedItem[]>();
  private readonly wide: IndexedItem[] = [];
  readonly size: number;
  private readonly cols: number;

  constructor(
    items: Iterable<IndexedItem>,
    private readonly cell: number = SPATIAL_INDEX.cellPx,
    maxCells: number = SPATIAL_INDEX.maxCellsPerItem,
  ) {
    let n = 0;
    // Wide enough for any diagram (a cell key is row × cols + column)
    this.cols = 1 << 20;
    for (const it of items) {
      n++;
      const c0 = Math.floor(it.x0 / cell);
      const c1 = Math.floor(it.x1 / cell);
      const r0 = Math.floor(it.y0 / cell);
      const r1 = Math.floor(it.y1 / cell);
      if ((c1 - c0 + 1) * (r1 - r0 + 1) > maxCells) {
        this.wide.push(it);
        continue;
      }
      for (let r = r0; r <= r1; r++)
        for (let c = c0; c <= c1; c++) {
          const k = this.keyOf(c, r);
          const list = this.cells.get(k);
          if (list) list.push(it);
          else this.cells.set(k, [it]);
        }
    }
    this.size = n;
  }

  private keyOf(c: number, r: number): number {
    return (r + 1024) * this.cols + (c + 1024);
  }

  /** Keys of the items whose box overlaps `r` (each once) */
  query(r: Viewport, out: Set<string> = new Set()): Set<string> {
    const c0 = Math.floor(r.x0 / this.cell);
    const c1 = Math.floor(r.x1 / this.cell);
    const r0 = Math.floor(r.y0 / this.cell);
    const r1 = Math.floor(r.y1 / this.cell);
    const hit = (it: IndexedItem) => it.x1 >= r.x0 && it.x0 <= r.x1 && it.y1 >= r.y0 && it.y0 <= r.y1;
    for (let row = r0; row <= r1; row++)
      for (let col = c0; col <= c1; col++) {
        const list = this.cells.get(this.keyOf(col, row));
        if (!list) continue;
        for (const it of list) if (!out.has(it.key) && hit(it)) out.add(it.key);
      }
    for (const it of this.wide) if (!out.has(it.key) && hit(it)) out.add(it.key);
    return out;
  }

  /** Items near a point (within `radius`), for the hit test */
  near(x: number, y: number, radius: number): Set<string> {
    return this.query({ x0: x - radius, y0: y - radius, x1: x + radius, y1: y + radius });
  }
}

/** The index of a layout: every station (its box) and every track (its bounding box) */
export function indexLayout(layout: DiagramLayout): SpatialIndex {
  const items: IndexedItem[] = [];
  for (const n of Object.values(layout.nodes)) items.push({ key: n.id, x0: n.x - n.w / 2, y0: n.y - n.h / 2, x1: n.x + n.w / 2, y1: n.y + n.h / 2 });
  for (const e of layout.edges) items.push({ key: `e${e.index}`, x0: e.box[0], y0: e.box[1], x1: e.box[2], y1: e.box[3] });
  return new SpatialIndex(items);
}

/** Stations and tracks inside `r` with the index (null: the whole plan is inside, draw everything) */
export function visibleWithIndex(layout: DiagramLayout, index: SpatialIndex, r: Viewport): ReadonlySet<string> | null {
  if (r.x0 <= 0 && r.y0 <= 0 && r.x1 >= layout.width && r.y1 >= layout.height) return null;
  return index.query(r);
}
