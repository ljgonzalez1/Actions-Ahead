import type { Issue } from '../issues.ts';
import type { GroupIndex, TaskDef } from '../model.ts';
import { graphCycles } from './topology.ts';

/** Containment has its own graph. Joining it to completion order does not add requirement edges. */
export function compileGroups(tasks: readonly TaskDef[]): { index: GroupIndex | undefined; issues: Issue[] } {
  if (!tasks.some((task) => task.group?.container || task.group?.parent)) return { index: undefined, issues: [] };
  const byUid = new Map(tasks.map((task) => [task.uid, task]));
  const byKey = new Map(tasks.map((task) => [task.id, task]));
  const children: GroupIndex['children'] = Object.create(null);
  const parents: GroupIndex['parents'] = Object.create(null);
  const issues: Issue[] = [];
  for (const task of tasks) {
    if (!task.group?.container) continue;
    if (task.kind !== 'milestone') {
      issues.push({ severity: 'fatal', code: 'value-not-allowed', params: { step: task.id, field: 'group.container', value: task.kind }, path: [...(task.src ?? []), 'group', 'container'], nodeId: task.id });
    }
    children[task.id] = [];
  }
  for (const task of tasks) {
    if (!task.group?.parent) continue;
    const parent = byUid.get(task.group.parent);
    if (!parent?.group?.container || parent.lane !== task.lane) {
      issues.push({ severity: 'fatal', code: 'group-parent-invalid', params: { step: task.id }, path: [...(task.src ?? []), 'group', 'parent'], nodeId: task.id });
      continue;
    }
    parents[task.id] = parent.id;
    children[parent.id]?.push(task.id);
  }
  for (const cycle of graphCycles(new Map(Object.entries(children)), 5)) {
    const id = cycle[0]!;
    issues.push({ severity: 'fatal', code: 'group-cycle', params: { step: id, cycle: cycle.join(' → ') }, path: [...(byKey.get(id)?.src ?? []), 'group', 'parent'], nodeId: id });
  }
  const order = (id: string) => byKey.get(id)?.group?.order ?? Number.MAX_SAFE_INTEGER;
  for (const siblings of Object.values(children)) siblings.sort((a, b) => order(a) - order(b));
  return { index: { children, parents }, issues };
}
