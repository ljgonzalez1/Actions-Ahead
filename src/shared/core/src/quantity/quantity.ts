import { PLAN_LIMITS, QUANTITY_LIMITS } from '@plan/config';
import type { ObjectSpec } from '../file/spec.ts';

/**
 * Quantities that can be met partially (REQ_PARTIAL_MODEL).
 *
 * A step may ask for an amount of something («run 100 km», «read 300 pages»):
 *
 *   quantity: { unit: km, required: 100 }
 *
 * Its progress is a list of contributions with an identity (`state: { contributions: [...] }`, or
 * the shorthand `state: { achieved: 40 }`). The achieved amount is their exact sum: correcting a
 * contribution replaces it by id (never sums twice) and removing one lowers the total. The
 * percentage is derived, never stored. Reaching a partial threshold («at least 60 %») is a
 * different fact from completing the whole quantity: only `complete` (achieved >= required) means
 * the requirement is met in full; a requirement that asks for less states its threshold explicitly
 * and is checked with meetsQuantityThreshold.
 *
 * Arithmetic is exact: amounts have at most QUANTITY_LIMITS.decimals decimals and are added as
 * scaled integers (BigInt), so 0.1 + 0.2 is 0.3.
 */

export const QUANTITY_PROBLEM_CODES = [
  'quantity-invalid',
  'quantity-unit-invalid',
  'quantity-required-invalid',
  'quantity-amount-invalid',
  'quantity-decimals',
  'quantity-out-of-range',
  'quantity-negative',
  'quantity-progress-ambiguous',
  'contribution-id-invalid',
  'contribution-duplicate',
  'contribution-limit',
  'contribution-at-invalid',
] as const;
export type QuantityProblemCode = (typeof QUANTITY_PROBLEM_CODES)[number];

export interface QuantityProblem {
  code: QuantityProblemCode;
  path: Array<string | number>;
  params: Record<string, string | number>;
}

export interface QuantitySpec {
  /** Unit of the amounts («km», «pages»…), free text */
  unit: string;
  /** Amount that completes the step (> 0) */
  required: number;
}

export interface Contribution {
  /** Stable within the step: a correction replaces the contribution with the same id */
  id: string;
  /** Amount contributed (>= 0) */
  amount: number;
  /** When it was contributed (local "YYYY-MM-DD[ HH:mm]" or an ISO instant), or null */
  at: string | null;
  note?: string | null;
}

export interface QuantityEvaluation {
  unit: string;
  required: number;
  achieved: number;
  /** What is still missing to complete it (0 when complete) */
  missing: number;
  /** achieved / required (may exceed 1) */
  ratio: number;
  /** Derived percentage for display, rounded to 2 decimals (may exceed 100) */
  percent: number;
  /** The whole quantity is reached (achieved >= required): the full requirement is met */
  complete: boolean;
  /** Exact amounts as canonical decimal texts (for comparisons and display without float noise) */
  achievedText: string;
  requiredText: string;
  missingText: string;
}

export type QuantityThreshold = { amount: number } | { percent: number };

/* ───────────── Exact decimals (shared with money.ts) ───────────── */

export type DecimalRead = { ok: true; negative: boolean; int: string; frac: string } | { ok: false; reason: 'not-a-number' | 'exponent' };

const DECIMAL_TEXT = /^([+-])?(\d+)(?:\.(\d+))?$/;

/**
 * A decimal written as a YAML/JSON number or as a text: digits with an optional fraction. Exponents
 * («1e5»), separators («1,000»), NaN and infinities are refused, so the value is always exactly what
 * was written.
 */
