import type { SourcePath } from '../model.ts';
import { detachKey, type DetachChange } from '../edit/ops.ts';
import type { Ctx } from './ctx.ts';
import type { DeleteKind } from './spec.ts';
import type { PlanDocument } from './document.ts';
import { isPlainObject } from './normalize.ts';

/**
 * Update of a plan («mode: update», AP2_ACTUALIZAR_SIN_BORRAR). An update never deletes by absence:
 *
 *   · every element of the file (tab, group, line, step) is matched with the current plan by uid,
 *     then by key; a match is CHANGED field by field (the fields the file writes replace the current
 *     ones, the fields it does not write are kept), anything else is CREATED;
 *   · renaming (new key), moving a step to another line, reordering or extending keeps its uid, its
 *     progress and its attachments;
 *   · an element ABSENT from the file is kept as it is, with its content, progress, notes and files;
 *   · deleting needs an explicit entry of «delete» naming the element by its uid (unambiguous) and
 *     its kind. Deleting a step removes the references other steps make to it (they are listed as
 *     consequences); deleting a line deletes its steps; deleting a group moves its content to its
 *     parent; deleting a tab takes it out of its lines. A uid that is both written and deleted, or
 *     that does not exist, or that belongs to another kind of element, is an error;
 *   · plan data: the fields written replace the current ones; context dates of the file are added
 *     (the same date, text and step are not repeated) and never removed.
 *
 * The result is the whole plan, validated afterwards as one plan; `deleted` lists every deletion and
 * its consequences so the interface can show them and ask for a specific authorization.
 */

export interface DeletionReport {
  kind: DeleteKind;
  uid: string;
  id: string;
  name: string;
  /** Steps deleted with it (a line) */
  steps: string[];
  /** Steps and sub-groups moved to the parent (a group) */
  moved: string[];
  /** References removed from other elements (a step) */
  detached: DetachChange[];
}

export interface UpdateReport {
  created: Array<{ kind: DeleteKind; uid: string; id: string }>;
  changed: Array<{ kind: DeleteKind; uid: string; id: string }>;
  /** Steps moved to another line (uid kept) */
  moved: Array<{ uid: string; id: string; from: string; to: string }>;
  deleted: DeletionReport[];
}

export interface UpdateResult {
  doc: Record<string, unknown>;
  /** A path of the merged document → the path in the uploaded file (null: it comes from the current plan) */
  source: (path: SourcePath) => SourcePath | null;
  report: UpdateReport;
  /** Lines touched, by name (part of the upload preview) */
  replaced: string[];
  added: string[];
  removed: string[];
}

type Obj = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/** Index of an element of `list` with the same uid, or (without uid match) the same key */
function matchIndex(list: readonly Obj[], item: Obj): number {
  const uid = text(item['uid']);
  if (uid) {
    const i = list.findIndex((x) => text(x['uid']) === uid);
    if (i >= 0) return i;
  }
  const id = text(item['id']);
  return id ? list.findIndex((x) => text(x['id']) === id && (!uid || !text(x['uid']) || text(x['uid']) === uid)) : -1;
}

/** Field-level merge: the written fields replace, the others stay (the identity is kept) */
function mergeFields(prev: Obj, next: Obj, skip: readonly string[] = []): Obj {
  const out: Obj = { ...prev };
  for (const [k, v] of Object.entries(next)) {
    if (skip.includes(k) || v === undefined) continue;
    out[k] = v;
  }
  out['uid'] = text(next['uid']) || prev['uid'];
  return out;
}

