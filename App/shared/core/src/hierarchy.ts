import { UID_PATTERN } from '@plan/config';
import type { Issue } from './issues.ts';
import type { Evaluation } from './engine/evaluate.ts';
import type { GroupDoc, LineDoc, PlanDocument, StepDoc } from './file/document.ts';

/** AP2_SUBOBJ_MODELO: containment is metadata, NOT a prerequisite/edge or a progress record.
 * Each line has a flat group array; every parent and step.group contains an immutable UID.
 * The only depth limit is the number of groups. All traversals avoid JS recursion.
 */
export interface GroupLocation { line: LineDoc; group: GroupDoc; index: number }
export interface HierarchyChild { uid: string; kind: 'group' | 'step'; name: string; order: number; parent: string | null }
export interface GroupAggregate { uid: string; done: number; total: number; percent: number | null; empty: boolean; complete: boolean }

export function findGroup(doc: PlanDocument, uid: string): GroupLocation | null {
  for (const line of doc.lines) {
    const index = (line.groups ?? []).findIndex((g) => g.uid === uid);
    if (index !== -1) return { line, group: line.groups![index]!, index };
  }
  return null;
}

/** A path from outermost to innermost container. Never traverses more than group count. */
export function groupPath(doc: PlanDocument, uid: string): GroupDoc[] {
  const line = doc.lines.find((l) => l.steps.some((s) => s.uid === uid));
  if (!line) return [];
  const groups = new Map((line.groups ?? []).map((g) => [g.uid, g]));
  const step = line.steps.find((s) => s.uid === uid);
  let parent = step?.group;
  const seen = new Set<string>();
  const path: GroupDoc[] = [];
  while (parent && !seen.has(parent) && seen.size <= groups.size) {
    seen.add(parent);
    const g = groups.get(parent);
    if (!g) break;
    path.push(g);
    parent = g.parent;
  }
  return path.reverse();
}

export function groupAncestors(line: LineDoc, uid: string): GroupDoc[] {
  const groups = new Map((line.groups ?? []).map((g) => [g.uid, g]));
  const seen = new Set<string>();
  const out: GroupDoc[] = [];
  let g = groups.get(uid);
  while (g && !seen.has(g.uid)) {
    seen.add(g.uid);
    out.push(g);
    g = g.parent ? groups.get(g.parent) : undefined;
  }
  return out;
}

export function groupDescendants(line: LineDoc, rootUid: string): Set<string> {
  const index = new Map<string, string[]>();
  for (const g of line.groups ?? []) if (g.parent) {
    const children = index.get(g.parent) ?? [];
    children.push(g.uid);
    index.set(g.parent, children);
  }
  const descendants = new Set<string>();
  const pending = [rootUid];
  while (pending.length) {
    const uid = pending.pop()!;
    if (descendants.has(uid)) continue;
    descendants.add(uid);
    for (const child of index.get(uid) ?? []) pending.push(child);
  }
  return descendants;
}

/** Line/group direct children sorted by order, then original document order. */
export function hierarchyChildren(line: LineDoc, parent: string | null): HierarchyChild[] {
  const result: Array<HierarchyChild & { index: number }> = [];
  for (const [index, g] of (line.groups ?? []).entries()) if ((g.parent ?? null) === parent)
    result.push({ uid: g.uid, name: g.name, kind: 'group', parent, order: g.order ?? index, index });
  const groupCount = line.groups?.length ?? 0;
  for (const [index, s] of line.steps.entries()) if ((s.group ?? null) === parent)
    result.push({ uid: s.uid, name: s.title, kind: 'step', parent, order: s.order ?? (groupCount + index), index: groupCount + index });
  result.sort((a,b) => a.order - b.order || a.index - b.index || a.uid.localeCompare(b.uid));
  return result.map(({ index: _index, ...child }) => child);
}

