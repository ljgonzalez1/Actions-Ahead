import type { CompiledPlan } from '../model.ts';
import type { PlanDocument } from '../file/document.ts';
import type { DiagramLayout } from './diagram.ts';

export interface GroupFrame {
  uid: string;
  parent: string | null;
  line: string;
  name: string;
  depth: number;
  x: number; y: number; width: number; height: number;
}
interface Bounds { left: number; top: number; right: number; bottom: number }
const merge = (a: Bounds | undefined, b: Bounds): Bounds => a
  ? { left: Math.min(a.left,b.left), top: Math.min(a.top,b.top), right: Math.max(a.right,b.right), bottom: Math.max(a.bottom,b.bottom) }
  : { ...b };
/** Group frames use the *existing* station geometry. They do not alter graph layout or edges.
 * A bottom-up queue avoids recursion, with no arbitrary hierarchy depth limit. */
export function groupFrames(doc: PlanDocument, plan: CompiledPlan, layout: DiagramLayout): GroupFrame[] {
  const frames: GroupFrame[] = [];
  for (const line of doc.lines) {
    const groups = line.groups ?? [];
    if (!groups.length) continue;
    const byUid = new Map(groups.map((group) => [group.uid, group]));
    const children = new Map(groups.map((group) => [group.uid, 0]));
    for (const group of groups) if (group.parent && children.has(group.parent)) children.set(group.parent, children.get(group.parent)! + 1);
    const bounds = new Map<string, Bounds>();
    for (const step of line.steps) {
      if (!step.group || !children.has(step.group)) continue;
      const geo = layout.nodes[plan.uidToId[step.uid] ?? ''];
      if (!geo) continue;
      bounds.set(step.group, merge(bounds.get(step.group), { left: geo.x - geo.w / 2, right: geo.x + geo.w / 2, top: geo.y - geo.h / 2, bottom: geo.y + geo.h / 2 }));
    }
    const lane = layout.lanes.find((l) => l.id === line.id);
    const emptyLocation = new Map(groups.map((group, i) => [group.uid, i]));
    const pending = groups.filter((g) => children.get(g.uid) === 0).map((g) => g.uid);
    const depths = new Map<string, number>();
    // Determine depth iteratively, also for 10K-level chains.
    const pathFor = (uid: string): number => {
      if (depths.has(uid)) return depths.get(uid)!;
      const trail: string[] = [];
      const seen = new Set<string>();
      let current: string | null = uid;
      while (current && !depths.has(current) && !seen.has(current)) {
        seen.add(current); trail.push(current);
        current = byUid.get(current)?.parent ?? null;
      }
      let depth = current && depths.has(current) ? depths.get(current)! + 1 : 0;
      for (let i = trail.length - 1; i >= 0; i--) depths.set(trail[i]!, depth++);
      return depths.get(uid) ?? 0;
    };
    for (const group of groups) pathFor(group.uid);
    const seen = new Set<string>();
    while (pending.length) {
      const uid = pending.pop()!;
      if (seen.has(uid)) continue;
      seen.add(uid);
      const group = byUid.get(uid)!;
      const pad = layout.rem * 0.8;
      const own = bounds.get(uid) ?? {
        left: (lane?.x ?? 0) + 1.5 * layout.rem,
        right: (lane?.x ?? 0) + 9 * layout.rem,
        top: (lane?.y ?? 0) + (3 + (emptyLocation.get(uid) ?? 0) * 1.8) * layout.rem,
        bottom: (lane?.y ?? 0) + (4 + (emptyLocation.get(uid) ?? 0) * 1.8) * layout.rem,
      };
      const b = { left: own.left - pad, right: own.right + pad, top: own.top - pad * 2.5, bottom: own.bottom + pad };
      frames.push({ uid, parent: group.parent ?? null, line: line.uid, name: group.name, depth: depths.get(uid) ?? 0, x: b.left, y: b.top, width: b.right-b.left, height: b.bottom-b.top });
      if (group.parent && children.has(group.parent)) {
        bounds.set(group.parent, merge(bounds.get(group.parent), b));
        children.set(group.parent, children.get(group.parent)! - 1);
        if (children.get(group.parent) === 0) pending.push(group.parent);
      }
    }
  }
  return frames.reverse(); // parents first; nested children draw over their parents
}
/** Hidden groups include closed containers AND every nested descendant. */
export function hiddenContainerUids(doc: PlanDocument, closed: ReadonlySet<string>): Set<string> {
  const children = new Map<string, string[]>();
  for (const line of doc.lines) for (const g of line.groups ?? []) if (g.parent) {
    const list = children.get(g.parent) ?? [];
    list.push(g.uid); children.set(g.parent, list);
  }
  const hidden = new Set<string>();
  const queue = [...closed];
  while (queue.length) {
    const uid = queue.pop()!;
    if (hidden.has(uid)) continue;
    hidden.add(uid);
    queue.push(...(children.get(uid) ?? []));
  }
  return hidden;
}
