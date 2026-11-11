import type { ChecklistItem } from './model.ts';

/** Every item without sub-items under these items (the progress of a checklist counts only them) */
export function checklistLeaves(items: readonly ChecklistItem[]): string[] {
  return items.flatMap((i) => (i.items.length ? checklistLeaves(i.items) : [i.id]));
}

/** The item of a checklist with this id (at any level), or null */
export function findChecklistItem(items: readonly ChecklistItem[], id: string): ChecklistItem | null {
  for (const i of items) {
    if (i.id === id) return i;
    const inner = findChecklistItem(i.items, id);
    if (inner) return inner;
  }
  return null;
}