/** Collect all invalid references, cycles and identity collisions. No recursion / depth ceiling. */
export function hierarchyIssues(doc: PlanDocument): Issue[] {
  const issues: Issue[] = [];
  const known = new Set<string>([doc.plan.uid, ...(doc.tabs ?? []).map((t) => t.uid)]);
  for (const line of doc.lines) {
    known.add(line.uid);
    for (const step of line.steps) known.add(step.uid);
  }
  for (const [li, line] of doc.lines.entries()) {
    const groups = line.groups ?? [];
    const indexed = new Map<string, GroupDoc>();
    for (const [gi, g] of groups.entries()) {
      const path = ['lines', li, 'groups', gi];
      const issue = (field: string, reason: string) => issues.push({ severity: 'error', code: 'edit-invalid', path: [...path, field], params: { kind: 'group', field, reason } });
      if (!UID_PATTERN.test(g.uid) || known.has(g.uid)) issue('uid', 'Group UID must be unique across the plan');
      known.add(g.uid);
      indexed.set(g.uid, g);
      if (!g.name?.trim()) issue('name', 'Container name cannot be empty');
      if (g.parent === g.uid) issue('parent', 'A container cannot contain itself');
      else if (g.parent && !groups.some((other) => other.uid === g.parent)) issue('parent', 'Parent must be another container of the same line');
    }
    // O(number of groups): state-color walk in a parent-pointer forest.
    const color = new Map<string, number>();
    for (const [gi, root] of groups.entries()) {
      if (color.has(root.uid)) continue;
      const chain: string[] = [];
      const inChain = new Set<string>();
      let current: GroupDoc | undefined = root;
      while (current && !color.has(current.uid) && !inChain.has(current.uid)) {
        inChain.add(current.uid);
        chain.push(current.uid);
        current = current.parent ? indexed.get(current.parent) : undefined;
      }
      if (current && inChain.has(current.uid)) issues.push({ severity: 'error', code: 'edit-invalid', path: ['lines', li, 'groups', gi, 'parent'], params: { kind: 'group', field: 'parent', reason: 'Containment cycle detected' } });
      for (const uid of chain) color.set(uid, 1);
    }
    for (const [si, step] of line.steps.entries()) if (step.group && !indexed.has(step.group))
      issues.push({ severity: 'error', code: 'edit-invalid', path: ['lines', li, 'steps', si, 'group'], nodeId: step.id, params: { kind: 'step', field: 'group', reason: 'The containing group must belong to the same line' } });
  }
  return issues;
}

/** Aggregate all descendant steps exactly once, without conflating containment with dependencies.
 * Empty groups have 0/0, percent=null, complete=false (not vacuously completed).
 */
export function groupAggregates(doc: PlanDocument, done: ReadonlySet<string>): Map<string, GroupAggregate> {
  const results = new Map<string, GroupAggregate>();
  for (const line of doc.lines) {
    const groups = line.groups ?? [];
    const parent = new Map(groups.map((g) => [g.uid, g.parent ?? null]));
    const counts = new Map(groups.map((g) => [g.uid, { total: 0, done: 0, remaining: 0 }]));
    for (const g of groups) if (g.parent && counts.has(g.parent)) counts.get(g.parent)!.remaining++;
    for (const step of line.steps) if (step.group && counts.has(step.group)) {
      const count = counts.get(step.group)!;
      count.total++;
      if (done.has(step.uid)) count.done++;
    }
    const ready = groups.filter((g) => counts.get(g.uid)!.remaining === 0).map((g) => g.uid);
    const seen = new Set<string>();
    while (ready.length) {
      const uid = ready.pop()!;
      if (seen.has(uid)) continue;
      seen.add(uid);
      const c = counts.get(uid)!;
      results.set(uid, { uid, done: c.done, total: c.total, empty: !c.total, complete: !!c.total && c.done === c.total, percent: c.total ? (100 * c.done) / c.total : null });
      const p = parent.get(uid);
      if (p && counts.has(p)) {
        const up = counts.get(p)!;
        up.total += c.total;
        up.done += c.done;
        up.remaining--;
        if (!up.remaining) ready.push(p);
      }
    }
  }
  return results;
}

/** Find all active containers for a step using UID rather than mutable keys. */
export function groupsForStep(doc: PlanDocument, step: StepDoc): GroupDoc[] {
  return groupPath(doc, step.uid);
}

export function doneUidsFromEvaluation(doc: PlanDocument, ev: Evaluation): Set<string> {
  const done = new Set<string>();
  for (const line of doc.lines) for (const step of line.steps) if (ev.nodes[step.id]?.done) done.add(step.uid);
  return done;
}
