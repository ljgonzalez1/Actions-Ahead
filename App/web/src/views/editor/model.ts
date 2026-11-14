import { all, any, atom, formatReq, parseReqLenient, type ReqExpr } from '@plan/core';
import type { RequirementDoc } from '@plan/core/file';

/**
 * Form values of the editor ↔ document values. Simple values get simple inputs (a day, a day and
 * a time, «3 days after step X»); anything else stays as an expression the user can edit as text.
 */

export const DATE_UNITS = ['min', 'h', 'd', 'bd', 'w', 'mo', 'y'] as const;
export type Unit = (typeof DATE_UNITS)[number];

export type DateMode = 'none' | 'day' | 'time' | 'relative' | 'text';
export interface DateValue {
  mode: DateMode;
  day: string;
  time: string;
  /** relative: step key, its field, sign, amount, unit */
  step: string;
  field: string;
  sign: '+' | '-';
  amount: string;
  unit: Unit;
  text: string;
}

export const EMPTY_DATE: DateValue = { mode: 'none', day: '', time: '', step: '', field: '', sign: '+', amount: '', unit: 'd', text: '' };

const DAY_RE = /^(\d{4}-\d{2}-\d{2})$/;
const TIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/;
const REL_RE = /^([A-Z][A-Z0-9_]*)(?:\.([a-z_]+))?(?:\s*([+-])\s*(\d+(?:\.\d+)?)\s*(min|h|d|bd|w|mo|y))?$/;

export function dateFromDoc(v: string | string[] | undefined | null): DateValue {
  if (v === undefined || v === null || v === '') return { ...EMPTY_DATE };
  if (Array.isArray(v)) return { ...EMPTY_DATE, mode: 'text', text: v.join('; ') };
  const s = String(v).trim();
  let m = DAY_RE.exec(s);
  if (m) return { ...EMPTY_DATE, mode: 'day', day: m[1] ?? '' };
  m = TIME_RE.exec(s);
  if (m) return { ...EMPTY_DATE, mode: 'time', day: m[1] ?? '', time: m[2] ?? '' };
  m = REL_RE.exec(s);
  if (m) return { ...EMPTY_DATE, mode: 'relative', step: m[1] ?? '', field: m[2] ?? '', sign: m[3] === '-' ? '-' : '+', amount: m[4] ?? '', unit: (m[5] as Unit | undefined) ?? 'd' };
  return { ...EMPTY_DATE, mode: 'text', text: s };
}

/** The document value (undefined = no date); several expressions separated by «;» become a list */
export function dateToDoc(d: DateValue): string | string[] | undefined {
  switch (d.mode) {
    case 'none':
      return undefined;
    case 'day':
      return d.day || undefined;
    case 'time':
      return d.day ? (d.time ? `${d.day} ${d.time}` : d.day) : undefined;
    case 'relative': {
      if (!d.step) return undefined;
      const base = d.field ? `${d.step}.${d.field}` : d.step;
      return d.amount && Number(d.amount) > 0 ? `${base} ${d.sign} ${d.amount} ${d.unit}` : base;
    }
    case 'text': {
      const parts = d.text
        .split(';')
        .map((x) => x.trim())
        .filter(Boolean);
      return parts.length > 1 ? parts : (parts[0] ?? undefined);
    }
  }
}

export interface DurationValue {
  amount: string;
  unit: Unit;
  text: string;
  /** Kept as written (it is not «N unit») */
  raw: boolean;
}

const DUR_RE = /^(\d+(?:\.\d+)?)\s*(min|h|d|bd|w|mo|y)$/;

export function durationFromDoc(v: string | number | undefined): DurationValue {
  if (v === undefined || v === null || v === '') return { amount: '', unit: 'd', text: '', raw: false };
  if (typeof v === 'number') return { amount: String(v), unit: 'd', text: '', raw: false };
  const m = DUR_RE.exec(v.trim());
  return m ? { amount: m[1] ?? '', unit: (m[2] as Unit) ?? 'd', text: '', raw: false } : { amount: '', unit: 'd', text: v, raw: true };
}

export function durationToDoc(d: DurationValue): string | undefined {
  if (d.raw) return d.text.trim() || undefined;
  return d.amount && Number(d.amount) > 0 ? `${d.amount} ${d.unit}` : undefined;
}

/* ───────────── Requirements ───────────── */

export interface ReqItem {
  step: string;
  option: string;
  label: string;
  strong: boolean;
  atLeast: string;
  paidAtLeast: string;
}

export interface ReqValue {
  mode: 'all' | 'any' | 'text';
  items: ReqItem[];
  text: string;
}

export const EMPTY_REQ: ReqValue = { mode: 'all', items: [], text: '' };

/** From the compiled requirement (the simple shapes get the builder, the rest the text box) */
export function reqFromExpr(e: ReqExpr | null): ReqValue {
  if (!e) return { ...EMPTY_REQ, items: [] };
  const itemOf = (x: ReqExpr): ReqItem | null => (x.op === 'atom' ? { step: x.atom.id, option: x.atom.option ?? '', label: x.atom.label ?? '', strong: x.atom.strong, atLeast: x.atom.atLeast ?? '', paidAtLeast: x.atom.paidAtLeast ?? '' } : null);
  if (e.op === 'atom') return { mode: 'all', items: [itemOf(e) as ReqItem], text: '' };
  if ((e.op === 'all' || e.op === 'any') && e.items.every((x) => x.op === 'atom')) return { mode: e.op, items: e.items.map((x) => itemOf(x) as ReqItem), text: '' };
  return { mode: 'text', items: [], text: formatReq(e) };
}

export function reqFromDocument(value: RequirementDoc | undefined): ReqValue {
  const read = (doc: RequirementDoc | undefined): ReqExpr | null => {
    if (!doc) return null;
    if (typeof doc === 'string') return parseReqLenient(doc).expr;
    const parts = (items: RequirementDoc[]) => items.map(read).filter((part): part is ReqExpr => part !== null);
    if (Array.isArray(doc)) return all(parts(doc));
    const step = read(doc.step);
    const labelled = step?.op === 'atom'
      ? atom(step.atom.id, step.atom.option, { label: doc.label ?? step.atom.label, strong: doc.style === 'critical' })
      : step;
    return all([read(doc.all), doc.any ? any(parts(doc.any)) : null, labelled].filter((part): part is ReqExpr => part !== null));
  };
  return reqFromExpr(read(value));
}

export function reqToDoc(r: ReqValue): RequirementDoc | undefined {
  if (r.mode === 'text') return r.text.trim() || undefined;
  const items = r.items.filter((i) => i.step);
  if (!items.length) return undefined;
  const exprs = items.map((i) => atom(i.step, i.option || null));
  if (!items.some((i) => i.label || i.strong || i.atLeast || i.paidAtLeast)) {
    const e = r.mode === 'all' ? all(exprs) : any(exprs);
    return e ? formatReq(e) : undefined;
  }
  const docs: RequirementDoc[] = items.map((i, n) => {
    const text = formatReq(exprs[n] ?? null);
    return i.label || i.strong || i.atLeast || i.paidAtLeast ? { step: text, ...(i.label ? { label: i.label } : {}), ...(i.strong ? { style: 'critical' as const } : {}), ...(i.atLeast ? { at_least: i.atLeast } : {}), ...(i.paidAtLeast ? { paid_at_least: i.paidAtLeast } : {}) } : text;
  });
  return r.mode === 'all' ? docs : { any: docs };
}

/** Stable text of a value (to know whether a field changed) */
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
