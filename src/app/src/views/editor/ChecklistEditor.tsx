import { PLAN_LIMITS } from '@plan/config';
import type { ChecklistItemDoc } from '@plan/core/file';
import { useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { cleanLine } from '../../lib/sanitize.ts';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';

/**
 * Editor of the optional checklist of a step (APP_CHECKLIST): items with sub-items up to
 * PLAN_LIMITS.checklistDepth levels. Each row is dragged by its handle: up and down to reorder (with
 * its sub-items), sideways to change its level; buttons do the same from the keyboard. The ids of
 * existing items are kept (their progress refers to them).
 */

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

/** The rows of an item and of its sub-items: [from, to) */
function blockOf(rows: readonly CheckRow[], i: number): [number, number] {
  const d = rows[i]?.depth ?? 0;
  let j = i + 1;
  while (j < rows.length && (rows[j] as CheckRow).depth > d) j++;
  return [i, j];
}

/** Levels that always make sense: the first item at level 0, each one at most one deeper than the one above */
function normalize(rows: CheckRow[]): CheckRow[] {
  const max = PLAN_LIMITS.checklistDepth - 1;
  let prev = -1;
  return rows.map((r) => {
    const depth = Math.max(0, Math.min(r.depth, prev + 1, max));
    prev = depth;
    return depth === r.depth ? r : { ...r, depth };
  });
}

/** Moves the block of row `i` so it starts at `to` (an index of the rows without the block), at level `depth` */
function moveBlock(rows: readonly CheckRow[], i: number, to: number, depth: number): CheckRow[] {
  const [a, b] = blockOf(rows, i);
  const block = rows.slice(a, b);
  const rest = [...rows.slice(0, a), ...rows.slice(b)];
  const at = Math.max(0, Math.min(to, rest.length));
  const shift = depth - (block[0]?.depth ?? 0);
  const moved = block.map((r) => ({ ...r, depth: r.depth + shift }));
  return normalize([...rest.slice(0, at), ...moved, ...rest.slice(at)]);
}

export function ChecklistEditor({ rows, onChange }: { rows: CheckRow[]; onChange: (rows: CheckRow[]) => void }) {
  const { m } = useI18n();
  const c = m.checklist;
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<{ index: number; startX: number; startY: number; rowH: number; base: CheckRow[]; preview: CheckRow[] } | null>(null);
  const shown = drag?.preview ?? rows;
  const full = rows.length >= PLAN_LIMITS.checklistItems;

  const update = (i: number, patch: Partial<CheckRow>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const remove = (i: number) => {
    const [a, b] = blockOf(rows, i);
    // Removing an item removes its sub-items too
    onChange(normalize([...rows.slice(0, a), ...rows.slice(b)]));
  };
  const add = (after: number | null) => {
    if (full) return;
    const at = after === null ? rows.length : blockOf(rows, after)[1];
    const depth = after === null ? 0 : (rows[after]?.depth ?? 0);
    const next = [...rows.slice(0, at), { id: newItemId(), text: '', depth }, ...rows.slice(at)];
    onChange(normalize(next));
    window.setTimeout(() => list.current?.querySelectorAll<HTMLInputElement>('input.checklist-input')[at]?.focus(), 0);
  };
  const step = (i: number, dir: -1 | 1) => {
    const [a, b] = blockOf(rows, i);
    const d = rows[i]?.depth ?? 0;
    if (dir < 0) {
      // Before the item above at the same level (or its parent)
      let k = a - 1;
      while (k > 0 && (rows[k] as CheckRow).depth > d) k--;
      if (k < 0) return;
      onChange(moveBlock(rows, i, k, Math.min(d, (rows[k] as CheckRow).depth)));
    } else {
      if (b >= rows.length) return;
      const [, nb] = blockOf(rows, b);
      onChange(moveBlock(rows, i, nb - (b - a), d));
    }
  };
  const level = (i: number, dir: -1 | 1) => onChange(moveBlock(rows, i, i, (rows[i]?.depth ?? 0) + dir));

  const onPointerDown = (i: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rowH = (e.currentTarget.closest('li') as HTMLElement | null)?.getBoundingClientRect().height || ROW_FALLBACK_PX;
    setDrag({ index: i, startX: e.clientX, startY: e.clientY, rowH, base: rows, preview: rows });
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const dy = Math.round((e.clientY - drag.startY) / drag.rowH);
    const dx = Math.round((e.clientX - drag.startX) / INDENT_PX);
    const [a, b] = blockOf(drag.base, drag.index);
    const to = Math.max(0, Math.min(a + dy, drag.base.length - (b - a)));
    const depth = (drag.base[drag.index]?.depth ?? 0) + dx;
    setDrag({ ...drag, preview: moveBlock(drag.base, drag.index, to, depth) });
  };
  const onPointerUp = () => {
    if (!drag) return;
    onChange(drag.preview);
    setDrag(null);
  };

  return (
    <div className="checklist-editor">
      {shown.length > 0 && (
        <ol ref={list} className="checklist-rows" aria-label={c.title}>
          {shown.map((r, i) => (
            <li key={r.id} className={`checklist-edit-row ${drag && drag.preview[i]?.id === drag.base[drag.index]?.id ? 'is-dragging' : ''}`} style={{ paddingInlineStart: `${r.depth * INDENT_PX}px` }}>
              <button
                type="button"
                className="icon-btn drag-handle"
                aria-label={c.drag}
                title={c.drag}
                onPointerDown={onPointerDown(i)}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={() => setDrag(null)}
              >
                <Icon name="dragIndicator" />
              </button>
              <input
                className="checklist-input"
                value={r.text}
                maxLength={PLAN_LIMITS.checklistText}
                placeholder={c.itemPlaceholder}
                aria-label={c.item({ n: i + 1 })}
                onChange={(e) => update(i, { text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    add(i);
                  } else if (e.key === 'Tab' && (e.altKey || e.ctrlKey)) {
                    e.preventDefault();
                    level(i, e.shiftKey ? -1 : 1);
                  }
                }}
              />
              <span className="checklist-tools">
                <IconButton icon="arrowUp" label={c.moveUp} className="icon-btn-sm" onClick={() => step(i, -1)} disabled={i === 0} />
                <IconButton icon="arrowDown" label={c.moveDown} className="icon-btn-sm" onClick={() => step(i, 1)} disabled={blockOf(rows, i)[1] >= rows.length} />
                <IconButton icon="chevronLeft" label={c.outdent} className="icon-btn-sm" onClick={() => level(i, -1)} disabled={r.depth === 0} />
                <IconButton icon="chevronRight" label={c.indent} className="icon-btn-sm" onClick={() => level(i, 1)} disabled={i === 0 || r.depth >= PLAN_LIMITS.checklistDepth - 1 || r.depth > (rows[i - 1]?.depth ?? 0)} />
                <IconButton icon="close" label={c.remove} className="icon-btn-sm" onClick={() => remove(i)} />
              </span>
            </li>
          ))}
        </ol>
      )}
      <button type="button" className="btn btn-tonal self-start" disabled={full} onClick={() => add(rows.length ? rows.length - 1 : null)}>
        <Icon name="add" />
        {c.add}
      </button>
      <p className="field-hint">{rows.length ? c.editHint : c.emptyHint}</p>
    </div>
  );
}
