/** Pure checklist row/document conversion, independent from React UI. */
import { PLAN_LIMITS } from '@plan/config';
import type { ChecklistItemDoc } from '@plan/core/file';
import { cleanLine } from '../../lib/sanitize.ts';
export interface CheckRow {
  id: string;
  text: string;
  depth: number;
}

/** Pixels of one level of indentation, and of a row (for dragging) */
const INDENT_PX = 28;
const ROW_FALLBACK_PX = 44;

export function rowsFromDoc(items: ReadonlyArray<string | ChecklistItemDoc> | undefined): CheckRow[] {
  const out: CheckRow[] = [];
  const walk = (list: ReadonlyArray<string | ChecklistItemDoc>, depth: number) => {
    for (const i of list) {
      if (typeof i === 'string') out.push({ id: newItemId(), text: i, depth });
      else {
        out.push({ id: i.id ?? newItemId(), text: i.text, depth });
        if (i.items?.length) walk(i.items, depth + 1);
      }
    }
  };
  walk(items ?? [], 0);
  return out;
}

/** Rows (in order, with their levels) → the checklist of the document; empty texts are left out */
export function docFromRows(rows: readonly CheckRow[]): ChecklistItemDoc[] | undefined {
  interface Node {
    id: string;
    text: string;
    kids: Node[];
  }
  const root: Node[] = [];
  const stack: Array<{ depth: number; kids: Node[] }> = [{ depth: -1, kids: root }];
  for (const r of rows) {
    const text = cleanLine(r.text, PLAN_LIMITS.checklistText);
    if (!text) continue;
    while (stack.length > 1 && (stack[stack.length - 1] as { depth: number }).depth >= r.depth) stack.pop();
    const node: Node = { id: r.id, text, kids: [] };
    (stack[stack.length - 1] as { kids: Node[] }).kids.push(node);
    stack.push({ depth: r.depth, kids: node.kids });
  }
  const toDoc = (list: Node[]): ChecklistItemDoc[] => list.map((n) => (n.kids.length ? { id: n.id, text: n.text, items: toDoc(n.kids) } : { id: n.id, text: n.text }));
  const out = toDoc(root);
  return out.length ? out : undefined;
}

export function newItemId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `c${Array.from(bytes, (b) => (b % 36).toString(36)).join('')}`;
}

