import { DELIVERY_ID_PATTERN, FILE_LIMITS, FORMAT_VERSION, UID_PATTERN, YAML_PARTS } from '@plan/config';
import type { Issue } from '../issues.ts';
import type { SourcePath } from '../model.ts';
import type { Ctx } from './ctx.ts';
import { countDeclaredNodes } from './limits.ts';
import { normalizeYamlFileName } from './names.ts';
import { isPlainObject } from './normalize.ts';

/**
 * A plan delivered in several files (APP_YAML_NOMBRES, APP_YAML_COMBINAR).
 *
 * Names: one file can have any name ending in .yaml or .yml; several files are the parts of one
 * plan, «<name>.part1.yaml», «<name>.part2.yml»… (.yaml and .yml can be mixed; names are compared
 * without case), all with the same name before «.part», numbered from 1 without gaps or repeats.
 * They are put in the order of their number (never the alphabetical one, nor the order chosen).
 *
 * Combination: every part is a complete document (format and plan in each). The parts must agree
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
  | { code: 'upload-name-collision'; params: { name: string; other: string } }
  | { code: 'upload-names'; params: { name: string; base: string } }
  | { code: 'upload-parts'; params: { missing?: string; duplicate?: string; detail?: string; max?: number } };

const PART_NAME = /^(.*)\.part0*(\d{1,6})\.ya?ml$/i;

/** A YAML file name: .yaml or .yml in any case, also «x.yaml.txt» (AP2_YAML_TXT: only the last .txt is removed) */
export const isYamlName = (name: string): boolean => normalizeYamlFileName(name).ok;

