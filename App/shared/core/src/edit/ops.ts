import { LINE_KEY_MAX, LINE_KEY_MIN, LINE_KEY_SUGGESTED, STEP_KEY_MAX, UID_PATTERN } from '@plan/config';
import { atomsOf, filterReq, formatReq, parseReqLenient, RESERVED_IDS } from '../expr/req.ts';
import type { Issue, IssueCode, IssueParams } from '../issues.ts';
import { newUid } from '../uid.ts';
import { findGroup, groupDescendants, hierarchyChildren } from '../hierarchy.ts';
import { sanitizeId, slugWords } from '../file/build.ts';
import { allUids, findLine, findStep, referencesTo, renameInText, renameLineKey, renameStepKey, stepKeys } from '../file/docTools.ts';
import type { GroupDoc, LineDoc, LineFields, PlanDocument, PlanInfoDoc, RequirementDoc, StepDoc, StepFields, TimelineDoc } from '../file/document.ts';
import { GROUP_SPEC, LINE_SPEC, PLAN_SPEC, STEP_SPEC, TIMELINE_SPEC } from '../file/spec.ts';
import { isPlainObject } from '../file/normalize.ts';

/**
 * Edit operations: how the editor changes a plan without uploading a file. Operations are applied
 * to the canonical document; the result is then validated by the same loader as an upload (see
 * `planEdit`), so an edit is accepted only when the whole plan still makes sense.
 *
 * Steps and lines are addressed by uid. A new element may carry a uid proposed by the client (so
 * later operations of the same batch can refer to it); when it is invalid or already taken,
 * another one is generated and reported in `uidMap`.
 */

export type Nullable<T> = { [K in keyof T]?: T[K] | null };

/** Fields of the plan (null removes an optional field) */
export type PlanPatch = Nullable<Omit<PlanInfoDoc, 'uid'>>;
export type LinePatch = Nullable<LineFields>;
export type StepPatch = Nullable<Omit<StepFields, 'state'>>;
export type NewLine = Partial<LineFields> & { name: string };
export type GroupPatch = Nullable<Omit<GroupDoc, 'uid' | 'parent'>>;
export type NewGroup = Omit<GroupPatch, 'name'> & { name: string };
export type NewStep = Partial<Omit<StepFields, 'state'>> & { title: string };

export type EditOp =
  | { op: 'plan.update'; set: PlanPatch }
  | { op: 'timeline.replace'; items: TimelineDoc[] }
  | { op: 'line.create'; uid?: string; line: NewLine; position?: number }
  | { op: 'line.update'; uid: string; set: LinePatch }
  /** «delete» removes its steps too; «move» moves them to `target` first */
  | { op: 'line.delete'; uid: string; steps: 'delete' | 'move'; target?: string; detach?: boolean }
  /** Every line uid, in the new order (left to right) */
  | { op: 'line.reorder'; order: string[] }
  | { op: 'group.create'; uid?: string; line: string; group: NewGroup & { parent?: string | null } }
  | { op: 'group.update'; uid: string; set: GroupPatch }
  | { op: 'group.move'; uid: string; line: string; parent?: string | null; order?: number }
  /** Promote direct children to the deleted container's parent; nothing is deleted from progress. */
  | { op: 'group.delete'; uid: string }
  /** Full permutation of direct group+step child UIDs (including both kinds). */
  | { op: 'group.reorder'; line: string; parent?: string | null; order: string[] }
  | { op: 'step.create'; uid?: string; line: string; step: NewStep }
  | { op: 'step.update'; uid: string; set: StepPatch }
  | { op: 'step.move'; uid: string; line: string; group?: string | null; order?: number }
  /** `detach` removes the references other steps make to it (requirements, goals…) */
  | { op: 'step.delete'; uid: string; detach?: boolean };

export type EditOpName = EditOp['op'];
export const EDIT_OPS: readonly EditOpName[] = [
  'plan.update',
  'timeline.replace',
  'line.create',
  'line.update',
  'line.delete',
  'line.reorder',
  'group.create',
  'group.update',
  'group.move',
  'group.delete',
  'group.reorder',
  'step.create',
  'step.update',
  'step.move',
  'step.delete',
];