export function readDecimal(raw: unknown): DecimalRead {
  let text: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { ok: false, reason: 'not-a-number' };
    text = String(raw);
    if (/e/i.test(text)) return { ok: false, reason: 'exponent' };
  } else if (typeof raw === 'string') text = raw.trim();
  else return { ok: false, reason: 'not-a-number' };
  if (/^[+-]?\d+(\.\d+)?e[+-]?\d+$/i.test(text)) return { ok: false, reason: 'exponent' };
  const m = DECIMAL_TEXT.exec(text);
  if (!m) return { ok: false, reason: 'not-a-number' };
  const int = (m[2] ?? '0').replace(/^0+(?=\d)/, '');
  const frac = (m[3] ?? '').replace(/0+$/, '');
  const negative = m[1] === '-' && (/[1-9]/.test(int) || frac.length > 0);
  return { ok: true, negative, int, frac };
}

/** A decimal as an integer scaled by 10^scale, or null when it has more decimals than `scale` */
export function scaleDecimal(d: { negative: boolean; int: string; frac: string }, scale: number): bigint | null {
  if (d.frac.length > scale) return null;
  const v = BigInt(`${d.int}${d.frac.padEnd(scale, '0')}`);
  return d.negative ? -v : v;
}

const TEN = 10n;

