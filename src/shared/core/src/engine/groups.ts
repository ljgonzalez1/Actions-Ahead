import { GROUP_LIMITS } from '@plan/config';
import type { CompiledPlan, GroupDef } from '../model.ts';
import type { Evaluation } from './evaluate.ts';

/**
 * Groups (boxes) of steps and sub-groups (REQ_SUBGOAL_MODEL).
 *
 * Containment is a tree separate from the requirement graph: a step belongs to at most one group
 * («group: KEY»), a group to at most one parent group («parent: KEY»), at any depth up to
 * GROUP_LIMITS.depth. Belonging to a group is never a requirement, and a requirement between two
 * steps never changes where they are contained. Every group has its own uid and order; moving a
 * step or a group keeps its uid.
 *
 * Progress of a group (aggregation policy):
 *   · its members are its steps and, recursively, the steps of its sub-groups;
 *   · counted members: the actionable ones (not notes, not automatic milestones/junctions) that are
 *     not excluded (route not taken) and not cancelled;
 *   · empty      → no counted member (an empty box is neither done nor pending);
 *   · done       → every counted member is done;
 *   · failed     → some counted member failed and none can move forward any more;
 *   · cancelled  → every member is cancelled;
 *   · active     → anything else (something is pending, doing or available).
 *
 * Deleting a group explicitly (an update with «delete», or the edit operation) moves its steps and
 * sub-groups to its parent (or to the top level): nothing inside a box is ever deleted with it.
 */

export type GroupProblem = { code: 'group-unknown'; params: { owner: string; group: string; field: 'group' | 'parent' } } | { code: 'group-cycle'; params: { cycle: string } } | { code: 'group-depth'; params: { group: string; max: number } };

/**
 * Checks the containment tree: references to existing groups, no cycles, bounded depth.
 * `stepGroups`: step key → group key (only the steps that declare one).
 */
