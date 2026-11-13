import { GROUP_BOXES } from '@plan/config';
import { listGroupAncestors, listGroupSteps } from '../engine/groups.ts';
import type { CompiledPlan } from '../model.ts';
import type { DiagramLayout, LayoutNode } from './diagram.ts';

/**
 * REQ_SUBGOAL_VIEW: the boxes (groups) and sub-boxes of the diagram, from a finished layout. A group's
 * steps may sit in several lines and rows: in each column, every run of consecutive stations that all
 * belong to the group becomes one rectangle (a station of another group or of none between them splits
 * the run, so a box never covers what it does not contain). A box is padded by one step per level of
 * boxes inside it, so a sub-box is always drawn inside its parent. Empty groups (or groups whose steps
 * are all in lines not shown) have no box. Pure: the diagram draws the result in its «groups» stage.
 */

export interface GroupSegment {
  /** Column of the layout it is drawn in */
  column: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Station keys inside this rectangle */
  steps: string[];
}

export interface GroupBox {
  /** Key of the group */
  id: string;
  uid: string;
  name: string;
  /** 0 = top level */
  depth: number;
  /** Levels of boxes inside it (0: none) */
  inner: number;
  /** Parent group key (null: top level) */
  parent: string | null;
  segments: GroupSegment[];
  /** Every station drawn inside it (sub-boxes included) */
  steps: string[];
}

const top = (n: LayoutNode): number => n.y - n.h / 2;
const bottom = (n: LayoutNode): number => n.y + n.h / 2;

export function layoutGroupBoxes(plan: CompiledPlan, layout: DiagramLayout): GroupBox[] {
  const groups = plan.groups ?? {};
  const ids = Object.keys(groups);
  if (!ids.length) return [];
  const R = layout.rem;
  // Stations of each column, top to bottom
  const byColumn = new Map<number, LayoutNode[]>();
  for (const n of Object.values(layout.nodes)) {
    if (n.shape === 'start') continue;
    const list = byColumn.get(n.column) ?? [];
    list.push(n);
    byColumn.set(n.column, list);
  }
  for (const list of byColumn.values()) list.sort((a, b) => a.y - b.y || a.x - b.x);
  // Drawn stations of every group, and how many levels of drawn boxes are inside each one
  const drawn = new Map<string, Set<string>>();
  for (const g of ids) drawn.set(g, new Set(listGroupSteps(plan, g).filter((s) => !!layout.nodes[s])));
  const innerMemo = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const g of ids) {
    const p = groups[g]?.parent ?? null;
    if (p !== null && groups[p]) children.set(p, [...(children.get(p) ?? []), g]);
  }
  const innerOf = (g: string, seen: Set<string> = new Set()): number => {
    const known = innerMemo.get(g);
    if (known !== undefined) return known;
    if (seen.has(g)) return 0;
    seen.add(g);
    let best = 0;
    for (const c of children.get(g) ?? []) if (drawn.get(c)?.size) best = Math.max(best, innerOf(c, seen) + 1);
    innerMemo.set(g, best);
    return best;
  };
  const out: GroupBox[] = [];
  for (const g of ids) {
    const def = groups[g];
    const members = drawn.get(g);
    if (!def || !members?.size) continue;
    const inner = innerOf(g);
    const pad = Math.min(GROUP_BOXES.padMaxRem, GROUP_BOXES.padRem * (inner + 1)) * R;
    const segments: GroupSegment[] = [];
    for (const [column, list] of [...byColumn.entries()].sort((a, b) => a[0] - b[0])) {
      let run: LayoutNode[] = [];
      const flush = () => {
        if (!run.length) return;
        const x0 = Math.min(...run.map((n) => n.x - n.w / 2)) - pad;
        const x1 = Math.max(...run.map((n) => n.x + n.w / 2)) + pad;
        const y0 = Math.min(...run.map(top)) - pad;
        const y1 = Math.max(...run.map(bottom)) + pad;
        segments.push({ column, x: x0, y: y0, w: x1 - x0, h: y1 - y0, steps: run.map((n) => n.id) });
        run = [];
      };
      for (const n of list) {
        if (members.has(n.id)) run.push(n);
        else flush();
      }
      flush();
    }
    out.push({ id: g, uid: def.uid, name: def.name, depth: listGroupAncestors(groups, g).length, inner, parent: def.parent, segments, steps: [...members] });
  }
  // Outer boxes first: drawn below their sub-boxes
  return out.sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));
}

/** The groups that hide a step when collapsed: its own group and every group above it (keys) */
export function listStepContainers(plan: CompiledPlan, stepId: string): string[] {
  const g = plan.nodes[stepId]?.group;
  if (!g || !plan.groups?.[g]) return [];
  return [g, ...listGroupAncestors(plan.groups, g)];
}