export interface EditResult {
  document: PlanDocument;
  /** Problems found while applying the operations (the batch is rejected when there is any) */
  issues: Issue[];
  /** Proposed uid → uid actually used (only when they differ) */
  uidMap: Record<string, string>;
  /** Uids of the steps and lines removed by the batch (their attachments can be deleted) */
  deletedSteps: string[];
  deletedLines: string[];
  /** Steps whose memberships or lanes also changed in this batch. */
  relatedSteps: string[];
}

/** Keys an operation may set (identity and progress are never changed by an edit) */
const PLAN_FIELDS = new Set(Object.keys(PLAN_SPEC.fields).filter((k) => k !== 'uid'));
// The tabs of a line have their own table (and their own requests): they are not edited here
const LINE_FIELDS = new Set(Object.keys(LINE_SPEC.fields).filter((k) => k !== 'uid' && k !== 'steps' && k !== 'groups' && k !== 'tabs'));
const GROUP_FIELDS = new Set(Object.keys(GROUP_SPEC.fields).filter((k) => k !== 'uid' && k !== 'parent'));
const STEP_FIELDS = new Set(Object.keys(STEP_SPEC.fields).filter((k) => k !== 'uid' && k !== 'state'));
const TIMELINE_FIELDS = new Set(Object.keys(TIMELINE_SPEC.fields));
const REQUIRED: Readonly<Record<string, readonly string[]>> = { plan: ['title'], line: ['id', 'name'], step: ['id', 'title'], group: ['name'] };
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Nesting allowed in a field value (requirement trees are the deepest) */
const MAX_VALUE_DEPTH = 12;