/** Number of a part («plan.part3.yaml», also «plan.part3.yaml.txt» → 3), or null */
export function partNumber(name: string): { base: string; n: number } | null {
  const norm = normalizeYamlFileName(name);
  const m = PART_NAME.exec(norm.ok ? norm.name : name.trim());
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
  // AP2_YAML_TXT: names are normalized first (x.yaml.txt → x.yaml); two names that become the same one collide
  const seen = new Map<string, string>();
  for (const f of files) {
    const n = normalizeYamlFileName(f.name);
    if (!n.ok) return { ok: false, problem: { code: 'upload-extension', params: { name: f.name } } };
    const key = n.name.toLowerCase();
    const other = seen.get(key);
    if (other !== undefined) return { ok: false, problem: { code: 'upload-name-collision', params: { name: f.name, other } } };
    seen.set(key, f.name);
  }
  if (!files.length) return { ok: false, problem: { code: 'upload-parts', params: { detail: '0' } } };
  if (files.length > YAML_PARTS.max) return { ok: false, problem: { code: 'upload-parts', params: { max: YAML_PARTS.max, detail: `${files.length} > ${YAML_PARTS.max}` } } };
  if (files.length === 1) {
    // One file needs no «.partN»; «plan.part3.yaml» alone lacks the parts before it
    const p = partNumber((files[0] as T).name);
    if (p && p.n !== 1) return { ok: false, problem: { code: 'upload-parts', params: { missing: ranges(Array.from({ length: p.n - 1 }, (_, i) => i + 1)) } } };
    return { ok: true, files: [...files], split: false };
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
      if (d[key] === undefined) return;
      const from = rootFrom.get(key);
      if (from === undefined) {
        out[key] = d[key];
        rootFrom.set(key, k);
      } else if (!same(d[key], out[key])) conflict(k, from, key, [key], d[key], out[key]);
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
  const unite = (key: 'tabs' | 'timeline' | 'groups', label: string): At[] => {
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
  const groupAt = unite('groups', 'group');

  // Explicit deletions of an update (v0.8.1): all of them, once per uid
  const removeAt: At[] = [];
  const removals: unknown[] = [];
  const removedUids = new Set<string>();
  docs.forEach((d, k) => {
    const list = d['delete'];
    if (!Array.isArray(list)) return;
    list.forEach((v, j) => {
      const uid = isPlainObject(v) ? text(v['uid']) : '';
      if (uid && removedUids.has(uid)) return;
      if (uid) removedUids.add(uid);
      removals.push(v);
      removeAt.push({ part: k, index: j });
    });
  });
  if (removals.length) out['delete'] = removals;

  // Private sections (owner-only): the lists of every part, in order
  const priv: Record<string, unknown[]> = {};
  docs.forEach((d) => {
    const p = d['private'];
    if (!isPlainObject(p)) return;
    for (const [key, v] of Object.entries(p)) if (Array.isArray(v)) priv[key] = [...(priv[key] ?? []), ...v];
  });
  if (Object.keys(priv).length) out['private'] = priv;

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
    const lists: Record<string, At[]> = { tabs: tabAt, timeline: timelineAt, groups: groupAt, delete: removeAt };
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

/* ───────────── v0.8.1: header and footer of every part (AP2_YAML_PARTES_FORMATO) ───────────── */

/**
 * A delivery in several files (format 8). Every part is a complete, valid YAML document:
 *
 *   format: 8
 *   part: { plan: <plan uid>, delivery: <id>, name: plan, index: 2, total: 3 }   # header
 *   plan: { uid: <plan uid>, title: … }      # the data of the plan (may be repeated in every part)
 *   lines: [ … whole elements … ]             # a line may continue in another part (same uid)
 *   end: { delivery: <id>, index: 2, total: 3, steps: 120, lines: 4 }            # footer: LAST key
 *
 * Integrity without a hash: the footer repeats the identity of the part and counts the step entries
 * (and optionally the lines) written in it. A file cut anywhere loses its footer, or its counts no
 * longer match: the delivery is refused (part-footer-missing / part-count-mismatch). No hash is used,
 * so there are no canonical bytes to agree on.
 *
 * Checks of a delivery: every part has a header and a footer; same plan uid and delivery id in all
 * of them (part-foreign), same base name and total (part-header-invalid), format 8 in every part
 * (part-version-mixed), the file name «<name>.part<index>.yaml» matching the header
 * (part-name-mismatch; «x.part2.yaml.txt» counts as «x.part2.yaml»), every index from 1 to total
 * exactly once (part-missing, part-repeated), and FILE_LIMITS.nodesPerFile per part
 * (file-nodes-exceeded). The parts are ordered by their internal index. A single file may also carry
 * a header (total: 1); a single file without one is an ordinary plan. Small parts are fine even when
 * the plan would fit in one file.
 */

export interface PartHeader {
  plan: string;
  delivery: string;
  name: string;
  index: number;
  total: number;
}

export interface PartFooter {
  delivery: string;
  index: number;
  total: number;
  steps: number;
  lines: number | null;
}

export interface PartEnvelope {
  header: PartHeader | null;
  footer: PartFooter | null;
  /** The footer is the last key of the file */
  footerLast: boolean;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/** Header and footer of one part (as normalized), without judging them */
export function readPartEnvelope(doc: Record<string, unknown>): PartEnvelope {
  const h = doc['part'];
  const f = doc['end'];
  const keys = Object.keys(doc).filter((k) => doc[k] !== undefined);
  const header: PartHeader | null = isPlainObject(h) ? { plan: text(h['plan']), delivery: text(h['delivery']), name: text(h['name']), index: num(h['index']) ?? 0, total: num(h['total']) ?? 0 } : null;
  const footer: PartFooter | null = isPlainObject(f) ? { delivery: text(f['delivery']), index: num(f['index']) ?? 0, total: num(f['total']) ?? 0, steps: num(f['steps']) ?? -1, lines: num(f['lines']) } : null;
  return { header, footer, footerLast: keys[keys.length - 1] === 'end' };
}

export interface DeliveryInfo {
  plan: string;
  delivery: string;
  name: string;
  total: number;
}

/**
 * Checks the envelopes of a delivery (issues name the file; their paths point into it) and returns
 * the order of the parts by internal index. `docs[k]` is the normalized document of file `names[k]`.
 */
export function checkPartEnvelopes(docs: ReadonlyArray<Record<string, unknown>>, names: readonly string[], ctx: Ctx, partOf: WeakMap<Issue, number>): { order: number[]; delivery: DeliveryInfo | null; ok: boolean } {
  const before = ctx.issues.length;
  const err = (k: number, code: Parameters<Ctx['issue']>[1], params: Record<string, string | number>, path: SourcePath) => {
    const it = ctx.issue('error', code, { file: names[k] ?? '', ...params }, path);
    partOf.set(it, k);
  };
  const envs = docs.map(readPartEnvelope);
  const anyHeader = envs.some((e) => e.header || e.footer);
  // A single file without header: an ordinary plan (still limited per file)
  if (docs.length === 1 && !anyHeader) return { order: [0], delivery: null, ok: true };
  const first = envs.find((e) => e.header)?.header ?? null;
  envs.forEach((e, k) => {
    const d = docs[k] as Record<string, unknown>;
    if (d['format'] !== FORMAT_VERSION) err(k, 'part-version-mixed', { found: String(d['format'] ?? '∅'), version: FORMAT_VERSION }, ['format']);
    if (!e.header) {
      err(k, 'part-header-missing', {}, []);
      return;
    }
    const h = e.header;
    if (!UID_PATTERN.test(h.plan)) err(k, 'part-header-invalid', { field: 'plan', value: h.plan.slice(0, 70) }, ['part', 'plan']);
    if (!DELIVERY_ID_PATTERN.test(h.delivery)) err(k, 'part-header-invalid', { field: 'delivery', value: h.delivery.slice(0, 70) }, ['part', 'delivery']);
    if (!h.name) err(k, 'part-header-invalid', { field: 'name', value: '' }, ['part', 'name']);
    if (h.total < 1 || h.total > FILE_LIMITS.partsMax) err(k, 'part-header-invalid', { field: 'total', value: h.total }, ['part', 'total']);
    if (h.index < 1 || h.index > h.total) err(k, 'part-header-invalid', { field: 'index', value: h.index }, ['part', 'index']);
    const planUid = isPlainObject(d['plan']) ? text(d['plan']['uid']) : '';
    if (first && k !== envs.findIndex((x) => x.header)) {
      if (h.plan !== first.plan) err(k, 'part-foreign', { field: 'plan', value: h.plan.slice(0, 70), expected: first.plan }, ['part', 'plan']);
      else if (h.delivery !== first.delivery) err(k, 'part-foreign', { field: 'delivery', value: h.delivery, expected: first.delivery }, ['part', 'delivery']);
      if (h.name.toLowerCase() !== first.name.toLowerCase()) err(k, 'part-header-invalid', { field: 'name', value: h.name, expected: first.name }, ['part', 'name']);
      if (h.total !== first.total) err(k, 'part-header-invalid', { field: 'total', value: h.total, expected: first.total }, ['part', 'total']);
    }
    if (planUid && planUid !== h.plan) err(k, 'part-foreign', { field: 'plan', value: planUid.slice(0, 70), expected: h.plan }, ['plan', 'uid']);
    // The name of the file must say the same as the header (x.yaml.txt counts as x.yaml)
    const pn = partNumber(names[k] ?? '');
    if (h.total > 1 || pn) {
      if (!pn || pn.n !== h.index || pn.base.toLowerCase() !== h.name.toLowerCase()) err(k, 'part-name-mismatch', { index: h.index, expected: `${h.name}.part${h.index}.yaml` }, ['part', 'index']);
    }
    // Footer: present, last, the same identity, and the counts of what the part really contains
    if (!e.footer || !e.footerLast) {
      err(k, 'part-footer-missing', {}, e.footer ? ['end'] : []);
      return;
    }
    const f = e.footer;
    if (f.delivery !== h.delivery) err(k, 'part-footer-mismatch', { field: 'delivery', value: f.delivery, expected: h.delivery }, ['end', 'delivery']);
    if (f.index !== h.index) err(k, 'part-footer-mismatch', { field: 'index', value: f.index, expected: h.index }, ['end', 'index']);
    if (f.total !== h.total) err(k, 'part-footer-mismatch', { field: 'total', value: f.total, expected: h.total }, ['end', 'total']);
    const counted = countDeclaredNodes(d);
    if (f.steps !== counted.steps) err(k, 'part-count-mismatch', { what: 'steps', declared: f.steps, found: counted.steps }, ['end', 'steps']);
    if (f.lines !== null && f.lines !== counted.lines) err(k, 'part-count-mismatch', { what: 'lines', declared: f.lines, found: counted.lines }, ['end', 'lines']);
  });
  // Every index exactly once
  const total = first?.total ?? 0;
  const byIndex = new Map<number, number>();
  envs.forEach((e, k) => {
    if (!e.header || e.header.index < 1) return;
    const prev = byIndex.get(e.header.index);
    if (prev !== undefined) err(k, 'part-repeated', { index: e.header.index, other: names[prev] ?? '' }, ['part', 'index']);
    else byIndex.set(e.header.index, k);
  });
  if (total >= 1) {
    const missing = Array.from({ length: total }, (_, i) => i + 1).filter((i) => !byIndex.has(i));
    if (missing.length) {
      const it = ctx.issue('error', 'part-missing', { missing: ranges(missing), total }, undefined);
      partOf.set(it, 0);
    }
  }
  const ok = ctx.issues.length === before;
  const order = ok ? [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, k]) => k) : docs.map((_, k) => k);
  return { order, delivery: first ? { plan: first.plan, delivery: first.delivery, name: first.name, total: first.total } : null, ok };
}

/** Removes the header and footer of a part (they are not plan data) */
export function stripPartEnvelope(doc: Record<string, unknown>): Record<string, unknown> {
  const { part: _part, end: _end, ...rest } = doc;
  return rest;
}

/* ───────────── v0.8.1: splitting a plan into parts (exporter, AP2_YAML_PARTES_FORMATO) ───────────── */

export interface SplitOptions {
  /** Base name of the files («plan» → plan.part1.yaml…) */
  name: string;
  /** Identifier of the delivery (DELIVERY_ID_PATTERN) */
  delivery: string;
  /** Most nodes (step entries + groups) per part; default ASSISTANT_NODES_PER_FILE-like limits are the caller's choice */
  maxNodesPerPart: number;
}

/**
 * Splits a plan document into parts by whole elements: the root data (plan, tabs, groups, context
 * dates) goes in part 1 and the plan data is repeated in every part; lines are cut between whole
 * steps, a line continuing in the next part with the same uid, key and name (its other fields only
 * in its first part). Every part gets its header and footer. The result, joined back, is the same
 * plan (the same preview as the single file).
 */
export function splitPlanIntoParts(doc: Record<string, unknown>, opts: SplitOptions): Array<Record<string, unknown>> {
  const max = Math.max(1, Math.floor(opts.maxNodesPerPart));
  const plan = isPlainObject(doc['plan']) ? doc['plan'] : {};
  const planUid = text(plan['uid']);
  const lines = (Array.isArray(doc['lines']) ? doc['lines'] : []).filter(isPlainObject);
  const groups = Array.isArray(doc['groups']) ? doc['groups'] : [];
  type Chunk = { lines: Array<Record<string, unknown>>; nodes: number; first: boolean };
  const chunks: Chunk[] = [{ lines: [], nodes: groups.length, first: true }];
  let cur = chunks[0] as Chunk;
  for (const line of lines) {
    const steps = Array.isArray(line['steps']) ? line['steps'] : [];
    let i = 0;
    let firstPiece = true;
    do {
      if (cur.nodes >= max) {
        cur = { lines: [], nodes: 0, first: false };
        chunks.push(cur);
      }
      const room = max - cur.nodes;
      const piece = steps.slice(i, i + room);
      const { steps: _s, ...fields } = line;
      const head = firstPiece ? fields : { uid: line['uid'], id: line['id'], name: line['name'] };
      cur.lines.push({ ...head, steps: piece });
      cur.nodes += piece.length;
      i += piece.length;
      firstPiece = false;
    } while (i < steps.length);
  }
  const total = chunks.length;
  return chunks.map((c, k) => {
    const index = k + 1;
    const body: Record<string, unknown> = { format: doc['format'] ?? FORMAT_VERSION, part: { plan: planUid, delivery: opts.delivery, name: opts.name, index, total } };
    for (const [key, v] of Object.entries(doc)) {
      if (key === 'format' || key === 'part' || key === 'end' || key === 'lines') continue;
      if (key === 'plan') body[key] = v;
      else if (c.first) body[key] = v;
    }
    body['lines'] = c.lines;
    const stepCount = c.lines.reduce((n, l) => n + (Array.isArray(l['steps']) ? l['steps'].length : 0), 0);
    body['end'] = { delivery: opts.delivery, index, total, steps: stepCount, lines: c.lines.length };
    return body;
  });
}