export function mergeUpdate(current: PlanDocument, upload: Obj, ctx: Ctx): UpdateResult {
  const base = structuredClone(current) as unknown as Obj;
  const lines = (Array.isArray(base['lines']) ? base['lines'] : []).filter(isPlainObject).map((l) => ({ ...l, steps: Array.isArray(l['steps']) ? [...(l['steps'] as unknown[])].filter(isPlainObject) : [] })) as Array<Obj & { steps: Obj[] }>;
  const report: UpdateReport = { created: [], changed: [], moved: [], deleted: [] };
  const replaced: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const upLines = Array.isArray(upload['lines']) ? upload['lines'] : [];

  // Where every current step is (uid → line index), to detect moves
  const locate = (uid: string): { li: number; si: number } | null => {
    for (let li = 0; li < lines.length; li++) {
      const si = (lines[li] as Obj & { steps: Obj[] }).steps.findIndex((s) => text(s['uid']) === uid);
      if (si >= 0) return { li, si };
    }
    return null;
  };

  upLines.forEach((ul) => {
    if (!isPlainObject(ul)) return;
    let li = matchIndex(lines, ul);
    const steps = Array.isArray(ul['steps']) ? ul['steps'] : [];
    if (li < 0) {
      lines.push({ ...ul, steps: [] });
      li = lines.length - 1;
      added.push(text(ul['name']) || text(ul['id']));
      report.created.push({ kind: 'line', uid: text(ul['uid']), id: text(ul['id']) });
    } else {
      const prev = lines[li] as Obj & { steps: Obj[] };
      const merged = mergeFields(prev, ul, ['steps']) as Obj & { steps: Obj[] };
      merged.steps = prev.steps;
      lines[li] = merged;
      replaced.push(text(ul['name']) || text(prev['name']) || text(ul['id']));
      report.changed.push({ kind: 'line', uid: text(merged['uid']), id: text(merged['id']) });
    }
    const line = lines[li] as Obj & { steps: Obj[] };
    steps.forEach((st) => {
      if (!isPlainObject(st)) return;
      const uid = text(st['uid']);
      // The same step written in another line of the current plan: a move (the uid is kept)
      let at = uid ? locate(uid) : null;
      if (!at) {
        const byKey = line.steps.findIndex((x) => text(x['id']) === text(st['id']) && !!text(st['id']));
        if (byKey >= 0) at = { li, si: byKey };
        else if (!uid && text(st['id'])) {
          // A step without uid matched by key anywhere in the plan
          for (let l2 = 0; l2 < lines.length && !at; l2++) {
            const s2 = (lines[l2] as Obj & { steps: Obj[] }).steps.findIndex((x) => text(x['id']) === text(st['id']));
            if (s2 >= 0) at = { li: l2, si: s2 };
          }
        }
      }
      if (!at) {
        line.steps.push({ ...st });
        report.created.push({ kind: 'step', uid, id: text(st['id']) });
        return;
      }
      const owner = lines[at.li] as Obj & { steps: Obj[] };
      const prev = owner.steps[at.si] as Obj;
      const merged = mergeFields(prev, st);
      if (at.li !== li) {
        owner.steps.splice(at.si, 1);
        line.steps.push(merged);
        report.moved.push({ uid: text(merged['uid']), id: text(merged['id']), from: text(owner['id']), to: text(line['id']) });
      } else owner.steps[at.si] = merged;
      report.changed.push({ kind: 'step', uid: text(merged['uid']), id: text(merged['id']) });
    });
  });

  // Tabs and groups: added or changed field by field; never removed by absence
  const upsertList = (key: 'tabs' | 'groups', kind: DeleteKind): Obj[] => {
    const list = (Array.isArray(base[key]) ? (base[key] as unknown[]) : []).filter(isPlainObject).map((x) => ({ ...x }));
    for (const item of Array.isArray(upload[key]) ? upload[key] : []) {
      if (!isPlainObject(item)) continue;
      const i = matchIndex(list, item);
      if (i >= 0) {
        list[i] = mergeFields(list[i] as Obj, item);
        report.changed.push({ kind, uid: text(list[i]?.['uid']), id: text(list[i]?.['id']) });
      } else {
        list.push({ ...item });
        report.created.push({ kind, uid: text(item['uid']), id: text(item['id']) });
      }
    }
    return list;
  };
  const tabs = upsertList('tabs', 'tab');
  const groups = upsertList('groups', 'group');

  // Context dates: added, never removed
  const timeline = (Array.isArray(base['timeline']) ? (base['timeline'] as unknown[]) : []).filter(isPlainObject);
  const tlKey = (t: Obj) => `${text(t['date'])}|${text(t['text'])}|${text(t['step'])}`;
  const tlKeys = new Set(timeline.map(tlKey));
  for (const t of Array.isArray(upload['timeline']) ? upload['timeline'] : []) if (isPlainObject(t) && !tlKeys.has(tlKey(t))) timeline.push(t);

  const plan = isPlainObject(base['plan']) ? base['plan'] : {};
  const doc: Obj = {
    ...base,
    plan: isPlainObject(upload['plan']) ? { ...plan, ...upload['plan'], uid: plan['uid'] } : plan,
    tabs,
    groups,
    timeline,
    lines,
  };
  if (!groups.length) delete doc['groups'];

  /* ── Explicit deletions (by uid) ── */
  const written = new Set<string>();
  for (const ul of upLines) {
    if (!isPlainObject(ul)) continue;
    if (text(ul['uid'])) written.add(text(ul['uid']));
    for (const st of Array.isArray(ul['steps']) ? ul['steps'] : []) if (isPlainObject(st) && text(st['uid'])) written.add(text(st['uid']));
  }
  for (const key of ['tabs', 'groups'] as const) for (const x of Array.isArray(upload[key]) ? upload[key] : []) if (isPlainObject(x) && text(x['uid'])) written.add(text(x['uid']));
  const deletions = Array.isArray(upload['delete']) ? upload['delete'] : [];
  const typed = doc as unknown as PlanDocument;
  deletions.forEach((d, i) => {
    if (!isPlainObject(d)) return;
    const uid = text(d['uid']);
    const kind = text(d['kind']) as DeleteKind;
    const path: SourcePath = ['delete', i];
    if (written.has(uid)) {
      ctx.issue('error', 'delete-kept', { uid, kind }, [...path, 'uid']);
      return;
    }
    const kindOf = (): DeleteKind | null => {
      if (typed.lines.some((l) => l.uid === uid)) return 'line';
      if (typed.lines.some((l) => l.steps.some((s) => s.uid === uid))) return 'step';
      if ((typed.groups ?? []).some((g) => g.uid === uid)) return 'group';
      if ((typed.tabs ?? []).some((t) => t.uid === uid)) return 'tab';
      return null;
    };
    const found = kindOf();
    if (found !== kind) {
      ctx.issue('error', 'delete-unknown', { uid, kind, found: found ?? '' }, [...path, 'uid']);
      return;
    }
    if (kind === 'step') {
      const line = typed.lines.find((l) => l.steps.some((s) => s.uid === uid));
      const step = line?.steps.find((s) => s.uid === uid);
      if (!line || !step) return;
      line.steps = line.steps.filter((s) => s.uid !== uid);
      const detached: DetachChange[] = [];
      detachKey(typed, step.id, (c) => detached.push(c));
      report.deleted.push({ kind, uid, id: step.id, name: step.title, steps: [], moved: [], detached });
      removed.push(step.title);
    } else if (kind === 'line') {
      const line = typed.lines.find((l) => l.uid === uid);
      if (!line) return;
      typed.lines = typed.lines.filter((l) => l.uid !== uid);
      const detached: DetachChange[] = [];
      for (const s of line.steps) detachKey(typed, s.id, (c) => detached.push(c));
      for (const l of typed.lines) for (const s of l.steps) if (s.shared_with?.includes(line.id)) s.shared_with = s.shared_with.filter((x) => x !== line.id);
      report.deleted.push({ kind, uid, id: line.id, name: line.name, steps: line.steps.map((s) => s.id), moved: [], detached });
      removed.push(line.name);
    } else if (kind === 'group') {
      const g = (typed.groups ?? []).find((x) => x.uid === uid);
      if (!g) return;
      const moved: string[] = [];
      for (const l of typed.lines)
        for (const s of l.steps)
          if (s.group === g.id) {
            if (g.parent) s.group = g.parent;
            else delete s.group;
            moved.push(s.id);
          }
      for (const sub of typed.groups ?? [])
        if (sub.parent === g.id) {
          if (g.parent) sub.parent = g.parent;
          else delete sub.parent;
          moved.push(sub.id);
        }
      typed.groups = (typed.groups ?? []).filter((x) => x.uid !== uid);
      report.deleted.push({ kind, uid, id: g.id, name: g.name, steps: [], moved, detached: [] });
      removed.push(g.name);
    } else {
      const t = (typed.tabs ?? []).find((x) => x.uid === uid);
      if (!t) return;
      typed.tabs = (typed.tabs ?? []).filter((x) => x.uid !== uid);
      for (const l of typed.lines) if (l.tabs?.includes(t.id)) l.tabs = l.tabs.filter((x) => x !== t.id);
      report.deleted.push({ kind, uid, id: t.id, name: t.name, steps: [], moved: [], detached: [] });
      removed.push(t.name);
    }
  });

  // Paths of the merged document → paths of the file (lines and steps are matched again by uid)
  const mergedLines = typed.lines as unknown as Array<Obj & { steps: Obj[] }>;
  const upIndexOfLine = new Map<string, number>();
  upLines.forEach((ul, ui) => {
    if (isPlainObject(ul)) upIndexOfLine.set(text(ul['uid']) || `#${text(ul['id'])}`, ui);
  });
  const stepOrigin = new Map<string, { line: number; step: number }>();
  upLines.forEach((ul, ui) => {
    if (!isPlainObject(ul)) return;
    (Array.isArray(ul['steps']) ? ul['steps'] : []).forEach((st, si) => {
      if (isPlainObject(st)) stepOrigin.set(text(st['uid']) || `#${text(st['id'])}`, { line: ui, step: si });
    });
  });
  const source = (path: SourcePath): SourcePath | null => {
    const [head, i, ...rest] = path;
    if (head === 'lines' && typeof i === 'number') {
      const line = mergedLines[i];
      if (!line) return null;
      const [field, s, ...tail] = rest;
      if (field === 'steps' && typeof s === 'number') {
        const st = line.steps[s];
        const o = st ? (stepOrigin.get(text(st['uid'])) ?? stepOrigin.get(`#${text(st['id'])}`)) : undefined;
        if (!o) return null;
        // A field the file did not write comes from the current plan
        const up = (upLines[o.line] as Obj)['steps'] as unknown[];
        const upStep = up[o.step] as Obj;
        if (typeof tail[0] === 'string' && upStep[tail[0]] === undefined) return null;
        return ['lines', o.line, 'steps', o.step, ...tail];
      }
      const ui = upIndexOfLine.get(text(line['uid'])) ?? upIndexOfLine.get(`#${text(line['id'])}`);
      if (ui === undefined) return null;
      if (typeof field === 'string' && (upLines[ui] as Obj)[field] === undefined) return null;
      return ['lines', ui, ...rest];
    }
    if (head === 'plan') return isPlainObject(upload['plan']) && (typeof i !== 'string' || upload['plan'][i] !== undefined) ? path : null;
    if (head === 'delete' || head === 'format' || head === 'mode' || head === 'part' || head === 'end' || head === 'private') return path;
    if ((head === 'tabs' || head === 'groups' || head === 'timeline') && typeof i === 'number') {
      const list = (doc[head] as unknown[] | undefined) ?? [];
      const item = list[i];
      const up = Array.isArray(upload[head]) ? (upload[head] as unknown[]) : [];
      const ui = up.findIndex((x) => x === item || (isPlainObject(x) && isPlainObject(item) && ((text(x['uid']) && text(x['uid']) === text(item['uid'])) || (text(x['id']) && text(x['id']) === text(item['id'])))));
      return ui >= 0 ? [head, ui, ...rest] : null;
    }
    return null;
  };

  return { doc, source, report, replaced, added, removed };
}
