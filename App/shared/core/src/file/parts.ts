import { FORMAT_VERSION, YAML_PARTS } from '@plan/config';
import type { Issue } from '../issues.ts';
import type { SourcePath } from '../model.ts';
import { isUid } from '../uid.ts';
import type { Ctx } from './ctx.ts';
import { isPlainObject } from './normalize.ts';
import { PART_DELIVERY_PATTERN, PART_SPEC } from './spec.ts';

/**
 * A plan delivered in several files (APP_YAML_NOMBRES, APP_YAML_COMBINAR).
 *
 * Names: one file can have any name ending in .yaml or .yml; several files are the parts of one
 * plan, «<name>.part1.yaml», «<name>.part2.yml»… (.yaml and .yml can be mixed; names are compared
 * without case), all with the same name before «.part», numbered from 1 without gaps or repeats.
 * They are put in the order of their number (never the alphabetical one, nor the order chosen).
 *
 * Combination: every part is a complete document with matching `part` and `end_part` envelopes.
 * The header identifies the delivery and the declared entry count. The parts must agree
 * on everything they share: format, mode, the data of the plan (its uid is its identity), tabs,
 * context dates and the data of a line split between files; a line split between files gets the
 * steps of every part, in order. Anything that disagrees, or a step written twice, is reported
 * (naming both files), never settled silently. References between parts are checked afterwards,
 * on the combined plan, so a step may require one written in another file.
 */

export interface PartFile {
  name: string;
  text: string;
}

export type PartNameProblem =
  | { code: 'upload-extension'; params: { name: string } }
  | { code: 'upload-names'; params: { name: string; base: string } }
  | { code: 'upload-parts'; params: { missing?: string; duplicate?: string; detail?: string; max?: number } };

const YAML_NAME = /\.ya?ml$/i;
const PART_NAME = /^(.*)\.part0*(\d{1,6})\.ya?ml$/i;
const DELIVERY_ID = new RegExp(PART_DELIVERY_PATTERN);
const ENVELOPE_FIELDS = Object.keys(PART_SPEC.fields);

export const normalizeYamlName = (name: string): string => name.trim().replace(/(\.ya?ml)\.txt$/i, "$1");
export const isYamlName = (name: string): boolean => YAML_NAME.test(normalizeYamlName(name));

/** Number of a part («plan.part3.yaml» → 3), or null */
export function partNumber(name: string): { base: string; n: number } | null {
  const m = PART_NAME.exec(normalizeYamlName(name));
  if (!m) return null;
  return { base: (m[1] ?? '').normalize('NFC'), n: Number(m[2]) };
}

/** Numbers as a short list: 2, 4, 6–9 */
function ranges(ns: number[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < ns.length) {
    let j = i;
    while (j + 1 < ns.length && (ns[j + 1] as number) === (ns[j] as number) + 1) j++;
    out.push(j - i >= 2 ? `${ns[i]}–${ns[j]}` : ns.slice(i, j + 1).join(', '));
    i = j + 1;
  }
  return out.join(', ');
}

