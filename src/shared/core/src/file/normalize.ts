import { levenshtein, suggest, typoDistance } from '../issues.ts';
import { fold } from '../expr/date.ts';
import type { SourcePath } from '../model.ts';
import type { Ctx } from './ctx.ts';
import { isFreeKey, ROOT_PLAN_KEYS, ROOT_SPEC, type ObjectSpec, type Spec } from './spec.ts';

/**
 * Normalization of the plan data (after YAML → JS, or a stored document). Format 5 is strict:
 *  · keys must be exactly the English keys of the specification. Any other key is an error that
 *    names the probable intended key (synonyms, other languages, wrong case, typos), and the file
 *    is rejected: it is never adapted. Keys starting with «x-» or «_» are free and ignored.
 *  · fixed values (types, priorities, modes, booleans…) must be exactly the English values, with
 *    the same kind of error otherwise.
 *  · language-neutral shapes are accepted with a warning: "3" → 3, a single value where a list is
 *    expected, «a, b» for a list of keys, options written as a map, a list of dates (= «A | B»).
 * The trace (`Origin`) lets problems found later point at the original key and line of the YAML.
 */

export interface Origin {
  /** Normalized object → canonical key → key as written */
  keys: WeakMap<object, Map<string, string>>;
  /** Normalized array → original index of each item */
  index: WeakMap<unknown[], number[]>;
}

/**
 * A text value as it is kept, whatever its origin (a YAML file, an edit made in an app, a call to
 * the API): NFC, line breaks as «\n», without control characters (tabs and line breaks stay) nor
 * invisible format characters (zero-width characters, direction marks and overrides, soft hyphens).
 */
