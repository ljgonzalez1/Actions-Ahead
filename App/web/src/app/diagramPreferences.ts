import { LINE_PRIORITIES } from '@plan/config';
import type { CompiledPlan } from '@plan/core';

export const DIAGRAM_ORDERS = ['plan', 'priority', 'name', 'manual'] as const;
export type DiagramOrder = (typeof DIAGRAM_ORDERS)[number];
export interface DiagramPreferences {
  order: DiagramOrder;
  manual: string[];
  foldedGroups: string[];
}

export const DEFAULT_DIAGRAM_PREFERENCES: DiagramPreferences = { order: 'plan', manual: [], foldedGroups: [] };

export function readDiagramPreferences(value: unknown): DiagramPreferences {
  if (!value || typeof value !== 'object') return DEFAULT_DIAGRAM_PREFERENCES;
  const { order, manual, foldedGroups } = value as Partial<DiagramPreferences>;
  const readUids = (list: unknown): string[] => Array.isArray(list)
    ? [...new Set(list.filter((uid): uid is string => typeof uid === 'string' && /^[A-Za-z0-9]{64}$/.test(uid)))]
    : [];
  return {
    order: order && DIAGRAM_ORDERS.includes(order) ? order : 'plan',
    manual: readUids(manual),
    foldedGroups: readUids(foldedGroups),
  };
}

/** Use the plan column order as a stable tie-breaker. Only presentation order changes. */
export function sortDiagramColumns(plan: CompiledPlan, preferences: DiagramPreferences, locale: string): string[][] {
  if (preferences.order === 'plan') return plan.columns;
  const lines = new Map(plan.lanes.filter((line) => !line.synthetic).map((line) => [line.id, line]));
  const manual = new Map(preferences.manual.map((uid, position) => [uid, position]));
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  return [...plan.columns].sort((left, right) => {
    const a = lines.get(left[0] ?? '');
    const b = lines.get(right[0] ?? '');
    if (!a || !b) return Number(!!a) - Number(!!b);
    switch (preferences.order) {
      case 'priority': return LINE_PRIORITIES.indexOf(a.priority) - LINE_PRIORITIES.indexOf(b.priority);
      case 'name': return collator.compare(a.name, b.name);
      case 'manual': return (manual.get(a.uid) ?? Infinity) - (manual.get(b.uid) ?? Infinity);
      default: return 0;
    }
  });
}

/** Move by one visible neighbour while preserving every other slot in the full order. */
export function moveDiagramLine(order: readonly string[], visible: readonly string[], uid: string, direction: -1 | 1): string[] | null {
  const position = visible.indexOf(uid);
  const neighbour = visible[position + direction];
  if (position < 0 || !neighbour) return null;
  const a = order.indexOf(uid);
  const b = order.indexOf(neighbour);
  if (a < 0 || b < 0) return null;
  const result = [...order];
  result[a] = neighbour;
  result[b] = uid;
  return result;
}

export function foldedDescendants(plan: CompiledPlan, folded: readonly string[]): ReadonlySet<string> {
  const hidden = new Set<string>();
  if (!plan.groups) return hidden;
  const children = plan.groups.children;
  const stack = folded.flatMap((uid) => children[plan.uidToId[uid] ?? ''] ?? []);
  while (stack.length) {
    const id = stack.pop()!;
    if (hidden.has(id)) continue;
    hidden.add(id);
    for (const child of children[id] ?? []) stack.push(child);
  }
  return hidden;
}

/** A jump opens the target's ancestors while keeping every unrelated group folded. */
export function unfoldAncestors(plan: CompiledPlan, id: string, folded: string[]): string[] {
  if (!plan.groups || !folded.length) return folded;
  const ancestors = new Set<string>();
  for (let parent = plan.groups.parents[id]; parent; parent = plan.groups.parents[parent]) {
    const uid = plan.nodes[parent]?.uid;
    if (!uid || ancestors.has(uid)) break;
    ancestors.add(uid);
  }
  return ancestors.size ? folded.filter((uid) => !ancestors.has(uid)) : folded;
}