/** Checks the names of a delivery and puts the parts in order (the same rules in the browser and the API) */
export function orderParts<T extends { name: string }>(files: readonly T[]): { ok: true; files: T[]; split: boolean } | { ok: false; problem: PartNameProblem } {
  if (new Set(files.map((f) => normalizeYamlName(f.name).toLowerCase())).size !== files.length) return { ok: false, problem: { code: "upload-parts", params: { detail: "duplicate normalized file names" } } };
  for (const f of files) if (!isYamlName(f.name)) return { ok: false, problem: { code: 'upload-extension', params: { name: f.name } } };
  if (!files.length) return { ok: false, problem: { code: 'upload-parts', params: { detail: '0' } } };
  if (files.length > YAML_PARTS.max) return { ok: false, problem: { code: 'upload-parts', params: { max: YAML_PARTS.max, detail: `${files.length} > ${YAML_PARTS.max}` } } };
  for (const f of files) {
    const part = partNumber(f.name);
    if (part && (part.n < 1 || part.n > YAML_PARTS.max)) return { ok: false, problem: { code: 'upload-parts', params: { max: YAML_PARTS.max, detail: f.name } } };
  }
  if (files.length === 1) {
    // One file needs no «.partN»; «plan.part3.yaml» alone lacks the parts before it
    const p = partNumber((files[0] as T).name);
    if (p && p.n !== 1) return { ok: false, problem: { code: 'upload-parts', params: { missing: ranges(Array.from({ length: p.n - 1 }, (_, i) => i + 1)) } } };
    return { ok: true, files: [...files], split: !!p };
  }
  const numbered = files.map((f) => ({ f, p: partNumber(f.name) }));
  const first = numbered.find((x) => x.p)?.p;
  const base = first?.base ?? '';
  for (const x of numbered) {
    if (!x.p || x.p.base.toLowerCase() !== base.toLowerCase()) return { ok: false, problem: { code: 'upload-names', params: { name: x.f.name, base: base || 'plan' } } };
  }
  const counts = new Map<number, number>();
  for (const x of numbered) counts.set(x.p?.n ?? 0, (counts.get(x.p?.n ?? 0) ?? 0) + 1);
  const duplicate = [...counts].filter(([, c]) => c > 1).map(([n]) => n).sort((a, b) => a - b);
  const top = Math.max(...counts.keys());
  const missing = Array.from({ length: top }, (_, i) => i + 1).filter((n) => !counts.has(n));
  if (duplicate.length || missing.length || counts.has(0))
    return { ok: false, problem: { code: 'upload-parts', params: { ...(missing.length ? { missing: ranges(missing) } : {}), ...(duplicate.length ? { duplicate: ranges(duplicate) } : {}) } } };
  return { ok: true, files: numbered.sort((a, b) => (a.p?.n ?? 0) - (b.p?.n ?? 0)).map((x) => x.f), split: true };
}

/* ───────────── Combination ───────────── */

interface At {
  part: number;
  /** Index of the item in that part (line, tab, date…) */
  index: number;
}

export interface Combined {
  doc: Record<string, unknown>;
  /** A path of the combined document → the part and the path inside it (to locate a problem) */
  source: (path: SourcePath) => { part: number; path: SourcePath } | null;
  /** Problems found while combining, with the part they belong to */
  partOf: WeakMap<Issue, number>;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const identity = (v: unknown): string => (isPlainObject(v) ? text(v['uid']) || text(v['id']) : '');

/** Same value (order of keys does not matter) */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
  }
  return false;
}

const short = (v: unknown): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v) ?? '';
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
};

export function countDeclarations(doc: Record<string, unknown>): number {
  return Array.isArray(doc.lines)
    ? doc.lines.reduce((total: number, line: unknown) => total + (isPlainObject(line) && Array.isArray(line.steps) ? line.steps.length : 0), 0)
    : 0;
}

export interface PartEnvelope {
  format: number;
  plan_uid: string;
  delivery: string;
  base: string;
  index: number;
  total: number;
  declarations: number;
}

/** Validates one complete part before any graph or merged document is built. */
export function checkPartEnvelope(raw: Record<string, unknown>, name: string, count: number, documents: number, ctx: Ctx): PartEnvelope | null {
  const numbered = partNumber(name);
  const invalid = (field: string, actual: unknown, allowed: string): null => {
    const value = typeof actual === 'object' ? (actual === null ? 'null' : '') : String(actual ?? '').slice(0, 60);
    ctx.issue('error', 'value-not-allowed', { field, value, allowed }, field.split('.'));
    return null;
  };
  if (!numbered) return invalid('part', name, '<base>.partN.yaml, <base>.partN.yml');
  if (documents !== 1) return invalid('part', documents, '1 YAML document');
  const keys = Object.keys(raw);
  const header = raw.part;
  const footer = raw.end_part;
  if (keys[0] !== 'format' || keys[1] !== 'part' || !isPlainObject(header)) return invalid('part', header, 'format, then part');
  if (keys.at(-1) !== 'end_part' || !isPlainObject(footer) || Object.keys(header).length !== ENVELOPE_FIELDS.length || Object.keys(footer).length !== ENVELOPE_FIELDS.length || ENVELOPE_FIELDS.some((field) => header[field] !== footer[field])) {
    return invalid('end_part', footer, 'an identical copy of part as the last key');
  }
  const { format, plan_uid, delivery, base, index, total, declarations } = header;
  if (format !== FORMAT_VERSION) return invalid('part.format', format, String(FORMAT_VERSION));
  if (!isUid(plan_uid) || !isPlainObject(raw.plan) || plan_uid !== raw.plan.uid) return invalid('part.plan_uid', plan_uid, 'the 64-character plan.uid');
  if (typeof delivery !== 'string' || !DELIVERY_ID.test(delivery)) return invalid('part.delivery', delivery, PART_DELIVERY_PATTERN);
  if (typeof base !== 'string' || base.normalize('NFC').toLowerCase() !== numbered.base.toLowerCase()) return invalid('part.base', base, numbered.base);
  if (index !== numbered.n) return invalid('part.index', index, String(numbered.n));
  if (total !== count) return invalid('part.total', total, String(count));
  const expectedDeclarations = countDeclarations(raw);
  if (declarations !== expectedDeclarations) return invalid('part.declarations', declarations, String(expectedDeclarations));
  return { format, plan_uid, delivery, base, index, total, declarations };
}

