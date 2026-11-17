import { GROUP_LIMITS } from '@plan/config';
import { newUid } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import type { GroupDoc, PlanDocument } from '@plan/core/file';
import { cleanLine, cleanText } from '../../../lib/sanitize.ts';
import { canPlaceGroup, suggestGroupKey, type DraftContext } from './draft.ts';

/**
 * REQ_SUBGOAL_EDITOR, REQ_SUBGOAL_QA: creating a box, nesting it inside another, changing its place
 * among its siblings, moving it to another container (with a preview of the parent and the position)
 * and deleting it explicitly (its content moves to its parent: nothing inside is deleted). A box never
 * goes into itself or one of its descendants; moving keeps its uid and every connection of its steps.
 * Boxes are addressed by uid in the draft and written as keys.
 */

const DESCRIPTION_MAX = 2000;

export interface GroupDraft {
  kind: 'create' | 'edit';
  uid: string;
  name: string;
  description: string;
  /** Uid of the box that contains it ('' = top level) */
  parent: string;
  /** Position among the siblings of `parent` (0 = first; the end when larger) */
  position: number;
}

/** The boxes directly inside `parentUid` ('' = top level), in their order */
export function listSiblings(doc: PlanDocument, parentUid: string): GroupDoc[] {
  const groups = doc.groups ?? [];
  const parentKey = parentUid ? groups.find((g) => g.uid === parentUid)?.id : undefined;
  const index = new Map(groups.map((g, i) => [g.uid, i]));
  return groups.filter((g) => (g.parent ?? undefined) === parentKey).sort((a, b) => (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) || (index.get(a.uid) ?? 0) - (index.get(b.uid) ?? 0));
}

export function groupDraftOf(ctx: DraftContext, uid: string | null, parent: string | null = null): GroupDraft | null {
  const groups = ctx.doc.groups ?? [];
  if (!uid) return { kind: 'create', uid: newUid(), name: '', description: '', parent: parent ?? '', position: listSiblings(ctx.doc, parent ?? '').length };
  const g = groups.find((x) => x.uid === uid);
  if (!g) return null;
  const parentUid = g.parent ? (groups.find((x) => x.id === g.parent)?.uid ?? '') : '';
  return {
    kind: 'edit',
    uid,
    name: g.name,
    description: g.description ?? '',
    parent: parentUid,
    position: Math.max(
      0,
      listSiblings(ctx.doc, parentUid).findIndex((s) => s.uid === uid),
    ),
  };
}

/** The containers a box can go to: every box but itself and its descendants, and the top level */
export function listPlacements(ctx: DraftContext, uid: string): Array<{ value: string; allowed: boolean }> {
  const groups = ctx.doc.groups ?? [];
  // A new box can go anywhere; an existing one never into itself or a descendant
  const exists = groups.some((g) => g.uid === uid);
  return [{ value: '', allowed: true }, ...groups.map((g) => ({ value: g.uid, allowed: !exists || canPlaceGroup(ctx, uid, g.uid) }))];
}

export type GroupProblem = 'name-missing' | 'cycle' | 'parent-unknown';

export interface GroupPlacement {
  /** Names from the top to the box itself */
  path: string[];
  /** 1-based position among its siblings, and how many there will be */
  position: number;
  of: number;
}

/** Where the box will be after saving (the preview of a move) */
export function previewPlacement(ctx: DraftContext, d: GroupDraft): GroupPlacement {
  const groups = ctx.doc.groups ?? [];
  const byKey = new Map(groups.map((g) => [g.id, g]));
  const path: string[] = [];
  let cur = d.parent ? groups.find((g) => g.uid === d.parent) : undefined;
  let guard = 0;
  while (cur && guard++ <= GROUP_LIMITS.depth) {
    path.unshift(cur.name);
    cur = cur.parent ? byKey.get(cur.parent) : undefined;
  }
  path.push(cleanLine(d.name, GROUP_LIMITS.name) || '…');
  const siblings = listSiblings(ctx.doc, d.parent).filter((s) => s.uid !== d.uid);
  const position = Math.min(Math.max(0, d.position), siblings.length) + 1;
  return { path, position, of: siblings.length + 1 };
}

export function validateGroupDraft(ctx: DraftContext, d: GroupDraft): GroupProblem[] {
  const out: GroupProblem[] = [];
  if (!cleanLine(d.name, GROUP_LIMITS.name)) out.push('name-missing');
  const groups = ctx.doc.groups ?? [];
  if (d.parent && !groups.some((g) => g.uid === d.parent)) out.push('parent-unknown');
  else if (d.kind === 'edit' && d.parent && !canPlaceGroup(ctx, d.uid, d.parent)) out.push('cycle');
  return out;
}

/**
 * The batch that saves the box: create or update (a new parent moves it), then the order of its
 * siblings when its position is not the last one (or changed). Null when there is nothing to send or
 * something to fix first.
 */
export function buildGroupCommand(ctx: DraftContext, d: GroupDraft, base: GroupDraft | null): EditOp[] | null {
  if (validateGroupDraft(ctx, d).length) return null;
  const groups = ctx.doc.groups ?? [];
  const name = cleanLine(d.name, GROUP_LIMITS.name);
  const description = cleanText(d.description, DESCRIPTION_MAX);
  const parentKey = d.parent ? (groups.find((g) => g.uid === d.parent)?.id ?? null) : null;
  const ops: EditOp[] = [];
  if (d.kind === 'create') {
    ops.push({ op: 'group.create', uid: d.uid, group: { id: suggestGroupKey(ctx.doc, name), name, ...(description ? { description } : {}), ...(parentKey ? { parent: parentKey } : {}) } });
  } else {
    const g = groups.find((x) => x.uid === d.uid);
    if (!g) return null;
    const set: Record<string, string | null> = {};
    if (name !== g.name) set['name'] = name;
    if ((description || null) !== (g.description ?? null)) set['description'] = description || null;
    if ((parentKey ?? null) !== (g.parent ?? null)) set['parent'] = parentKey;
    if (Object.keys(set).length) ops.push({ op: 'group.update', uid: d.uid, set });
  }
  // Its place among its new siblings
  const siblings = listSiblings(ctx.doc, d.parent).filter((s) => s.uid !== d.uid);
  const at = Math.min(Math.max(0, d.position), siblings.length);
  const moved = !base || base.parent !== d.parent;
  const reordered = !base || base.position !== d.position;
  if ((moved || reordered) && at < siblings.length) {
    const order = siblings.map((s) => s.uid);
    order.splice(at, 0, d.uid);
    ops.push({ op: 'group.reorder', parent: d.parent || null, order });
  }
  return ops.length ? ops : null;
}