/** Scaled integer → canonical decimal text («1200.5» with trimZeros, «1200.50» without) */
export function formatScaled(value: bigint, scale: number, trimZeros: boolean): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const unit = TEN ** BigInt(scale);
  const int = (abs / unit).toString();
  let frac = scale > 0 ? (abs % unit).toString().padStart(scale, '0') : '';
  if (trimZeros) frac = frac.replace(/0+$/, '');
  return `${negative ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

const SCALE = QUANTITY_LIMITS.decimals;
const MAX_SCALED = BigInt(QUANTITY_LIMITS.max) * TEN ** BigInt(SCALE);

/** Exact scaled value of a quantity number (null when it is not a valid quantity number) */
function scaledOf(n: number): bigint | null {
  const d = readDecimal(n);
  if (!d.ok) return null;
  return scaleDecimal(d, SCALE);
}

const toNumber = (scaled: bigint): number => Number(formatScaled(scaled, SCALE, true));

/* ───────────── Reading ───────────── */

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** Removes control and invisible characters and collapses spaces (one line) */
function cleanLine(v: string): string {
  return v
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

type AmountRead = { ok: true; value: number; scaled: bigint } | { ok: false; code: QuantityProblemCode };

/** A quantity amount: exact, at most QUANTITY_LIMITS.decimals decimals, |x| <= QUANTITY_LIMITS.max */
function readAmount(raw: unknown, allowNegative: boolean): AmountRead {
  const d = readDecimal(raw);
  if (!d.ok) return { ok: false, code: 'quantity-amount-invalid' };
  const scaled = scaleDecimal(d, SCALE);
  if (scaled === null) return { ok: false, code: 'quantity-decimals' };
  if (!allowNegative && scaled < 0n) return { ok: false, code: 'quantity-negative' };
  if ((scaled < 0n ? -scaled : scaled) > MAX_SCALED) return { ok: false, code: 'quantity-out-of-range' };
  return { ok: true, value: toNumber(scaled), scaled };
}

const problem = (code: QuantityProblemCode, path: Array<string | number>, params: Record<string, string | number> = {}): QuantityProblem => ({ code, path, params });

/** `quantity: { unit, required }` of a step */
export function readQuantitySpec(raw: unknown, path: Array<string | number> = []): { spec: QuantitySpec | null; problems: QuantityProblem[] } {
  const problems: QuantityProblem[] = [];
  if (!isPlainObject(raw)) return { spec: null, problems: [problem('quantity-invalid', path, { value: String(raw) })] };
  const unitRaw = raw['unit'];
  const unit = typeof unitRaw === 'string' ? cleanLine(unitRaw) : '';
  if (!unit || [...unit].length > QUANTITY_LIMITS.unit) problems.push(problem('quantity-unit-invalid', [...path, 'unit'], { value: String(unitRaw ?? ''), max: QUANTITY_LIMITS.unit }));
  const req = readAmount(raw['required'], false);
  let required: number | null = null;
  if (!req.ok) problems.push(problem(req.code === 'quantity-amount-invalid' ? 'quantity-required-invalid' : req.code, [...path, 'required'], { value: String(raw['required'] ?? ''), decimals: SCALE, max: QUANTITY_LIMITS.max }));
  else if (req.scaled <= 0n) problems.push(problem('quantity-required-invalid', [...path, 'required'], { value: String(raw['required']), decimals: SCALE, max: QUANTITY_LIMITS.max }));
  else required = req.value;
  if (problems.length || required === null) return { spec: null, problems };
  return { spec: { unit, required }, problems };
}

const CONTRIBUTION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const AT_TEXT = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** A date written for a contribution: local "YYYY-MM-DD[ HH:mm]" or an ISO instant (valid calendar date) */
function isValidAtText(v: string): boolean {
  if (!AT_TEXT.test(v)) return false;
  const [y, m, d] = v.slice(0, 10).split('-').map(Number) as [number, number, number];
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d && !Number.isNaN(Date.parse(v.replace(' ', 'T')));
}

/** `contributions: [ { id, amount, at, note } ]`: unique ids, exact amounts >= 0 */
export function readContributions(raw: unknown, path: Array<string | number> = []): { contributions: Contribution[]; problems: QuantityProblem[] } {
  const problems: QuantityProblem[] = [];
  const contributions: Contribution[] = [];
  if (!Array.isArray(raw)) return { contributions, problems: [problem('quantity-invalid', path, { value: String(raw) })] };
  const seen = new Set<string>();
  raw.forEach((item, i) => {
    const here = [...path, i];
    if (contributions.length >= QUANTITY_LIMITS.contributions) {
      if (contributions.length === QUANTITY_LIMITS.contributions && !problems.some((p) => p.code === 'contribution-limit')) problems.push(problem('contribution-limit', here, { max: QUANTITY_LIMITS.contributions }));
      return;
    }
    if (!isPlainObject(item)) {
      problems.push(problem('quantity-invalid', here, { value: String(item) }));
      return;
    }
    const id = typeof item['id'] === 'string' ? item['id'].trim() : typeof item['id'] === 'number' && Number.isInteger(item['id']) ? String(item['id']) : '';
    if (!CONTRIBUTION_ID.test(id)) {
      problems.push(problem('contribution-id-invalid', [...here, 'id'], { value: String(item['id'] ?? '') }));
      return;
    }
    if (seen.has(id)) {
      problems.push(problem('contribution-duplicate', [...here, 'id'], { id }));
      return;
    }
    const amount = readAmount(item['amount'], false);
    if (!amount.ok) {
      problems.push(problem(amount.code, [...here, 'amount'], { value: String(item['amount'] ?? ''), decimals: SCALE, max: QUANTITY_LIMITS.max }));
      return;
    }
    let at: string | null = null;
    if (item['at'] !== undefined && item['at'] !== null) {
      const text = typeof item['at'] === 'string' ? item['at'].trim() : '';
      if (isValidAtText(text)) at = text;
      else problems.push(problem('contribution-at-invalid', [...here, 'at'], { value: String(item['at']) }));
    }
    const note = typeof item['note'] === 'string' ? cleanLine(item['note']).slice(0, PLAN_LIMITS.label) || null : null;
    seen.add(id);
    contributions.push({ id, amount: amount.value, at, ...(note ? { note } : {}) });
  });
  return { contributions, problems };
}

/**
 * The progress of a quantity step from its `state`: `contributions` (preferred) or the shorthand
 * `achieved` (one contribution with id «achieved»). With both, the contributions win and a
 * difference between them is reported.
 */
export function readQuantityProgress(state: unknown, path: Array<string | number> = []): { contributions: Contribution[]; problems: QuantityProblem[] } {
  if (!isPlainObject(state)) return { contributions: [], problems: [] };
  const hasList = state['contributions'] !== undefined && state['contributions'] !== null;
  const hasAchieved = state['achieved'] !== undefined && state['achieved'] !== null;
  if (hasList) {
    const r = readContributions(state['contributions'], [...path, 'contributions']);
    if (hasAchieved) {
      const declared = readAmount(state['achieved'], false);
      const sum = sumScaled(r.contributions);
      if (!declared.ok || declared.scaled !== sum) r.problems.push(problem('quantity-progress-ambiguous', [...path, 'achieved'], { achieved: String(state['achieved']), sum: formatScaled(sum, SCALE, true) }));
    }
    return r;
  }
  if (!hasAchieved) return { contributions: [], problems: [] };
  const a = readAmount(state['achieved'], false);
  if (!a.ok) return { contributions: [], problems: [problem(a.code, [...path, 'achieved'], { value: String(state['achieved']), decimals: SCALE, max: QUANTITY_LIMITS.max })] };
  return { contributions: [{ id: 'achieved', amount: a.value, at: null }], problems: [] };
}

/* ───────────── Evaluation ───────────── */

function sumScaled(list: readonly Contribution[]): bigint {
  let total = 0n;
  for (const c of list) total += scaledOf(c.amount) ?? 0n;
  return total;
}

/** Exact sum of the contributions (each id once: a later duplicate is ignored) */
export function sumContributions(list: readonly Contribution[]): number {
  const seen = new Set<string>();
  const unique = list.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  return toNumber(sumScaled(unique));
}

export function evaluateQuantity(spec: QuantitySpec, contributions: readonly Contribution[]): QuantityEvaluation {
  const seen = new Set<string>();
  const unique = contributions.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  const achievedS = sumScaled(unique);
  const requiredS = scaledOf(spec.required) ?? 0n;
  const missingS = achievedS >= requiredS ? 0n : requiredS - achievedS;
  const ratio = requiredS > 0n ? Number(achievedS) / Number(requiredS) : 0;
  return {
    unit: spec.unit,
    required: toNumber(requiredS),
    achieved: toNumber(achievedS),
    missing: toNumber(missingS),
    ratio,
    percent: Math.round(ratio * 10_000) / 100,
    complete: requiredS > 0n && achievedS >= requiredS,
    achievedText: formatScaled(achievedS, SCALE, true),
    requiredText: formatScaled(requiredS, SCALE, true),
    missingText: formatScaled(missingS, SCALE, true),
  };
}

/**
 * When the whole quantity was reached: replaying the contributions in time order, the moment of the
 * one that completed it (ms; REQ_BLOCKING_EVAL holds back a completion that happens while its step
 * is blocked). Null when it is not complete; -Infinity when a contribution has no known time.
 */
export function findQuantityCompletedAt(spec: QuantitySpec, contributions: readonly Contribution[], timeOf: (at: string) => number | null): number | null {
  const seen = new Set<string>();
  const unique = contributions.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  const requiredS = scaledOf(spec.required) ?? 0n;
  if (requiredS <= 0n || sumScaled(unique) < requiredS) return null;
  const timed: Array<{ t: number; amount: bigint }> = [];
  for (const c of unique) {
    const t = c.at ? timeOf(c.at) : null;
    if (t === null) return Number.NEGATIVE_INFINITY;
    timed.push({ t, amount: scaledOf(c.amount) ?? 0n });
  }
  // Amounts are never negative: the running total only grows, so the first crossing is the moment
  timed.sort((a, b) => a.t - b.t);
  let total = 0n;
  for (const x of timed) {
    total += x.amount;
    if (total >= requiredS) return x.t;
  }
  return Number.NEGATIVE_INFINITY;
}

const PERCENT_FACTOR = 100n * TEN ** BigInt(SCALE);

/**
 * Is an explicit (partial) threshold reached? Inclusive: exactly the threshold counts. `amount` is
 * in the unit of the quantity; `percent` of the required amount (60 = 60 %). An invalid threshold
 * (negative, not a number, too many decimals) is never met.
 */
export function meetsQuantityThreshold(evaluation: Pick<QuantityEvaluation, 'achievedText' | 'requiredText'>, threshold: QuantityThreshold): boolean {
  const achievedRead = readDecimal(evaluation.achievedText);
  const requiredRead = readDecimal(evaluation.requiredText);
  if (!achievedRead.ok || !requiredRead.ok) return false;
  const a = scaleDecimal(achievedRead, SCALE);
  const r = scaleDecimal(requiredRead, SCALE);
  if (a === null || r === null) return false;
  if ('amount' in threshold) {
    const t = scaledOf(threshold.amount);
    return t !== null && t >= 0n && a >= t;
  }
  const p = scaledOf(threshold.percent);
  if (p === null || p < 0n) return false;
  // achieved / required >= percent / 100  ⇔  achieved · 100 · 10^scale >= percent·10^scale · required
  return a * PERCENT_FACTOR >= p * r;
}

/** AND / OR of several thresholds (an empty AND holds, an empty OR does not) */
export function combineThresholds(op: 'all' | 'any', results: readonly boolean[]): boolean {
  return op === 'all' ? results.every(Boolean) : results.some(Boolean);
}

/** Adds a contribution, or replaces the one with the same id (a correction never sums twice) */
export function upsertContribution(list: readonly Contribution[], contribution: Contribution): Contribution[] {
  const i = list.findIndex((c) => c.id === contribution.id);
  if (i < 0) return [...list, contribution];
  const next = [...list];
  next[i] = contribution;
  return next;
}

/** Removes a contribution by id (the achieved amount goes down by its amount) */
export function removeContribution(list: readonly Contribution[], id: string): Contribution[] {
  return list.filter((c) => c.id !== id);
}

/* ───────────── Format spec ───────────── */

export const QUANTITY_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Quantity',
  desc: 'Amount the step asks for (can be met partially). Its progress is `state: { achieved }` or `state: { contributions }`; the percentage is derived. A requirement on it is met in full when achieved >= required, or at an explicit threshold («STEP>=60%»)',
  required: ['unit', 'required'],
  fields: {
    unit: { kind: 'string', desc: `Unit of the amounts (free text, up to ${QUANTITY_LIMITS.unit} characters)`, examples: ['km', 'pages', 'hours'] },
    required: { kind: 'number', desc: `Amount that completes the step (> 0, up to ${QUANTITY_LIMITS.decimals} decimals)`, min: 0, max: QUANTITY_LIMITS.max },
  },
  aliases: { unidad: 'unit', units: 'unit', unidades: 'unit', total: 'required', target: 'required', goal: 'required', meta: 'required', objetivo: 'required', requerido: 'required', requerida: 'required', cantidad: 'required', amount: 'required' },
};

export const CONTRIBUTION_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Contribution',
  desc: 'One contribution to a quantity (progress). A correction keeps the same id',
  required: ['id', 'amount'],
  fields: {
    id: { kind: 'string', desc: 'Key of the contribution, unique in its step ([A-Za-z0-9_-], up to 64)' },
    amount: { kind: 'number', desc: `Amount contributed (>= 0, up to ${QUANTITY_LIMITS.decimals} decimals)`, min: 0, max: QUANTITY_LIMITS.max },
    at: { kind: 'date', desc: 'When it was contributed', examples: ['2026-11-02', '2026-11-02 10:00'] },
    note: { kind: 'string', desc: 'Note' },
  },
  aliases: { key: 'id', clave: 'id', cantidad: 'amount', monto: 'amount', value: 'amount', valor: 'amount', fecha: 'at', date: 'at', when: 'at', cuando: 'at', nota: 'note', comment: 'note', comentario: 'note' },
};