export function validateGroupTree(groups: readonly GroupDef[], stepGroups: ReadonlyMap<string, string>): Array<GroupProblem & { at: { kind: 'group' | 'step'; id: string } }> {
  const out: Array<GroupProblem & { at: { kind: 'group' | 'step'; id: string } }> = [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  for (const g of groups) if (g.parent !== null && !byId.has(g.parent)) out.push({ code: 'group-unknown', params: { owner: g.id, group: g.parent, field: 'parent' }, at: { kind: 'group', id: g.id } });
  for (const [step, group] of stepGroups) if (!byId.has(group)) out.push({ code: 'group-unknown', params: { owner: step, group, field: 'group' }, at: { kind: 'step', id: step } });
  // Cycles and depth: walk up from every group (memoized depth)
  const depth = new Map<string, number>();
  const reported = new Set<string>();
  for (const g of groups) {
    const chain: string[] = [];
    const seen = new Set<string>();
    let cur: GroupDef | undefined = g;
    let base = 0;
    while (cur) {
      if (seen.has(cur.id)) {
        const cycle = [...chain.slice(chain.indexOf(cur.id)), cur.id];
        const key = [...cycle].sort().join('>');
        if (!reported.has(key)) {
          reported.add(key);
          out.push({ code: 'group-cycle', params: { cycle: cycle.join(' → ') }, at: { kind: 'group', id: cur.id } });
        }
        base = Number.NaN;
        break;
      }
      const known = depth.get(cur.id);
      if (known !== undefined) {
        base = known;
        break;
      }
      seen.add(cur.id);
      chain.push(cur.id);
      cur = cur.parent !== null ? byId.get(cur.parent) : undefined;
    }
    if (Number.isNaN(base)) {
      for (const id of chain) depth.set(id, Number.NaN);
      continue;
    }
    // chain[0] is g; the last one is the topmost not yet known
    for (let i = chain.length - 1, d = base + 1; i >= 0; i--, d++) depth.set(chain[i] as string, d);
    const dg = depth.get(g.id) ?? 0;
    if (dg > GROUP_LIMITS.depth) out.push({ code: 'group-depth', params: { group: g.id, max: GROUP_LIMITS.depth }, at: { kind: 'group', id: g.id } });
  }
  return out;
}

/** Ancestors of a group, nearest first (stops on a cycle) */
export function listGroupAncestors(groups: Readonly<Record<string, GroupDef>>, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  let cur = groups[id]?.parent ?? null;
  while (cur !== null && !seen.has(cur)) {
    out.push(cur);
    seen.add(cur);
    cur = groups[cur]?.parent ?? null;
  }
  return out;
}

/** Can `id` be moved into `parent` (null = top level) without creating a containment cycle? */
export function canMoveGroup(groups: Readonly<Record<string, GroupDef>>, id: string, parent: string | null): boolean {
  if (parent === null) return true;
  if (parent === id || !groups[parent]) return false;
  return !listGroupAncestors(groups, parent).includes(id);
}

/** Direct children of a group (null = the top level): sub-groups in their order, and steps */
export function listGroupChildren(plan: CompiledPlan, id: string | null): { groups: string[]; steps: string[] } {
  const all = Object.values(plan.groups ?? {});
  const subs = all
    .filter((g) => g.parent === id)
    .sort((a, b) => (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) || a.id.localeCompare(b.id))
    .map((g) => g.id);
  const steps = plan.topo.filter((s) => (plan.nodes[s]?.group ?? null) === id && plan.nodes[s]?.kind !== 'start');
  return { groups: subs, steps };
}

/** Every step inside a group, sub-groups included (each once) */
export function listGroupSteps(plan: CompiledPlan, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (g: string) => {
    if (seen.has(g)) return;
    seen.add(g);
    const c = listGroupChildren(plan, g);
    out.push(...c.steps);
    for (const sub of c.groups) walk(sub);
  };
  walk(id);
  return out;
}

export type GroupStatus = 'empty' | 'done' | 'active' | 'failed' | 'cancelled';

export interface GroupEval {
  id: string;
  status: GroupStatus;
  progress: { done: number; total: number };
  /** Every step inside it (sub-groups included) */
  steps: string[];
  subgroups: string[];
}

/** Progress of every group, with the aggregation policy described above */
export function evaluateGroups(plan: CompiledPlan, ev: Evaluation): Record<string, GroupEval> {
  const out: Record<string, GroupEval> = {};
  for (const g of Object.values(plan.groups ?? {})) {
    const steps = listGroupSteps(plan, g.id);
    const counted = steps.filter((s) => {
      const n = plan.nodes[s];
      const ne = ev.nodes[s];
      return !!n && !!ne && (n.checkable || n.kind === 'decision') && ne.status !== 'excluded' && ne.status !== 'cancelled';
    });
    const done = counted.filter((s) => ev.nodes[s]?.done).length;
    const cancelledAll = steps.length > 0 && steps.every((s) => ev.nodes[s]?.status === 'cancelled');
    const failed = counted.some((s) => ev.nodes[s]?.status === 'failed') && counted.every((s) => ev.nodes[s]?.done || ev.nodes[s]?.status === 'failed');
    let status: GroupStatus;
    if (cancelledAll) status = 'cancelled';
    else if (!counted.length) status = 'empty';
    else if (done === counted.length) status = 'done';
    else if (failed) status = 'failed';
    else status = 'active';
    out[g.id] = { id: g.id, status, progress: { done, total: counted.length }, steps, subgroups: listGroupChildren(plan, g.id).groups };
  }
  return out;
}

export interface GroupDeletePreview {
  group: string;
  /** Where its content goes: its parent (null = the top level) */
  target: string | null;
  /** Steps that move (directly inside it) */
  steps: string[];
  /** Sub-groups that move (directly inside it) */
  subgroups: string[];
}

/** What an explicit deletion of a group does: its direct content moves to its parent; nothing is deleted */
export function previewGroupDelete(plan: CompiledPlan, id: string): GroupDeletePreview | null {
  const g = plan.groups?.[id];
  if (!g) return null;
  const c = listGroupChildren(plan, id);
  return { group: id, target: g.parent, steps: c.steps, subgroups: c.groups };
}
