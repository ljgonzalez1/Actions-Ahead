import { hierarchyChildren, type GroupAggregate } from '@plan/core';
import type { GroupDoc, LineDoc, PlanDocument } from '@plan/core/file';

export interface FlatChild { uid: string; name: string; kind: 'group' | 'step'; depth: number; parent: string | null; order: number }

/** Flatten for rendering and selectors. No recursion, even for extremely deep container chains. */
export function flatChildren(line: LineDoc): FlatChild[] {
  const children = new Map<string, ReturnType<typeof hierarchyChildren>>();
  const parentKey = (uid: string | null) => uid ?? '';
  for (const g of line.groups ?? []) children.set(parentKey(g.uid), hierarchyChildren(line, g.uid));
  children.set('', hierarchyChildren(line, null));
  const out: FlatChild[] = [];
  const stack = (children.get('') ?? []).slice().reverse().map((c) => ({ ...c, depth: 0 }));
  const seen = new Set<string>();
  while (stack.length) {
    const c = stack.pop()!;
    if (seen.has(c.uid)) continue;
    seen.add(c.uid);
    out.push(c);
    if (c.kind === 'group') for (const child of [...(children.get(c.uid) ?? [])].reverse()) stack.push({ ...child, depth: c.depth + 1 });
  }
  return out;
}

/** A collapsed branch hides every descendant from the editor tree, never from storage. */
export function visibleChildren(rows: readonly FlatChild[], collapsed: ReadonlySet<string>): FlatChild[] {
  const out: FlatChild[] = [];
  let hiddenUnder: number | null = null;
  for (const row of rows) {
    if (hiddenUnder !== null) {
      if (row.depth > hiddenUnder) continue;
      hiddenUnder = null;
    }
    out.push(row);
    if (row.kind === 'group' && collapsed.has(row.uid)) hiddenUnder = row.depth;
  }
  return out;
}

export function locationOptions(doc: PlanDocument, lineUid: string, banned: ReadonlySet<string> = new Set()): Array<{ value: string; label: string }> {
  const line = doc.lines.find((l) => l.uid === lineUid);
  if (!line) return [];
  return flatChildren(line).filter((i) => i.kind === 'group' && !banned.has(i.uid)).map((i) => ({ value: i.uid, label: `${'· '.repeat(Math.min(12,i.depth+1))}${i.name}` }));
}

export function progressText(g: GroupAggregate | undefined): string {
  return g && !g.empty ? `${g.done}/${g.total} (${Math.round(g.percent ?? 0)}%)` : '0/0';
}
