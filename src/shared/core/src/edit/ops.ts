import { LINE_KEY_MAX, LINE_KEY_MIN, LINE_KEY_SUGGESTED, STEP_KEY_MAX, UID_PATTERN } from '@plan/config';
import { atomsOf, filterReq, formatReq, parseReqLenient, RESERVED_IDS } from '../expr/req.ts';
import type { Issue, IssueCode, IssueParams } from '../issues.ts';
import { newUid } from '../uid.ts';
import { sanitizeId, slugWords } from '../file/build.ts';
import { allUids, findLine, findStep, referencesTo, renameGroupKey, renameInText, renameLineKey, renameStepKey, stepKeys } from '../file/docTools.ts';
import type { GroupDoc, LineDoc, LineFields, PlanDocument, PlanInfoDoc, RequirementDoc, StepDoc, StepFields, TimelineDoc } from '../file/document.ts';
import { GROUP_SPEC, LINE_SPEC, PLAN_SPEC, STEP_SPEC, TIMELINE_SPEC } from '../file/spec.ts';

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
  | { op: 'step.create'; uid?: string; line: string; step: NewStep }
  | { op: 'step.update'; uid: string; set: StepPatch }
  | { op: 'step.move'; uid: string; line: string }
  /** `detach` removes the references other steps make to it (requirements, goals…) */
  | { op: 'step.delete'; uid: string; detach?: boolean }
  /* ── v0.8.1 groups (boxes) of steps and sub-groups (AP2_SUBOBJ_MODELO) ── */
  | { op: 'group.create'; uid?: string; group: NewGroup }
  /** Changes its fields; a new «parent» moves it (rejected when it would create a containment cycle) */
  | { op: 'group.update'; uid: string; set: GroupPatch }
  /** Every sub-group uid of `parent` (null = top level), in the new order */
  | { op: 'group.reorder'; parent: string | null; order: string[] }
  /** Explicit deletion: its steps and sub-groups move to its parent (nothing inside is deleted) */
  | { op: 'group.delete'; uid: string };

export type NewGroup = Partial<Omit<GroupDoc, 'uid'>> & { name: string };
export type GroupPatch = Nullable<Omit<GroupDoc, 'uid'>>;

export type EditOpName = EditOp['op'];
export const EDIT_OPS: readonly EditOpName[] = [
  'plan.update',
  'timeline.replace',
  'line.create',
  'line.update',
  'line.delete',
  'line.reorder',
  'step.create',
  'step.update',
  'step.move',
  'step.delete',
  'group.create',
  'group.update',
  'group.reorder',
  'group.delete',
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
}