const SCALAR_REMOVE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
export function cleanScalar(s: string): string {
  return s.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n').replace(SCALAR_REMOVE, '');
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function normKey(k: string): string {
  return fold(k.normalize('NFC'))
    .trim()
    .replace(/[\s\-.]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

const TRUE_WORDS = new Set(['yes', 'y', 'true', 'on', '1', 'si', 's', 'verdadero', 'x', 'ok', 'oui', 'sim', 'vero']);
const FALSE_WORDS = new Set(['no', 'n', 'false', 'off', '0', 'falso', 'non', 'nao']);

export function toBool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : null;
  if (typeof v !== 'string') return null;
  const w = fold(v.trim()).replace(/[.!]+$/, '');
  if (TRUE_WORDS.has(w)) return true;
  if (FALSE_WORDS.has(w)) return false;
  return null;
}

const WRAP: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['«', '»'],
  ['“', '”'],
  ['”', '”'],
  ['„', '“'],
  ['‘', '’'],
  ['’', '’'],
  ['`', '`'],
];

/** Removes quotes or angle quotes wrapping the whole text */
export function stripQuotes(s: string): string {
  let t = s.trim();
  for (let i = 0; i < 2; i++) {
    const pair = WRAP.find(([a, b]) => t.length >= 2 && t.startsWith(a) && t.endsWith(b));
    if (!pair) break;
    t = t.slice(1, -1).trim();
  }
  return t;
}

/** Short description of a value for messages */
export function describeValue(v: unknown): string {
  if (v === null || v === undefined) return '∅';
  if (Array.isArray(v)) return '[…]';
  if (typeof v === 'object') return '{…}';
  const s = String(v);
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}

/* ───────────── Keys ───────────── */

interface SpecIndex {
  fields: Map<string, string>;
  aliases: Map<string, string>;
}

const INDEX = new WeakMap<ObjectSpec, SpecIndex>();

function indexOf(spec: ObjectSpec): SpecIndex {
  let ix = INDEX.get(spec);
  if (!ix) {
    ix = {
      fields: new Map(Object.keys(spec.fields).map((f) => [normKey(f), f])),
      aliases: new Map(Object.entries(spec.aliases ?? {}).map(([a, c]) => [normKey(a), c])),
    };
    INDEX.set(spec, ix);
  }
  return ix;
}

export type KeyMatch = { key: string; how: 'exact' | 'form' | 'alias' | 'fuzzy' };

/** Written key → key of the specification (or null when it is not recognized) */
export function canonicalKey(k: string, spec: ObjectSpec): KeyMatch | null {
  if (Object.hasOwn(spec.fields, k)) return { key: k, how: 'exact' };
  const nk = normKey(k);
  if (!nk) return null;
  const ix = indexOf(spec);
  const f = ix.fields.get(nk);
  if (f) return { key: f, how: 'form' };
  const a = ix.aliases.get(nk);
  if (a) return { key: a, how: 'alias' };
  const limit = typoDistance(nk.length);
  if (!limit) return null;
  let best: string | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  let tie = false;
  for (const [name, canon] of [...ix.fields, ...ix.aliases]) {
    const d = levenshtein(nk, name);
    if (d < bestD) {
      bestD = d;
      best = canon;
      tie = false;
    } else if (d === bestD && canon !== best) tie = true;
  }
  return best && bestD <= limit && !tie ? { key: best, how: 'fuzzy' } : null;
}

type StringSpec = Extract<Spec, { kind: 'string' }>;

/** Value of a closed list → valid value (accents, case, synonyms, typos) */
export function enumValue(raw: string, spec: StringSpec): { value: string; how: 'exact' | 'form' | 'alias' | 'fuzzy' } | null {
  const list = spec.enum ?? [];
  if (list.includes(raw)) return { value: raw, how: 'exact' };
  const nk = normKey(stripQuotes(raw));
  const byForm = list.find((e) => normKey(e) === nk);
  if (byForm) return { value: byForm, how: 'form' };
  for (const [a, c] of Object.entries(spec.enumAliases ?? {})) if (normKey(a) === nk) return { value: c, how: 'alias' };
  const limit = typoDistance(nk.length);
  if (!limit) return null;
  let best: string | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  let tie = false;
  for (const [name, canon] of [...list.map((e) => [normKey(e), e] as const), ...Object.entries(spec.enumAliases ?? {}).map(([a, c]) => [normKey(a), c] as const)]) {
    const d = levenshtein(nk, name);
    if (d < bestD) {
      bestD = d;
      best = canon;
      tie = false;
    } else if (d === bestD && canon !== best) tie = true;
  }
  return best && bestD <= limit && !tie ? { value: best, how: 'fuzzy' } : null;
}

/* ───────────── Values ───────────── */

interface Walk {
  ctx: Ctx;
  origin: Origin;
}

const fieldName = (path: SourcePath): string => {
  const last = [...path].reverse().find((p) => typeof p === 'string');
  return typeof last === 'string' ? last : '';
};

/** «a, b; c» → [a, b, c] (lists written as one text) */
function splitText(s: string): string[] {
  return s
    .split(/\s*[,;]\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function cleanObject(value: Record<string, unknown>, spec: ObjectSpec, path: SourcePath, w: Walk): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const trace = new Map<string, string>();
  for (const [rawKey, v] of Object.entries(value)) {
    if (isFreeKey(rawKey)) continue;
    const m = canonicalKey(rawKey, spec);
    if (!m) {
      const suggestion = suggest(normKey(rawKey), Object.keys(spec.fields));
      w.ctx.once(`key-unknown:${rawKey}`, 'error', 'key-unknown', suggestion ? { key: rawKey, suggestion } : { key: rawKey }, [...path, rawKey]);
      continue;
    }
    // Synonyms, other languages, other forms and typos are rejected (the value is still read under
    // the intended key, so the rest of the file is checked too)
    if (m.how !== 'exact') w.ctx.once(`key:${rawKey}->${m.key}`, 'error', 'key-not-canonical', { key: rawKey, expected: m.key }, [...path, rawKey]);
    if (out[m.key] !== undefined) continue;
    const cleaned = cleanValue(v, spec.fields[m.key] as Spec, [...path, m.key], w);
    if (cleaned === undefined) continue;
    out[m.key] = cleaned;
    trace.set(m.key, rawKey);
  }
  w.origin.keys.set(out, trace);
  return out;
}

export function cleanValue(value: unknown, spec: Spec, path: SourcePath, w: Walk): unknown {
  if (value === undefined) return undefined;
  const drop = () => {
    w.ctx.issue('error', 'value-dropped', { field: fieldName(path), value: describeValue(value) }, path);
    return undefined;
  };
  switch (spec.kind) {
    case 'any':
      return value;
    case 'object':
      return isPlainObject(value) ? cleanObject(value, spec, path, w) : drop();
    case 'list': {
      let list: unknown[];
      if (Array.isArray(value)) list = value;
      else if (value === null) return undefined;
      else if (typeof value === 'string' && (spec.of.kind === 'string' || spec.of.kind === 'id' || spec.of.kind === 'date' || spec.of.kind === 'union')) {
        list = splitText(value);
        w.ctx.issue('warning', 'value-coerced', { field: fieldName(path), from: describeValue(value), to: `[${list.join(', ')}]` }, path);
      } else list = [value];
      const out: unknown[] = [];
      const index: number[] = [];
      list.forEach((item, i) => {
        const c = cleanValue(item, spec.of, [...path, i], w);
        if (c !== undefined) {
          out.push(c);
          index.push(i);
        }
      });
      w.origin.index.set(out, index);
      return out;
    }
    case 'idList': {
      if (value === null) return undefined;
      const list = Array.isArray(value) ? value : typeof value === 'string' ? splitText(value) : [value];
      return list.filter((x) => typeof x === 'string' || typeof x === 'number').map((x) => cleanScalar(String(x)).trim()).filter(Boolean);
    }
    case 'map': {
      // Options written as a map (name → details) become a list of options
      if (!isPlainObject(value)) return drop();
      const out: unknown[] = [];
      for (const [k, v] of Object.entries(value)) out.push(isPlainObject(v) ? { name: k, ...v } : v === null || v === undefined || v === '' ? k : { name: k, note: String(v) });
      return cleanValue(out, { kind: 'list', desc: spec.desc, of: spec.of }, path, w);
    }
    case 'union': {
      const kinds = spec.of.map((s) => s.kind);
      const pick = (k: Spec['kind']) => spec.of.find((s) => s.kind === k);
      if (isPlainObject(value)) {
        const obj = pick('object') ?? pick('map');
        return obj ? cleanValue(value, obj, path, w) : drop();
      }
      if (Array.isArray(value)) {
        const list = pick('list');
        if (list) return cleanValue(value, list, path, w);
        // Date lists («the first one that exists») are allowed where a date is expected
        if (kinds.includes('date')) return value.filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
        return drop();
      }
      if (typeof value === 'boolean') {
        const b = pick('boolean');
        if (b) return value;
        const s = pick('string');
        return s ? cleanValue(value ? 'true' : 'false', s, path, w) : drop();
      }
      if (typeof value === 'number') {
        const n = pick('number');
        if (n) return cleanValue(value, n, path, w);
      }
      if (value === null) return kinds.includes('any') ? null : undefined;
      const scalar = spec.of.find((s) => s.kind === 'string' || s.kind === 'date' || s.kind === 'duration' || s.kind === 'req' || s.kind === 'id') ?? pick('list');
      return scalar ? cleanValue(value, scalar, path, w) : drop();
    }
    case 'string': {
      if (value === null) return undefined;
      if (typeof value === 'object') return drop();
      // A constant (the format version): never adapted (the builder reports another version, even a number)
      if (spec.fixed) return typeof value === 'string' ? cleanScalar(value) : value;
      const raw = cleanScalar(String(value));
      if (!spec.enum) return raw;
      const m = enumValue(raw, spec);
      if (!m) {
        w.ctx.issue('error', 'value-not-allowed', { field: fieldName(path), value: describeValue(value), allowed: spec.enum.join(', ') }, path);
        return undefined;
      }
      if (m.how !== 'exact') w.ctx.once(`enum:${fieldName(path)}:${raw}`, 'error', 'value-not-canonical', { field: fieldName(path), value: raw, expected: m.value }, path);
      return m.value;
    }
    case 'number': {
      if (value === null) return undefined;
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value.trim().replace(',', '.')) : Number.NaN;
      if (!Number.isFinite(n)) return drop();
      let v = spec.integer ? Math.round(n) : n;
      if (spec.min !== undefined && v < spec.min) v = spec.min;
      if (spec.max !== undefined && v > spec.max) v = spec.max;
      if (v !== n || typeof value !== 'number') w.ctx.issue('warning', 'value-coerced', { field: fieldName(path), from: String(value), to: String(v) }, path);
      return v;
    }
    case 'boolean': {
      if (value === null) return undefined;
      if (typeof value === 'boolean') return value;
      const b = toBool(value);
      if (b === null) return drop();
      if (value === 'true' || value === 'false') {
        w.ctx.issue('warning', 'value-coerced', { field: fieldName(path), from: `"${value}"`, to: value }, path);
        return b;
      }
      // «yes», «sí», «1»…: only true and false are booleans in a plan file
      w.ctx.once(`bool:${fieldName(path)}:${String(value)}`, 'error', 'value-not-canonical', { field: fieldName(path), value: String(value), expected: String(b) }, path);
      return b;
    }
    case 'date':
    case 'duration':
    case 'req':
    case 'id':
    case 'uid': {
      if (value === null) return undefined;
      // A list of dates means «the first of these that exists»: same as «A | B»
      if (spec.kind === 'date' && Array.isArray(value) && value.length && value.every((x) => typeof x === 'string' || typeof x === 'number')) return value.map(String).join(' | ');
      if (typeof value === 'object') return spec.kind === 'req' ? value : drop();
      return typeof value === 'number' && spec.kind !== 'duration' ? String(value) : value;
    }
  }
}

/** Root object → canonical document (still unvalidated: ids, references and dates come later) */
export function normalizeRoot(raw: Record<string, unknown>, ctx: Ctx): { doc: Record<string, unknown>; origin: Origin } {
  const origin: Origin = { keys: new WeakMap(), index: new WeakMap() };
  const w: Walk = { ctx, origin };
  // Plan data written at the root («title: …» next to «lines:») belongs inside «plan»: rejected,
  // naming the right place (and read there, so the rest of the file is checked too)
  const input: Record<string, unknown> = { ...raw };
  const planKeys = new Set<string>(ROOT_PLAN_KEYS);
  for (const [k, v] of Object.entries(raw)) {
    const rootMatch = canonicalKey(k, ROOT_SPEC);
    if (rootMatch) continue;
    const nk = normKey(k);
    const target = [...planKeys].find((p) => normKey(p) === nk);
    if (!target) continue;
    const plan = isPlainObject(input['plan']) ? { ...input['plan'] } : {};
    if (plan[target] === undefined) plan[target] = v;
    input['plan'] = plan;
    delete input[k];
    ctx.issue('error', 'key-not-canonical', { key: k, expected: `plan.${target}` }, [k]);
  }
  const doc = cleanObject(input, ROOT_SPEC, [], w);
  return { doc, origin };
}