/** JSON-like copy of a value from the network: plain data only, no prototype tricks */
export function plainCopy(v: unknown, depth = 0): unknown {
  if (depth > MAX_VALUE_DEPTH) return undefined;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (Array.isArray(v)) return v.map((x) => plainCopy(x, depth + 1)).filter((x) => x !== undefined);
  if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      const c = plainCopy(x, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

/* ───────────────────────── keys ───────────────────────── */

const isReserved = (key: string): boolean => RESERVED_IDS.has(key.toLowerCase());

/** A free step key made from a title: «Book the venue» → BOOK_THE_VENUE (or BOOK_THE_VENUE_2…) */
export function suggestStepKey(doc: PlanDocument, title: string, taken: ReadonlySet<string> = stepKeys(doc)): string {
  const WORDS = 3;
  let base = slugWords(title, WORDS) || sanitizeId(title) || 'STEP';
  if (isReserved(base)) base = `${base}_STEP`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const key = `${base.slice(0, STEP_KEY_MAX - suffix.length)}${suffix}`;
    if (!taken.has(key)) return key;
  }
}

/** A free line key made from a name: initials («Find a flat» → FAF), or its first letters */
export function suggestLineKey(doc: PlanDocument, name: string): string {
  const taken = new Set(doc.lines.map((l) => l.id));
  const words = sanitizeId(name).split('_').filter(Boolean);
  const initials = words.map((w) => w[0]).join('');
  let base = (initials.length >= LINE_KEY_MIN ? initials : (words[0] ?? '').slice(0, LINE_KEY_SUGGESTED)).replace(/[^A-Z0-9]/g, '').slice(0, LINE_KEY_MAX);
  if (!/^[A-Z]/.test(base)) base = `L${base}`.slice(0, LINE_KEY_MAX);
  while (base.length < LINE_KEY_MIN) base += 'L';
  if (!taken.has(base) && !isReserved(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = String(n);
    const key = `${base.slice(0, LINE_KEY_MAX - suffix.length)}${suffix}`;
    if (!taken.has(key)) return key;
  }
}

/* ───────────────────────── references ───────────────────────── */

function detachText(text: string, key: string): string | undefined {
  const parsed = parseReqLenient(text);
  // An expression that cannot be read is left alone: the loader reports it
  if (parsed.error || !parsed.expr || !atomsOf(parsed.expr).some((a) => a.id === key)) return text;
  const kept = filterReq(parsed.expr, (a) => a.id !== key);
  return kept ? formatReq(kept) : undefined;
}

function detachReq(r: RequirementDoc | undefined, key: string): RequirementDoc | undefined {
  if (r === undefined) return undefined;
  if (typeof r === 'string') return detachText(r, key);
  if (Array.isArray(r)) {
    const items = r.map((x) => detachReq(x, key)).filter((x): x is RequirementDoc => x !== undefined);
    return items.length ? items : undefined;
  }
  const out: Exclude<RequirementDoc, string | RequirementDoc[]> = { ...r };
  if (r.step !== undefined) {
    const step = detachText(r.step, key);
    if (step === undefined) return undefined;
    out.step = step;
  }
  if (r.all !== undefined) {
    const allOf = detachReq(r.all, key);
    if (allOf === undefined) delete out.all;
    else out.all = allOf;
  }
  if (r.any !== undefined) {
    const anyOf = r.any.map((x) => detachReq(x, key)).filter((x): x is RequirementDoc => x !== undefined);
    if (anyOf.length) out.any = anyOf;
    else delete out.any;
  }
  return out.step === undefined && out.all === undefined && out.any === undefined ? undefined : out;
}

/** One change made when a step is deleted with its connections (APP_BORRAR_CONEXIONES) */
export interface DetachChange {
  /** Key of the step or line that changes, «plan» or «timeline» */
  owner: string;
  what: 'requires' | 'blocked_if' | 'suggested' | 'restarts' | 'annotates' | 'goal' | 'date' | 'group';
  /** For dates: the field that is removed (due, not_before…) */
  field?: string;
}

const mentions = (text: unknown, key: string): boolean => typeof text === 'string' && renameInText(text, key, '\u0000') !== text;

/** A date (or a list «the first of») without what counts from `key`: undefined when nothing is left */
function detachDate<T>(v: T, key: string): T | undefined {
  if (v === undefined || v === null) return v;
  if (Array.isArray(v)) {
    const kept = v.filter((x) => !mentions(x, key));
    return (kept.length ? (kept.length === 1 ? kept[0] : kept) : undefined) as T | undefined;
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.values(o).some((x) => mentions(x, key)) ? undefined : v;
  }
  return mentions(v, key) ? undefined : v;
}

const DATE_FIELDS = ['date', 'not_before', 'due', 'deadline', 'auto_complete', 'expected'] as const;

/**
 * Removes every reference to a step key, so the plan stays valid without it: requirements,
 * conditions, suggestions, loops, notes, goals, and the dates counted from it (a date that counts
 * from the deleted step cannot be kept: it is removed; in a list «the first of», only that item).
 * `record` receives each change (to show them before deleting).
 */
export function detachKey(doc: PlanDocument, key: string, record: (c: DetachChange) => void = () => undefined): void {
  const group = doc.lines.find((line) => line.steps.some((step) => step.id === key && step.group?.container))?.steps.find((step) => step.id === key);
  if (doc.plan.goal === key) {
    delete doc.plan.goal;
    record({ owner: 'plan', what: 'goal' });
  }
  for (const tl of doc.timeline ?? []) {
    if (tl.step === key) {
      delete tl.step;
      record({ owner: 'timeline', what: 'annotates' });
    }
  }
  if (doc.timeline?.length) {
    const kept = doc.timeline.filter((tl) => !mentions(tl.date, key) && !mentions(tl.end, key));
    if (kept.length !== doc.timeline.length) {
      record({ owner: 'timeline', what: 'date' });
      doc.timeline = kept;
    }
  }
  for (const line of doc.lines) {
    if (line.goal === key) {
      delete line.goal;
      record({ owner: line.id, what: 'goal' });
    }
    for (const s of line.steps) {
      if (s.id === key) continue;
      if (group && s.group?.parent === group.uid) {
        delete s.group.parent;
        if (!s.group.container && s.group.order === undefined) delete s.group;
        record({ owner: s.id, what: 'group' });
      }
      if (s.requires !== undefined) {
        const r = detachReq(s.requires, key);
        if (JSON.stringify(r) !== JSON.stringify(s.requires)) record({ owner: s.id, what: 'requires' });
        if (r === undefined) delete s.requires;
        else s.requires = r;
      }
      if (s.blocked_if !== undefined) {
        const r = detachReq(s.blocked_if, key);
        if (JSON.stringify(r) !== JSON.stringify(s.blocked_if)) record({ owner: s.id, what: 'blocked_if' });
        if (r === undefined) delete s.blocked_if;
        else s.blocked_if = r;
      }
      if (s.suggested?.includes(key)) {
        s.suggested = s.suggested.filter((x) => x !== key);
        if (!s.suggested.length) delete s.suggested;
        record({ owner: s.id, what: 'suggested' });
      }
      if (s.restarts === key) {
        delete s.restarts;
        record({ owner: s.id, what: 'restarts' });
      }
      if (s.annotates === key) {
        delete s.annotates;
        record({ owner: s.id, what: 'annotates' });
      }
      const step = s as unknown as Record<string, unknown>;
      for (const f of DATE_FIELDS) {
        if (step[f] === undefined) continue;
        const next = detachDate(step[f], key);
        if (next === step[f]) continue;
        record({ owner: s.id, what: 'date', field: f });
        if (next === undefined) delete step[f];
        else step[f] = next;
      }
      if (s.options?.some((o) => typeof o === 'object' && mentions(o.expires, key))) {
        s.options = s.options.map((o) => {
          if (typeof o !== 'object' || !mentions(o.expires, key)) return o;
          const { expires: _gone, ...rest } = o;
          return rest;
        });
        record({ owner: s.id, what: 'date', field: 'expires' });
      }
      if (s.input && typeof s.input === 'object' && (mentions(s.input.min, key) || mentions(s.input.max, key))) {
        const input = { ...s.input };
        if (mentions(input.min, key)) delete input.min;
        if (mentions(input.max, key)) delete input.max;
        s.input = input;
        record({ owner: s.id, what: 'date', field: 'input' });
      }
    }
  }
}

/** What deleting a step with its connections changes elsewhere (nothing is changed) */
export function detachChanges(doc: PlanDocument, key: string): DetachChange[] {
  const out: DetachChange[] = [];
  detachKey(structuredClone(doc), key, (c) => out.push(c));
  return out;
}

/* ───────────────────────── applying ───────────────────────── */

const isText = (v: unknown): v is string => typeof v === 'string';

function movingSteps(line: LineDoc, root: StepDoc): ReadonlySet<string> {
  const result = new Set([root.uid]);
  if (!root.group?.container) return result;
  const children = new Map<string, string[]>();
  for (const step of line.steps) {
    const parent = step.group?.parent;
    if (!parent) continue;
    const members = children.get(parent) ?? [];
    members.push(step.uid);
    children.set(parent, members);
  }
  for (const group of result) for (const child of children.get(group) ?? []) result.add(child);
  return result;
}

export function applyEdits(input: PlanDocument, ops: readonly EditOp[]): EditResult {
  const doc = structuredClone(input);
  if (!Array.isArray(doc.timeline)) doc.timeline = [];
  const issues: Issue[] = [];
  const uidMap: Record<string, string> = {};
  const deletedSteps: string[] = [];
  const deletedLines: string[] = [];
  const relatedSteps = new Set<string>();
  const uids = allUids(doc);

  const fail = (i: number, code: IssueCode, params: IssueParams = {}, nodeId?: string) =>
    issues.push({ severity: 'error', code, params: { op: i + 1, ...params }, nodeId });
  /** Uid of an element in this batch: the proposed one, or a fresh one */
  const takeUid = (proposed: string | undefined): string => {
    const ok = isText(proposed) && UID_PATTERN.test(proposed) && !uids.has(proposed);
    const uid = ok ? proposed : newUid((u) => uids.has(u));
    if (isText(proposed) && proposed !== uid) uidMap[proposed] = uid;
    uids.add(uid);
    return uid;
  };
  /** Uids in later operations may be the proposed ones */
  const real = (uid: string): string => uidMap[uid] ?? uid;

  /** Copies the allowed fields of a patch (null removes); returns false when something was wrong */
  const patchObject = (i: number, target: Record<string, unknown>, set: Record<string, unknown>, allowed: ReadonlySet<string>, kind: 'plan' | 'line' | 'step' | 'group'): boolean => {
    let ok = true;
    for (const [k, raw] of Object.entries(set)) {
      if (!allowed.has(k)) {
        fail(i, 'edit-field-unknown', { field: k.slice(0, 40), kind });
        ok = false;
        continue;
      }
      if (raw === null || raw === undefined) {
        if (REQUIRED[kind]?.includes(k)) {
          fail(i, 'edit-required', { field: k, kind });
          ok = false;
        } else delete target[k];
        continue;
      }
      const v = plainCopy(raw);
      if (v === undefined) {
        fail(i, 'edit-invalid', { field: k, kind });
        ok = false;
      } else {
        if (kind === 'step' && k === 'group' && isPlainObject(v) && typeof v['parent'] === 'string') v['parent'] = real(v['parent']);
        target[k] = v;
      }
    }
    return ok;
  };

  ops.forEach((op, i) => {
    switch (op.op) {
      case 'plan.update': {
        patchObject(i, doc.plan as unknown as Record<string, unknown>, op.set as Record<string, unknown>, PLAN_FIELDS, 'plan');
        return;
      }
      case 'timeline.replace': {
        doc.timeline = op.items.map((item) => {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(item)) if (TIMELINE_FIELDS.has(k)) out[k] = plainCopy(v);
          return out as unknown as TimelineDoc;
        });
        return;
      }
      case 'line.create': {
        const fields: Record<string, unknown> = {};
        if (!patchObject(i, fields, op.line as Record<string, unknown>, LINE_FIELDS, 'line')) return;
        const name = isText(fields['name']) ? fields['name'] : '';
        const id = isText(fields['id']) && fields['id'].trim() ? fields['id'].trim() : suggestLineKey(doc, name);
        if (doc.lines.some((l) => l.id === id)) return fail(i, 'edit-key-taken', { key: id, kind: 'line' });
        const line = { ...fields, uid: takeUid(op.uid), id, name, steps: [] } as LineDoc;
        const at = typeof op.position === 'number' ? Math.max(0, Math.min(doc.lines.length, Math.trunc(op.position))) : doc.lines.length;
        doc.lines.splice(at, 0, line);
        return;
      }
      case 'line.update': {
        const found = findLine(doc, real(op.uid));
        if (!found) return fail(i, 'edit-not-found', { kind: 'line', uid: op.uid });
        const { line } = found;
        const before = line.id;
        const set = { ...op.set };
        const nextId = set.id;
        if (isText(nextId) && nextId.trim() && nextId.trim() !== before) {
          const key = nextId.trim();
          if (doc.lines.some((l) => l.id === key)) return fail(i, 'edit-key-taken', { key, kind: 'line' });
          renameLineKey(doc, before, key);
          set.id = key;
        }
        patchObject(i, line as unknown as Record<string, unknown>, set as Record<string, unknown>, LINE_FIELDS, 'line');
        return;
      }
      case 'line.delete': {
        const found = findLine(doc, real(op.uid));
        if (!found) return fail(i, 'edit-not-found', { kind: 'line', uid: op.uid });
        const { line, index } = found;
        if (op.steps === 'move') {
          const target = op.target ? findLine(doc, real(op.target)) : null;
          if (!target || target.line.uid === line.uid) return fail(i, 'edit-not-found', { kind: 'line', uid: op.target ?? '' });
          target.line.groups = [...(target.line.groups ?? []), ...(line.groups ?? [])];
          for (const s of line.steps) {
            if (s.shared_with) s.shared_with = s.shared_with.filter((x) => x !== target.line.id);
            target.line.steps.push(s);
          }
          if (line.goal && !target.line.goal) target.line.goal = line.goal;
        } else {
          const keys = new Set(line.steps.map((s) => s.id));
          const outside = new Set<string>();
          for (const key of keys) for (const by of referencesTo(doc, key)) if (!keys.has(by) && by !== line.id) outside.add(by);
          if (outside.size && !op.detach) return fail(i, 'edit-referenced', { kind: 'line', name: line.name, by: [...outside].join(', ') });
          for (const key of keys) detachKey(doc, key);
          for (const s of line.steps) deletedSteps.push(s.uid);
        }
        doc.lines.splice(index, 1);
        // Steps of other lines stop being shared with it
        for (const l of doc.lines)
          for (const s of l.steps)
            if (s.shared_with?.includes(line.id)) {
              s.shared_with = s.shared_with.filter((x) => x !== line.id);
              if (!s.shared_with.length) delete s.shared_with;
            }
        deletedLines.push(line.uid);
        return;
      }
      case 'line.reorder': {
        const order = op.order.map(real);
        const current = new Set(doc.lines.map((l) => l.uid));
        if (order.length !== current.size || !order.every((u) => current.has(u)) || new Set(order).size !== order.length)
          return fail(i, 'edit-invalid', { field: 'order', kind: 'line' });
        order.forEach((u, n) => {
          const found = findLine(doc, u);
          if (found) found.line.order = n + 1;
        });
        return;
      }
      case 'group.create': {
        const target = findLine(doc, real(op.line));
        if (!target) return fail(i, 'edit-not-found', { kind: 'line', uid: op.line });
        const fields: Record<string, unknown> = {};
        const { parent, ...groupFields } = op.group;
        if (!patchObject(i, fields, groupFields as Record<string, unknown>, GROUP_FIELDS, 'group')) return;
        if (typeof fields['name'] !== 'string' || !fields['name'].trim()) return fail(i, 'edit-required', { kind: 'group', field: 'name' });
        const dest = parent ? real(parent) : null;
        if (dest && !(target.line.groups ?? []).some((g) => g.uid === dest)) return fail(i, 'edit-not-found', { kind: 'group', uid: dest });
        const g = { ...fields, uid: takeUid(op.uid), ...(dest ? { parent: dest } : {}) } as GroupDoc;
        (target.line.groups ??= []).push(g);
        return;
      }
      case 'group.update': {
        const target = findGroup(doc, real(op.uid));
        if (!target) return fail(i, 'edit-not-found', { kind: 'group', uid: op.uid });
        patchObject(i, target.group as unknown as Record<string, unknown>, op.set as Record<string, unknown>, GROUP_FIELDS, 'group');
        return;
      }
      case 'group.move': {
        const from = findGroup(doc, real(op.uid));
        const target = findLine(doc, real(op.line));
        if (!from) return fail(i, 'edit-not-found', { kind: 'group', uid: op.uid });
        if (!target) return fail(i, 'edit-not-found', { kind: 'line', uid: op.line });
        const dest = op.parent ? real(op.parent) : null;
        const moved = groupDescendants(from.line, from.group.uid);
        if (dest && moved.has(dest)) return fail(i, 'edit-invalid', { kind: 'group', field: 'parent', reason: 'A group cannot move into itself or one of its descendants' });
        if (dest && !(target.line.groups ?? []).some((g) => g.uid === dest)) return fail(i, 'edit-not-found', { kind: 'group', uid: dest });
        // A cross-line move transfers the entire subtree, including its steps; their UIDs and
        // dependency keys are unchanged. No progress table or attachment is touched.
        if (from.line !== target.line) {
          const members = (from.line.groups ?? []).filter((g) => moved.has(g.uid));
          const steps = from.line.steps.filter((s) => !!s.group && moved.has(s.group));
          from.line.groups = (from.line.groups ?? []).filter((g) => !moved.has(g.uid));
          from.line.steps = from.line.steps.filter((s) => !s.group || !moved.has(s.group));
          target.line.groups = [...(target.line.groups ?? []), ...members];
          target.line.steps.push(...steps);
          // A line goal must remain a step in the line. References elsewhere stay untouched.
          if (from.line.goal && steps.some((s) => s.id === from.line.goal)) delete from.line.goal;
        }
        if (dest) from.group.parent = dest;
        else delete from.group.parent;
        if (op.order !== undefined) from.group.order = op.order;
        return;
      }
      case 'group.delete': {
        const from = findGroup(doc, real(op.uid));
        if (!from) return fail(i, 'edit-not-found', { kind: 'group', uid: op.uid });
        for (const g of from.line.groups ?? []) if (g.parent === from.group.uid) {
          if (from.group.parent) g.parent = from.group.parent;
          else delete g.parent;
        }
        for (const s of from.line.steps) if (s.group === from.group.uid) {
          if (from.group.parent) s.group = from.group.parent;
          else delete s.group;
        }
        from.line.groups!.splice(from.index, 1);
        return;
      }
      case 'group.reorder': {
        const line = findLine(doc, real(op.line))?.line;
        if (!line) return fail(i, 'edit-not-found', { kind: 'line', uid: op.line });
        const parent = op.parent ? real(op.parent) : null;
        if (parent && !(line.groups ?? []).some((g) => g.uid === parent)) return fail(i, 'edit-not-found', { kind: 'group', uid: parent });
        const original = hierarchyChildren(line, parent).map((c) => c.uid);
        const order = op.order.map(real);
        const wanted = new Set(original);
        if (order.length !== wanted.size || new Set(order).size !== order.length || order.some((u) => !wanted.has(u)))
          return fail(i, 'edit-invalid', { kind: 'group', field: 'order', reason: 'Order must include every direct child exactly once' });
        const indexes = new Map(order.map((uid, n) => [uid, n + 1]));
        for (const group of line.groups ?? []) if (indexes.has(group.uid)) group.order = indexes.get(group.uid)!;
        for (const step of line.steps) if (indexes.has(step.uid)) step.order = indexes.get(step.uid)!;
        return;
      }
      case 'step.create': {
        const found = findLine(doc, real(op.line));
        if (!found) return fail(i, 'edit-not-found', { kind: 'line', uid: op.line });
        const fields: Record<string, unknown> = {};
        if (!patchObject(i, fields, op.step as Record<string, unknown>, STEP_FIELDS, 'step')) return;
        const title = isText(fields['title']) ? fields['title'] : '';
        const keys = stepKeys(doc);
        const id = isText(fields['id']) && fields['id'].trim() ? fields['id'].trim() : suggestStepKey(doc, title, keys);
        if (keys.has(id)) return fail(i, 'edit-key-taken', { key: id, kind: 'step' });
        found.line.steps.push({ ...fields, uid: takeUid(op.uid), id, title } as StepDoc);
        return;
      }
      case 'step.update': {
        const found = findStep(doc, real(op.uid));
        if (!found) return fail(i, 'edit-not-found', { kind: 'step', uid: op.uid });
        const { step } = found;
        const previousGroup = step.group?.parent;
        const set = { ...op.set };
        const nextId = set.id;
        if (isText(nextId) && nextId.trim() && nextId.trim() !== step.id) {
          const key = nextId.trim();
          if (stepKeys(doc).has(key)) return fail(i, 'edit-key-taken', { key, kind: 'step' }, step.id);
          renameStepKey(doc, step.id, key);
          set.id = key;
        }
        patchObject(i, step as unknown as Record<string, unknown>, set as Record<string, unknown>, STEP_FIELDS, 'step');
        if (previousGroup !== step.group?.parent) {
          if (previousGroup) relatedSteps.add(previousGroup);
          if (step.group?.parent) relatedSteps.add(step.group.parent);
        }
        if (Array.isArray(step.shared_with)) {
          step.shared_with = step.shared_with.filter((x) => x !== found.line.id);
          if (!step.shared_with.length) delete step.shared_with;
        }
        return;
      }
      case 'step.move': {
        const found = findStep(doc, real(op.uid));
        if (!found) return fail(i, 'edit-not-found', { kind: 'step', uid: op.uid });
        const target = findLine(doc, real(op.line));
        if (!target) return fail(i, 'edit-not-found', { kind: 'line', uid: op.line });
        const dest = op.group === undefined ? (target.line === found.line ? found.step.group ?? null : null) : (op.group ? real(op.group) : null);
        if (dest && !(target.line.groups ?? []).some((g) => g.uid === dest)) return fail(i, 'edit-not-found', { kind: 'group', uid: dest });
        if (target.line.uid === found.line.uid) {
          if (dest) found.step.group = dest;
          else delete found.step.group;
          if (op.order !== undefined) found.step.order = op.order;
          return;
        }
        found.line.steps.splice(found.index, 1);
        if (found.line.goal === found.step.id) delete found.line.goal;
        if (found.step.shared_with) {
          found.step.shared_with = found.step.shared_with.filter((x) => x !== target.line.id);
          if (!found.step.shared_with.length) delete found.step.shared_with;
        }
        if (dest) found.step.group = dest;
        else delete found.step.group;
        if (op.order !== undefined) found.step.order = op.order;
        target.line.steps.push(found.step);
        return;
      }
      case 'step.delete': {
        const found = findStep(doc, real(op.uid));
        if (!found) return fail(i, 'edit-not-found', { kind: 'step', uid: op.uid });
        const key = found.step.id;
        const refs = referencesTo(doc, key);
        if (refs.length && !op.detach) return fail(i, 'edit-referenced', { kind: 'step', name: found.step.title, by: refs.join(', ') }, key);
        if (found.step.group?.container) for (const step of found.line.steps) if (step.group?.parent === found.step.uid) relatedSteps.add(step.uid);
        detachKey(doc, key);
        found.line.steps.splice(found.index, 1);
        deletedSteps.push(found.step.uid);
        return;
      }
    }
  });
  return { document: doc, issues, uidMap, deletedSteps, deletedLines, relatedSteps: [...relatedSteps] };
}

/** References to a key that detaching cannot remove (dates computed from it): owners' keys */
export function remainingReferences(doc: PlanDocument, key: string): string[] {
  const probe = structuredClone(doc);
  detachKey(probe, key);
  return referencesTo(probe, key);
}
