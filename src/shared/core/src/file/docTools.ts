import type { ChecklistItem, PlanDefinition, SourcePath, TaskDef } from '../model.ts';
import type { DocFix } from './build.ts';
import type { ChecklistItemDoc, LineDoc, PlanDocument, RequirementDoc, StepDoc } from './document.ts';

/**
 * Helpers to read and change a canonical document (used by the loader, the edit operations and
 * the server). They never validate: the result is always passed through the loader.
 */

export function getAt(root: unknown, path: SourcePath): unknown {
  let node: unknown = root;
  for (const seg of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string | number, unknown>)[seg];
  }
  return node;
}

export function setAt(root: unknown, path: SourcePath, value: unknown): void {
  if (!path.length) return;
  let node: unknown = root;
  for (const seg of path.slice(0, -1)) {
    if (node === null || typeof node !== 'object') return;
    const next = (node as Record<string | number, unknown>)[seg];
    if (next === undefined || next === null || typeof next !== 'object') (node as Record<string | number, unknown>)[seg] = {};
    node = (node as Record<string | number, unknown>)[seg];
  }
  if (node && typeof node === 'object') (node as Record<string | number, unknown>)[path[path.length - 1] as string | number] = value;
}

export function applyFixes(doc: unknown, fixes: readonly DocFix[]): void {
  for (const f of fixes) setAt(doc, f.path, f.value);
}

/** Every uid of a plan (AP2_UID_DB: unique across the plan, tabs, groups, lines and steps) */
export function allUids(doc: PlanDocument): Set<string> {
  const out = new Set<string>([doc.plan.uid]);
  for (const t of doc.tabs ?? []) out.add(t.uid);
  for (const g of doc.groups ?? []) out.add(g.uid);
  for (const l of doc.lines) {
    out.add(l.uid);
    for (const s of l.steps) out.add(s.uid);
  }
  return out;
}

export function findLine(doc: PlanDocument, uid: string): { line: LineDoc; index: number } | null {
  const index = doc.lines.findIndex((l) => l.uid === uid);
  const line = doc.lines[index];
  return line ? { line, index } : null;
}

export function findStep(doc: PlanDocument, uid: string): { line: LineDoc; lineIndex: number; step: StepDoc; index: number } | null {
  for (let li = 0; li < doc.lines.length; li++) {
    const line = doc.lines[li] as LineDoc;
    const index = line.steps.findIndex((s) => s.uid === uid);
    const step = line.steps[index];
    if (step) return { line, lineIndex: li, step, index };
  }
  return null;
}