/** Keys an operation may set (identity and progress are never changed by an edit) */
const PLAN_FIELDS = new Set(Object.keys(PLAN_SPEC.fields).filter((k) => k !== 'uid'));
// The tabs of a line have their own table (and their own requests): they are not edited here
const LINE_FIELDS = new Set(Object.keys(LINE_SPEC.fields).filter((k) => k !== 'uid' && k !== 'steps' && k !== 'tabs'));
const STEP_FIELDS = new Set(Object.keys(STEP_SPEC.fields).filter((k) => k !== 'uid' && k !== 'state'));
const TIMELINE_FIELDS = new Set(Object.keys(TIMELINE_SPEC.fields));
const GROUP_FIELDS = new Set(Object.keys(GROUP_SPEC.fields).filter((k) => k !== 'uid'));
const REQUIRED: Readonly<Record<string, readonly string[]>> = { plan: ['title'], line: ['id', 'name'], step: ['id', 'title'], group: ['id', 'name'] };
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
  what: 'requires' | 'blocked_if' | 'suggested' | 'restarts' | 'annotates' | 'goal' | 'date' | 'retry' | 'blocks';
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
      // v0.8.1: retry exits and conditions, blocking targets
      if (s.retry) {
        if (s.retry.exit?.includes(key)) {
          s.retry.exit = s.retry.exit.filter((x) => x !== key);
          record({ owner: s.id, what: 'retry' });
        }
        if (s.retry.until !== undefined) {
          const r = detachReq(s.retry.until, key);
          if (JSON.stringify(r) !== JSON.stringify(s.retry.until)) record({ owner: s.id, what: 'retry' });
          if (r === undefined) delete s.retry.until;
          else s.retry.until = r;
        }
        // A retry loop without an exit is not valid: it goes away with its exit
        if (!s.retry.exit?.length && s.retry.until === undefined) delete s.retry;
      }
      if (s.blocks?.targets.includes(key)) {
        s.blocks.targets = s.blocks.targets.filter((x) => x !== key);
        record({ owner: s.id, what: 'blocks' });
        if (!s.blocks.targets.length) delete s.blocks;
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

export function applyEdits(input: PlanDocument, ops: readonly EditOp[]): EditResult {
  const doc = structuredClone(input);
  if (!Array.isArray(doc.timeline)) doc.timeline = [];
  const issues: Issue[] = [];
  const uidMap: Record<string, string> = {};
  const deletedSteps: string[] = [];
  const deletedLines: string[] = [];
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
      } else target[k] = v;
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
        const set = { ...op.set };
        const nextId = set.id;
        if (isText(nextId) && nextId.trim() && nextId.trim() !== step.id) {
          const key = nextId.trim();
          if (stepKeys(doc).has(key)) return fail(i, 'edit-key-taken', { key, kind: 'step' }, step.id);
          renameStepKey(doc, step.id, key);
          set.id = key;
        }
        patchObject(i, step as unknown as Record<string, unknown>, set as Record<string, unknown>, STEP_FIELDS, 'step');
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
        if (target.line.uid === found.line.uid) return;
        found.line.steps.splice(found.index, 1);
        if (found.line.goal === found.step.id) delete found.line.goal;
        if (found.step.shared_with) {
          found.step.shared_with = found.step.shared_with.filter((x) => x !== target.line.id);
          if (!found.step.shared_with.length) delete found.step.shared_with;
        }
        target.line.steps.push(found.step);
        return;
      }
      case 'step.delete': {
        const found = findStep(doc, real(op.uid));
        if (!found) return fail(i, 'edit-not-found', { kind: 'step', uid: op.uid });
        const key = found.step.id;
        const refs = referencesTo(doc, key);
        if (refs.length && !op.detach) return fail(i, 'edit-referenced', { kind: 'step', name: found.step.title, by: refs.join(', ') }, key);
        detachKey(doc, key);
        found.line.steps.splice(found.index, 1);
        deletedSteps.push(found.step.uid);
        return;
      }
      case 'group.create': {
        const fields: Record<string, unknown> = {};
        if (!patchObject(i, fields, op.group as Record<string, unknown>, GROUP_FIELDS, 'group')) return;
        const groups = (doc.groups ??= []);
        const name = isText(fields['name']) ? fields['name'] : '';
        let id = isText(fields['id']) && fields['id'].trim() ? fields['id'].trim() : sanitizeId(name) || 'GROUP';
        if (!(isText(fields['id']) && fields['id'].trim())) for (let n = 2; groups.some((g) => g.id === id); n++) id = `${sanitizeId(name) || 'GROUP'}_${n}`;
        if (groups.some((g) => g.id === id)) return fail(i, 'edit-key-taken', { key: id, kind: 'group' });
        if (isText(fields['parent']) && !groups.some((g) => g.id === fields['parent'])) return fail(i, 'edit-not-found', { kind: 'group', uid: String(fields['parent']) });
        groups.push({ ...fields, uid: takeUid(op.uid), id, name } as GroupDoc);
        return;
      }
      case 'group.update': {
        const groups = doc.groups ?? [];
        const g = groups.find((x) => x.uid === real(op.uid));
        if (!g) return fail(i, 'edit-not-found', { kind: 'group', uid: op.uid });
        const set = { ...op.set };
        if (isText(set.id) && set.id.trim() && set.id.trim() !== g.id) {
          const key = set.id.trim();
          if (groups.some((x) => x.id === key)) return fail(i, 'edit-key-taken', { key, kind: 'group' });
          renameGroupKey(doc, g.id, key);
          set.id = key;
        }
        // Moving it: the new parent must exist and must not be inside it (AP2_SUBOBJ_MODELO)
        if (isText(set.parent)) {
          const byId = new Map(groups.map((x) => [x.id, x]));
          if (!byId.has(set.parent)) return fail(i, 'edit-not-found', { kind: 'group', uid: set.parent });
          for (let cur: string | undefined = set.parent, n = 0; cur && n <= groups.length; cur = byId.get(cur)?.parent, n++)
            if (cur === (set.id ?? g.id)) return fail(i, 'group-cycle', { cycle: `${g.id} → ${set.parent}` });
        }
        patchObject(i, g as unknown as Record<string, unknown>, set as Record<string, unknown>, GROUP_FIELDS, 'group');
        return;
      }
      case 'group.reorder': {
        const groups = doc.groups ?? [];
        const parentKey = op.parent === null ? undefined : groups.find((x) => x.uid === real(op.parent as string))?.id;
        if (op.parent !== null && !parentKey) return fail(i, 'edit-not-found', { kind: 'group', uid: op.parent });
        const siblings = groups.filter((x) => (x.parent ?? undefined) === parentKey);
        const order = op.order.map(real);
        if (order.length !== siblings.length || !siblings.every((x) => order.includes(x.uid)) || new Set(order).size !== order.length) return fail(i, 'edit-invalid', { field: 'order', kind: 'group' });
        order.forEach((u, n) => {
          const g = groups.find((x) => x.uid === u);
          if (g) g.order = n + 1;
        });
        return;
      }
      case 'group.delete': {
        const groups = doc.groups ?? [];
        const g = groups.find((x) => x.uid === real(op.uid));
        if (!g) return fail(i, 'edit-not-found', { kind: 'group', uid: op.uid });
        for (const l of doc.lines)
          for (const st of l.steps)
            if (st.group === g.id) {
              if (g.parent) st.group = g.parent;
              else delete st.group;
            }
        for (const sub of groups)
          if (sub.parent === g.id) {
            if (g.parent) sub.parent = g.parent;
            else delete sub.parent;
          }
        doc.groups = groups.filter((x) => x.uid !== g.uid);
        if (!doc.groups.length) delete doc.groups;
        return;
      }
    }
  });
  return { document: doc, issues, uidMap, deletedSteps, deletedLines };
}

/** References to a key that detaching cannot remove (dates computed from it): owners' keys */
export function remainingReferences(doc: PlanDocument, key: string): string[] {
  const probe = structuredClone(doc);
  detachKey(probe, key);
  return referencesTo(probe, key);
}