export function combineParts(docs: ReadonlyArray<Record<string, unknown>>, names: readonly string[], ctx: Ctx): Combined {
  const partOf = new WeakMap<Issue, number>();
  const conflict = (part: number, other: number, what: string, path: SourcePath, value?: unknown, expected?: unknown) => {
    const it = ctx.issue('error', 'part-conflict', { what, file: names[part] ?? '', other: names[other] ?? '', value: short(value), expected: short(expected) }, path);
    partOf.set(it, part);
  };
  const out: Record<string, unknown> = {};
  const rootFrom = new Map<string, number>();

  // Format and mode: one value for every part that writes them
  for (const key of ['format', 'mode']) {
    docs.forEach((d, k) => {
      const value = key === 'mode' ? (d[key] ?? 'full') : d[key];
      if (value === undefined) return;
      const from = rootFrom.get(key);
      if (from === undefined) {
        out[key] = value;
        rootFrom.set(key, k);
      } else if (!same(value, out[key])) conflict(k, from, key, [key], value, out[key]);
    });
  }

  // The data of the plan: every part may repeat it; what two parts write must agree
  const plan: Record<string, unknown> = {};
  const planFrom = new Map<string, number>();
  docs.forEach((d, k) => {
    const p = d['plan'];
    if (!isPlainObject(p)) return;
    if (!rootFrom.has('plan')) rootFrom.set('plan', k);
    for (const [key, v] of Object.entries(p)) {
      if (v === undefined) continue;
      const from = planFrom.get(key);
      if (from === undefined) {
        plan[key] = v;
        planFrom.set(key, k);
      } else if (!same(v, plan[key])) conflict(k, from, `plan.${key}`, ['plan', key], v, plan[key]);
    }
  });
  if (rootFrom.has('plan')) out['plan'] = plan;

  /** Lists of items with an identity (tabs, context dates): the same item in two parts must be the same */
  const unite = (key: 'tabs' | 'timeline', label: string): At[] => {
    const at: At[] = [];
    const items: unknown[] = [];
    const byId = new Map<string, number>();
    let present = false;
    docs.forEach((d, k) => {
      const list = d[key];
      if (!Array.isArray(list)) return;
      present = true;
      list.forEach((item, j) => {
        const id = identity(item);
        const seen = id ? byId.get(id) : items.findIndex((x) => same(x, item));
        if (seen !== undefined && seen >= 0) {
          if (!same(items[seen], item)) conflict(k, (at[seen] as At).part, `${label} ${id}`, [key, j], item, items[seen]);
          return;
        }
        if (id) byId.set(id, items.length);
        items.push(item);
        at.push({ part: k, index: j });
      });
    });
    if (present) out[key] = items;
    return at;
  };
  const tabAt = unite('tabs', 'tab');
  const timelineAt = unite('timeline', 'timeline');

  // Lines to delete (mode: lines): all of them, once
  const removeAt: At[] = [];
  const removals: string[] = [];
  docs.forEach((d, k) => {
    const list = d['remove_lines'];
    if (!Array.isArray(list)) return;
    list.forEach((v, j) => {
      const s = text(v);
      if (!s || removals.includes(s)) return;
      removals.push(s);
      removeAt.push({ part: k, index: j });
    });
  });
  if (removals.length) out['remove_lines'] = removals;

  // Lines: a line split between parts gets the steps of every part, in order
  const lines: Array<Record<string, unknown>> = [];
  const lineAt: At[] = [];
  const fieldAt: Array<Map<string, At>> = [];
  const stepAt: Array<Array<{ part: number; line: number; index: number }>> = [];
  const lineById = new Map<string, number>();
  let hasLines = false;
  docs.forEach((d, k) => {
    const list = d['lines'];
    if (!Array.isArray(list)) return;
    hasLines = true;
    list.forEach((line, j) => {
      if (!isPlainObject(line)) {
        // Kept as it is: the validation reports it in its own part
        lines.push(line as Record<string, unknown>);
        lineAt.push({ part: k, index: j });
        fieldAt.push(new Map());
        stepAt.push([]);
        return;
      }
      const id = identity(line);
      const steps = Array.isArray(line['steps']) ? line['steps'] : [];
      const seen = id ? lineById.get(id) : undefined;
      if (seen === undefined) {
        const copy: Record<string, unknown> = { ...line, steps: [...steps] };
        if (line['steps'] !== undefined && !Array.isArray(line['steps'])) copy['steps'] = line['steps'];
        if (id) lineById.set(id, lines.length);
        lines.push(copy);
        lineAt.push({ part: k, index: j });
        fieldAt.push(new Map());
        stepAt.push(steps.map((_, s) => ({ part: k, line: j, index: s })));
        return;
      }
      const target = lines[seen] as Record<string, unknown>;
      const from = (lineAt[seen] as At).part;
      for (const [key, v] of Object.entries(line)) {
        if (key === 'steps' || v === undefined) continue;
        if (target[key] === undefined) {
          target[key] = v;
          fieldAt[seen]?.set(key, { part: k, index: j });
        } else if (!same(target[key], v)) conflict(k, fieldAt[seen]?.get(key)?.part ?? from, `line ${id}.${key}`, ['lines', j, key], v, target[key]);
      }
      const into = Array.isArray(target['steps']) ? (target['steps'] as unknown[]) : [];
      target['steps'] = into;
      const known = new Map<string, number>();
      into.forEach((st, s) => {
        const sid = identity(st);
        if (sid) known.set(sid, s);
      });
      steps.forEach((st, s) => {
        const sid = identity(st);
        const dup = sid ? known.get(sid) : undefined;
        if (dup !== undefined) {
          const it = ctx.issue('error', 'part-duplicate', { what: `${id}.${sid}`, file: names[k] ?? '', other: names[stepAt[seen]?.[dup]?.part ?? from] ?? '' }, ['lines', j, 'steps', s]);
          partOf.set(it, k);
          return;
        }
        if (sid) known.set(sid, into.length);
        into.push(st);
        stepAt[seen]?.push({ part: k, line: j, index: s });
      });
    });
  });
  if (hasLines) out['lines'] = lines;

  const source = (path: SourcePath): { part: number; path: SourcePath } | null => {
    const [head, i, ...rest] = path;
    if (head === 'lines' && typeof i === 'number') {
      const [field, s, ...tail] = rest;
      if (field === 'steps' && typeof s === 'number') {
        const st = stepAt[i]?.[s];
        return st ? { part: st.part, path: ['lines', st.line, 'steps', st.index, ...tail] } : null;
      }
      const f = typeof field === 'string' ? fieldAt[i]?.get(field) : undefined;
      const at = f ?? lineAt[i];
      return at ? { part: at.part, path: ['lines', at.index, ...rest] } : null;
    }
    const lists: Record<string, At[]> = { tabs: tabAt, timeline: timelineAt, remove_lines: removeAt };
    if (typeof head === 'string' && lists[head] && typeof i === 'number') {
      const at = lists[head]?.[i];
      return at ? { part: at.part, path: [head, at.index, ...rest] } : null;
    }
    if (head === 'plan') {
      const part = typeof i === 'string' ? (planFrom.get(i) ?? rootFrom.get('plan')) : rootFrom.get('plan');
      return part === undefined ? null : { part, path };
    }
    if (typeof head === 'string') {
      const part = rootFrom.get(head);
      return part === undefined ? { part: 0, path } : { part, path };
    }
    return null;
  };

  return { doc: out, source, partOf };
}