export function stepKeys(doc: PlanDocument): Set<string> {
  return new Set(doc.lines.flatMap((l) => l.steps.map((s) => s.id)));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Opening quote → closing quote (option names inside expressions are quoted) */
const QUOTES: Readonly<Record<string, string>> = { '"': '"', "'": "'", '«': '»', '“': '”' };

/**
 * Replaces whole keys inside a text expression («A and B», «A.end + 2 d»). Quoted text (option
 * names such as «X="Plan B"») is copied as it is, so a key never changes inside a name.
 */
export function renameInText(text: string, from: string, to: string): string {
  const word = new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRe(from)}(?=$|[^\\p{L}\\p{N}_])`, 'gu');
  let out = '';
  let plain = '';
  const flush = () => {
    out += plain.replace(word, (_m, pre: string) => pre + to);
    plain = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const close = QUOTES[ch];
    if (close === undefined) {
      plain += ch;
      continue;
    }
    const end = text.indexOf(close, i + 1);
    if (end < 0) {
      plain += text.slice(i);
      break;
    }
    // Keep the character before the quote with the plain text, so «A="x"» still matches «A»
    flush();
    out += text.slice(i, end + 1);
    i = end;
  }
  flush();
  return out;
}

function renameInReq(r: RequirementDoc | undefined, from: string, to: string): RequirementDoc | undefined {
  if (r === undefined) return undefined;
  if (typeof r === 'string') return renameInText(r, from, to);
  if (Array.isArray(r)) return r.map((x) => renameInReq(x, from, to) as RequirementDoc);
  return {
    ...r,
    ...(r.all !== undefined ? { all: renameInReq(r.all, from, to) } : {}),
    ...(r.any !== undefined ? { any: r.any.map((x) => renameInReq(x, from, to) as RequirementDoc) } : {}),
    ...(r.step !== undefined ? { step: renameInText(r.step, from, to) } : {}),
  };
}

type DateValue = string | string[] | undefined;
const renameDate = (v: DateValue, from: string, to: string): DateValue => (v === undefined ? v : Array.isArray(v) ? v.map((x) => renameInText(x, from, to)) : renameInText(v, from, to));

/** Renames a step key everywhere it is referenced (requirements, dates, goals, notes…) */
export function renameStepKey(doc: PlanDocument, from: string, to: string): void {
  if (from === to) return;
  if (doc.plan.goal === from) doc.plan.goal = to;
  for (const tl of doc.timeline ?? []) {
    if (tl.step === from) tl.step = to;
    tl.date = renameInText(tl.date, from, to);
    if (tl.end) tl.end = renameInText(tl.end, from, to);
  }
  for (const line of doc.lines) {
    if (line.goal === from) line.goal = to;
    for (const s of line.steps) {
      if (s.requires !== undefined) s.requires = renameInReq(s.requires, from, to);
      if (s.blocked_if !== undefined) s.blocked_if = renameInReq(s.blocked_if, from, to);
      if (s.suggested) s.suggested = s.suggested.map((x) => (x === from ? to : x));
      if (s.restarts === from) s.restarts = to;
      if (s.annotates === from) s.annotates = to;
      if (typeof s.date === 'string') s.date = renameInText(s.date, from, to);
      else if (s.date) s.date = { from: renameInText(s.date.from, from, to), ...(s.date.to ? { to: renameInText(s.date.to, from, to) } : {}) };
      s.not_before = renameDate(s.not_before, from, to);
      s.due = renameDate(s.due, from, to);
      s.deadline = renameDate(s.deadline, from, to);
      s.auto_complete = renameDate(s.auto_complete, from, to);
      if (typeof s.expected === 'string') s.expected = renameInText(s.expected, from, to);
      else if (s.expected) s.expected = { ...(s.expected.from ? { from: renameInText(s.expected.from, from, to) } : {}), ...(s.expected.to ? { to: renameInText(s.expected.to, from, to) } : {}) };
      if (s.input && typeof s.input === 'object') {
        if (s.input.min) s.input.min = renameInText(s.input.min, from, to);
        if (s.input.max) s.input.max = renameInText(s.input.max, from, to);
      }
      if (s.options) s.options = s.options.map((o) => (typeof o === 'object' && o.expires ? { ...o, expires: renameInText(o.expires, from, to) } : o));
      // v0.8.1: retry exits and conditions, blocking targets
      if (s.retry) {
        if (s.retry.exit) s.retry.exit = s.retry.exit.map((x) => (x === from ? to : x));
        if (s.retry.until !== undefined) s.retry.until = renameInReq(s.retry.until, from, to);
      }
      if (s.blocks) s.blocks.targets = s.blocks.targets.map((x) => (x === from ? to : x));
    }
  }
}

/** Renames a line key where lines are referenced by key (shared steps) */
export function renameLineKey(doc: PlanDocument, from: string, to: string): void {
  if (from === to) return;
  for (const line of doc.lines)
    for (const s of line.steps) {
      if (s.shared_with) s.shared_with = s.shared_with.map((x) => (x === from ? to : x));
      if (s.blocks) s.blocks.targets = s.blocks.targets.map((x) => (x === from ? to : x));
    }
}

/** Renames a group key where groups are referenced (steps' «group», groups' «parent») */
export function renameGroupKey(doc: PlanDocument, from: string, to: string): void {
  if (from === to) return;
  for (const g of doc.groups ?? []) if (g.parent === from) g.parent = to;
  for (const line of doc.lines) for (const s of line.steps) if (s.group === from) s.group = to;
}

/** Every key a step's fields refer to (to know whether a step can be deleted) */
export function referencesTo(doc: PlanDocument, key: string): string[] {
  const found = new Set<string>();
  const probe = (text: string | undefined, owner: string) => {
    if (text && renameInText(text, key, '\u0000') !== text) found.add(owner);
  };
  const probeReq = (r: RequirementDoc | undefined, owner: string): void => {
    if (r === undefined) return;
    if (typeof r === 'string') return probe(r, owner);
    if (Array.isArray(r)) return r.forEach((x) => probeReq(x, owner));
    probeReq(r.all, owner);
    r.any?.forEach((x) => probeReq(x, owner));
    probe(r.step, owner);
  };
  if (doc.plan.goal === key) found.add('plan');
  for (const line of doc.lines) {
    if (line.goal === key) found.add(line.id);
    for (const s of line.steps) {
      if (s.id === key) continue;
      probeReq(s.requires, s.id);
      probeReq(s.blocked_if, s.id);
      if (s.suggested?.includes(key) || s.restarts === key || s.annotates === key) found.add(s.id);
      if (s.retry?.exit?.includes(key) || s.blocks?.targets.includes(key)) found.add(s.id);
      probeReq(s.retry?.until, s.id);
      const dates = [
        typeof s.date === 'string' ? s.date : s.date ? `${s.date.from} ${s.date.to ?? ''}` : undefined,
        ...[s.not_before, s.due, s.deadline, s.auto_complete].flat(),
        typeof s.expected === 'string' ? s.expected : s.expected ? `${s.expected.from ?? ''} ${s.expected.to ?? ''}` : undefined,
        ...(s.options ?? []).map((o) => (typeof o === 'object' ? o.expires : undefined)),
        ...(s.input && typeof s.input === 'object' ? [s.input.min, s.input.max] : []),
      ];
      for (const d of dates) probe(d, s.id);
    }
  }
  for (const tl of doc.timeline ?? []) {
    if (tl.step === key) found.add('timeline');
    probe(tl.date, 'timeline');
    probe(tl.end, 'timeline');
  }
  return [...found];
}

/** Removes the declared progress («state», and «done» of checklists) of every step: progress lives in the database */
export function stripStates(doc: PlanDocument): void {
  const strip = (items: Array<string | ChecklistItemDoc>): void => {
    for (const i of items)
      if (typeof i === 'object') {
        delete i.done;
        if (i.items) strip(i.items);
      }
  };
  for (const line of doc.lines)
    for (const s of line.steps) {
      delete s.state;
      if (s.checklist) strip(s.checklist);
    }
}

/** A checklist as the document keeps it, with «done» on the items given */
export function checklistDoc(items: readonly ChecklistItem[], done: ReadonlySet<string> = new Set()): ChecklistItemDoc[] {
  return items.map((i) => ({ id: i.id, text: i.text, ...(i.items.length ? { items: checklistDoc(i.items, done) } : done.has(i.id) ? { done: true } : {}) }));
}

/**
 * The checklists of a document in their canonical form (ids, texts, sub-items and the «done» the file
 * declared), from the definition built from it
 */
export function canonicalChecklists(doc: PlanDocument, def: PlanDefinition): void {
  const byKey = new Map<string, TaskDef>();
  for (const t of def.tasks) {
    if (!t.checklist) continue;
    const key = t.series ? t.series.of : t.id;
    if (!byKey.has(key)) byKey.set(key, t);
  }
  for (const line of doc.lines)
    for (const st of line.steps) {
      if (st.checklist === undefined) continue;
      const t = byKey.get(st.id);
      if (!t?.checklist) delete st.checklist;
      else st.checklist = checklistDoc(t.checklist, new Set(t.series ? [] : (t.declared?.checklist ?? [])));
    }
}
