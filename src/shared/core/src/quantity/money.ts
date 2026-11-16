import { MONEY_LIMITS, PLAN_LIMITS } from '@plan/config';
import type { ObjectSpec } from '../file/spec.ts';
import { getCurrencyMinorDigits, isCurrencyCode } from './currencies.ts';
import { formatScaled, readDecimal, scaleDecimal } from './quantity.ts';

/**
 * Money a step needs, has and pays (REQ_MONEY_MODEL).
 *
 *   money: { currency: CLP, amount: "150000", mode: payment }
 *
 * mode «payment» (default): the step is a payment; it is satisfied ONLY by a confirmed payment of
 * at least the amount (having the money is not paying it). mode «funds»: the step needs money at
 * hand; it is satisfied when the free balance (available − reserved) reaches the amount.
 *
 * Progress is a ledger of entries with an identity (`state: { money: [...] }`):
 *   available → money really at hand · reserved → part of it set aside for something else (it is not
 *   free) · paid → a confirmed payment · expected → money asked for or promised (a loan, a
 *   scholarship applied for): it is NEVER counted as available until it really arrives.
 *
 * Amounts are exact: a decimal text or an integer, converted to integer minor units of the currency
 * (CLP has 0 decimals, USD 2, KWD 3; see currencies.ts). More decimals than the currency has are
 * refused (never rounded in silence), and so are exponents and negative amounts.
 *
 * Currencies are never mixed implicitly. An entry in another currency must state `rate` (units of
 * the step's currency per one unit of the entry's currency) and `rate_date`; it is converted with
 * exact decimal arithmetic and the result is rounded HALF TO EVEN («banker's rounding») to the minor
 * unit of the step's currency: 0.5 → 0, 1.5 → 2, 2.5 → 2. The original amount, rate and date are
 * kept with the entry.
 */

export const MONEY_PROBLEM_CODES = [
  'money-invalid',
  'money-currency-invalid',
  'money-amount-invalid',
  'money-decimals',
  'money-negative',
  'money-out-of-range',
  'money-mode-invalid',
  'money-entry-id-invalid',
  'money-entry-duplicate',
  'money-entry-kind-invalid',
  'money-entry-limit',
  'money-entry-at-invalid',
  'money-currency-mismatch',
  'money-rate-invalid',
  'money-rate-date-invalid',
  'money-insufficient',
] as const;
export type MoneyProblemCode = (typeof MONEY_PROBLEM_CODES)[number];

export interface MoneyProblem {
  code: MoneyProblemCode;
  path: Array<string | number>;
  params: Record<string, string | number>;
}

export const MONEY_MODES = ['payment', 'funds'] as const;
export type MoneyMode = (typeof MONEY_MODES)[number];

export const MONEY_ENTRY_KINDS = ['available', 'reserved', 'paid', 'expected'] as const;
export type MoneyEntryKind = (typeof MONEY_ENTRY_KINDS)[number];

export interface MoneySpec {
  currency: string;
  /** Amount required, in minor units of the currency */
  requiredMinor: number;
  mode: MoneyMode;
}

export interface MoneyConversion {
  /** Amount in the currency it was written in, in its minor units */
  amountMinor: number;
  currency: string;
  /** Canonical decimal text of the rate (step currency per one unit of `currency`) */
  rate: string;
  /** Day the rate is from (YYYY-MM-DD) */
  rateDate: string;
}

export interface MoneyEntry {
  id: string;
  kind: MoneyEntryKind;
  /** Amount in minor units of the step's currency (converted when it was written in another one) */
  amountMinor: number;
  /** The step's currency */
  currency: string;
  /** Present when the entry was written in another currency */
  original: MoneyConversion | null;
  at: string | null;
  note: string | null;
}

export interface MoneyEvaluation {
  currency: string;
  mode: MoneyMode;
  requiredMinor: number;
  availableMinor: number;
  reservedMinor: number;
  paidMinor: number;
  expectedMinor: number;
  /** available − reserved, never negative */
  freeMinor: number;
  /** More is reserved than available */
  overReserved: boolean;
  overReservedMinor: number;
  missingToPayMinor: number;
  missingFundsMinor: number;
  /** A confirmed payment covers the amount */
  paidInFull: boolean;
  /** The free balance covers the amount */
  fundsReady: boolean;
  /** payment → paidInFull · funds → fundsReady */
  satisfied: boolean;
  /** Derived percentages for display (2 decimals) */
  percentPaid: number;
  percentAvailable: number;
  problems: MoneyProblem[];
}

export type ConversionResult = { ok: true; amountMinor: number; from: string; to: string; rate: string; rateDate: string; rounding: 'half-even' } | { ok: false; code: MoneyProblemCode; params: Record<string, string | number> };

const problem = (code: MoneyProblemCode, path: Array<string | number>, params: Record<string, string | number> = {}): MoneyProblem => ({ code, path, params });
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const MAX_MINOR = BigInt(MONEY_LIMITS.maxMinor);
const TEN = 10n;
/** Decimals a rate may have */
const RATE_DECIMALS = 12;

function cleanLine(v: string): string {
  return v
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ───────────── Amounts ───────────── */

export type AmountResult = { ok: true; amountMinor: number } | { ok: false; code: MoneyProblemCode; params: Record<string, string | number> };

/** An amount (decimal text or number) → integer minor units of the currency, exactly */
export function parseMoneyAmount(raw: unknown, currency: string): AmountResult {
  const digits = getCurrencyMinorDigits(currency);
  const d = readDecimal(raw);
  if (!d.ok) return { ok: false, code: 'money-amount-invalid', params: { value: String(raw ?? ''), currency } };
  if (d.negative) return { ok: false, code: 'money-negative', params: { value: String(raw), currency } };
  const scaled = scaleDecimal(d, digits);
  if (scaled === null) return { ok: false, code: 'money-decimals', params: { value: String(raw), currency, decimals: digits } };
  if (scaled > MAX_MINOR) return { ok: false, code: 'money-out-of-range', params: { value: String(raw), currency } };
  return { ok: true, amountMinor: Number(scaled) };
}

/** Minor units → canonical decimal text with every decimal of the currency («150000», «1200.50») */
export function formatMoney(amountMinor: number, currency: string): string {
  return formatScaled(BigInt(Math.trunc(amountMinor)), getCurrencyMinorDigits(currency), false);
}

/** a / b rounded half to even (b > 0) */
function divideHalfEven(a: bigint, b: bigint): bigint {
  const negative = a < 0n;
  const n = negative ? -a : a;
  let q = n / b;
  const r = n % b;
  const twice = r * 2n;
  if (twice > b || (twice === b && q % 2n === 1n)) q += 1n;
  return negative ? -q : q;
}

const DAY_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidDay(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = DAY_TEXT.exec(v.trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

/**
 * Converts an amount between currencies with an explicit rate (units of `to` per one unit of
 * `from`) and the day of that rate. Exact decimal arithmetic; rounded half to even to the minor
 * unit of `to`.
 */
export function convertMoney(amountMinor: number, from: string, to: string, rate: string | number, rateDate: string): ConversionResult {
  if (!isCurrencyCode(from) || !isCurrencyCode(to)) return { ok: false, code: 'money-currency-invalid', params: { value: isCurrencyCode(from) ? to : from } };
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return { ok: false, code: 'money-amount-invalid', params: { value: String(amountMinor), currency: from } };
  const r = readDecimal(rate);
  const rateScaled = r.ok && !r.negative ? scaleDecimal(r, RATE_DECIMALS) : null;
  if (!r.ok || rateScaled === null || rateScaled <= 0n) return { ok: false, code: 'money-rate-invalid', params: { value: String(rate) } };
  if (!isValidDay(rateDate)) return { ok: false, code: 'money-rate-date-invalid', params: { value: String(rateDate) } };
  const fromDigits = BigInt(getCurrencyMinorDigits(from));
  const toDigits = BigInt(getCurrencyMinorDigits(to));
  // result_minor = amount_minor / 10^fromDigits · rate · 10^toDigits, with rate = rateScaled / 10^RATE_DECIMALS
  const numerator = BigInt(amountMinor) * rateScaled * TEN ** toDigits;
  const denominator = TEN ** (fromDigits + BigInt(RATE_DECIMALS));
  const result = divideHalfEven(numerator, denominator);
  if (result > MAX_MINOR) return { ok: false, code: 'money-out-of-range', params: { value: formatScaled(result, Number(toDigits), false), currency: to } };
  return { ok: true, amountMinor: Number(result), from, to, rate: formatScaled(rateScaled, RATE_DECIMALS, true), rateDate: rateDate.trim(), rounding: 'half-even' };
}

/* ───────────── Reading ───────────── */

/** `money: { currency, amount, mode }` of a step */
export function readMoneySpec(raw: unknown, path: Array<string | number> = []): { spec: MoneySpec | null; problems: MoneyProblem[] } {
  if (!isPlainObject(raw)) return { spec: null, problems: [problem('money-invalid', path, { value: String(raw) })] };
  const problems: MoneyProblem[] = [];
  const currency = typeof raw['currency'] === 'string' ? raw['currency'].trim() : '';
  if (!isCurrencyCode(currency)) problems.push(problem('money-currency-invalid', [...path, 'currency'], { value: String(raw['currency'] ?? '') }));
  const modeRaw = raw['mode'] === undefined || raw['mode'] === null ? 'payment' : raw['mode'];
  const mode = (MONEY_MODES as readonly unknown[]).includes(modeRaw) ? (modeRaw as MoneyMode) : null;
  if (!mode) problems.push(problem('money-mode-invalid', [...path, 'mode'], { value: String(modeRaw), allowed: MONEY_MODES.join(', ') }));
  let requiredMinor: number | null = null;
  if (isCurrencyCode(currency)) {
    const a = parseMoneyAmount(raw['amount'], currency);
    if (!a.ok) problems.push(problem(a.code, [...path, 'amount'], a.params));
    else requiredMinor = a.amountMinor;
  }
  if (problems.length || requiredMinor === null || !mode) return { spec: null, problems };
  return { spec: { currency, requiredMinor, mode }, problems };
}

const ENTRY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const AT_TEXT = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * The ledger of a money step (`state: { money: [...] }`), in the step's currency. Entries in another
 * currency need `rate` and `rate_date` (converted half to even) or they are refused: currencies are
 * never mixed implicitly.
 */
export function readMoneyEntries(raw: unknown, currency: string, path: Array<string | number> = []): { entries: MoneyEntry[]; problems: MoneyProblem[] } {
  const entries: MoneyEntry[] = [];
  const problems: MoneyProblem[] = [];
  if (!Array.isArray(raw)) return { entries, problems: [problem('money-invalid', path, { value: String(raw) })] };
  const seen = new Set<string>();
  raw.forEach((item, i) => {
    const here = [...path, i];
    if (entries.length >= MONEY_LIMITS.entries) {
      if (!problems.some((p) => p.code === 'money-entry-limit')) problems.push(problem('money-entry-limit', here, { max: MONEY_LIMITS.entries }));
      return;
    }
    if (!isPlainObject(item)) {
      problems.push(problem('money-invalid', here, { value: String(item) }));
      return;
    }
    const id = typeof item['id'] === 'string' ? item['id'].trim() : typeof item['id'] === 'number' && Number.isInteger(item['id']) ? String(item['id']) : '';
    if (!ENTRY_ID.test(id)) {
      problems.push(problem('money-entry-id-invalid', [...here, 'id'], { value: String(item['id'] ?? '') }));
      return;
    }
    if (seen.has(id)) {
      problems.push(problem('money-entry-duplicate', [...here, 'id'], { id }));
      return;
    }
    const kind = (MONEY_ENTRY_KINDS as readonly unknown[]).includes(item['kind']) ? (item['kind'] as MoneyEntryKind) : null;
    if (!kind) {
      problems.push(problem('money-entry-kind-invalid', [...here, 'kind'], { value: String(item['kind'] ?? ''), allowed: MONEY_ENTRY_KINDS.join(', ') }));
      return;
    }
    const own = item['currency'] === undefined || item['currency'] === null ? currency : typeof item['currency'] === 'string' ? item['currency'].trim() : '';
    if (!isCurrencyCode(own)) {
      problems.push(problem('money-currency-invalid', [...here, 'currency'], { value: String(item['currency']) }));
      return;
    }
    const a = parseMoneyAmount(item['amount'], own);
    if (!a.ok) {
      problems.push(problem(a.code, [...here, 'amount'], a.params));
      return;
    }
    let amountMinor = a.amountMinor;
    let original: MoneyConversion | null = null;
    if (own !== currency) {
      if (item['rate'] === undefined || item['rate'] === null || item['rate_date'] === undefined || item['rate_date'] === null) {
        problems.push(problem('money-currency-mismatch', [...here, 'currency'], { currency: own, expected: currency }));
        return;
      }
      const c = convertMoney(a.amountMinor, own, currency, item['rate'] as string | number, String(item['rate_date']));
      if (!c.ok) {
        problems.push(problem(c.code, [...here, c.code === 'money-rate-date-invalid' ? 'rate_date' : 'rate'], c.params));
        return;
      }
      amountMinor = c.amountMinor;
      original = { amountMinor: a.amountMinor, currency: own, rate: c.rate, rateDate: c.rateDate };
    }
    let at: string | null = null;
    if (item['at'] !== undefined && item['at'] !== null) {
      const text = typeof item['at'] === 'string' ? item['at'].trim() : '';
      if (AT_TEXT.test(text) && !Number.isNaN(Date.parse(text.replace(' ', 'T')))) at = text;
      else problems.push(problem('money-entry-at-invalid', [...here, 'at'], { value: String(item['at']) }));
    }
    const note = typeof item['note'] === 'string' ? cleanLine(item['note']).slice(0, PLAN_LIMITS.label) || null : null;
    seen.add(id);
    entries.push({ id, kind, amountMinor, currency, original, at, note });
  });
  return { entries, problems };
}

/* ───────────── Evaluation ───────────── */

const percentOf = (part: bigint, whole: bigint): number => (whole > 0n ? Math.round((Number(part) / Number(whole)) * 10_000) / 100 : 100);

/** Totals of the ledger against the amount the step needs (entries of another currency are refused, never mixed) */
export function evaluateMoney(spec: MoneySpec, entries: readonly MoneyEntry[]): MoneyEvaluation {
  const problems: MoneyProblem[] = [];
  const totals: Record<MoneyEntryKind, bigint> = { available: 0n, reserved: 0n, paid: 0n, expected: 0n };
  const seen = new Set<string>();
  entries.forEach((e, i) => {
    if (seen.has(e.id)) {
      problems.push(problem('money-entry-duplicate', [i, 'id'], { id: e.id }));
      return;
    }
    seen.add(e.id);
    if (e.currency !== spec.currency) {
      problems.push(problem('money-currency-mismatch', [i, 'currency'], { currency: e.currency, expected: spec.currency }));
      return;
    }
    if (!Number.isSafeInteger(e.amountMinor) || e.amountMinor < 0) {
      problems.push(problem('money-amount-invalid', [i, 'amount'], { value: String(e.amountMinor), currency: spec.currency }));
      return;
    }
    totals[e.kind] += BigInt(e.amountMinor);
  });
  for (const kind of MONEY_ENTRY_KINDS) {
    if (totals[kind] > MAX_MINOR) {
      problems.push(problem('money-out-of-range', [], { value: formatScaled(totals[kind], getCurrencyMinorDigits(spec.currency), false), currency: spec.currency }));
      totals[kind] = MAX_MINOR;
    }
  }
  const required = BigInt(spec.requiredMinor);
  const free = totals.available > totals.reserved ? totals.available - totals.reserved : 0n;
  const overReservedMinor = totals.reserved > totals.available ? totals.reserved - totals.available : 0n;
  const paidInFull = totals.paid >= required;
  const fundsReady = free >= required;
  return {
    currency: spec.currency,
    mode: spec.mode,
    requiredMinor: spec.requiredMinor,
    availableMinor: Number(totals.available),
    reservedMinor: Number(totals.reserved),
    paidMinor: Number(totals.paid),
    expectedMinor: Number(totals.expected),
    freeMinor: Number(free),
    overReserved: overReservedMinor > 0n,
    overReservedMinor: Number(overReservedMinor),
    missingToPayMinor: Number(paidInFull ? 0n : required - totals.paid),
    missingFundsMinor: Number(fundsReady ? 0n : required - free),
    paidInFull,
    fundsReady,
    satisfied: spec.mode === 'payment' ? paidInFull : fundsReady,
    percentPaid: percentOf(totals.paid, required),
    percentAvailable: percentOf(free, required),
    problems,
  };
}

/**
 * Since when the money of a step is satisfied: replaying its ledger in time order, the moment it
 * last became satisfied (ms; REQ_BLOCKING_EVAL holds back a completion that happens while its step
 * is blocked). Reservations can lower the free balance, so the latest crossing counts. Null when it
 * is not satisfied; -Infinity when an entry that counts has no known time.
 */
export function findMoneySatisfiedSince(spec: MoneySpec, entries: readonly MoneyEntry[], timeOf: (at: string) => number | null): number | null {
  if (!evaluateMoney(spec, entries).satisfied) return null;
  const seen = new Set<string>();
  const counted: Array<{ t: number; kind: MoneyEntryKind; amount: bigint }> = [];
  for (const e of entries) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    if (e.currency !== spec.currency || !Number.isSafeInteger(e.amountMinor) || e.amountMinor < 0) continue;
    const t = e.at ? timeOf(e.at) : null;
    if (t === null) return Number.NEGATIVE_INFINITY;
    counted.push({ t, kind: e.kind, amount: BigInt(e.amountMinor) });
  }
  counted.sort((a, b) => a.t - b.t);
  const required = BigInt(spec.requiredMinor);
  const totals: Record<MoneyEntryKind, bigint> = { available: 0n, reserved: 0n, paid: 0n, expected: 0n };
  const capped = (v: bigint): bigint => (v > MAX_MINOR ? MAX_MINOR : v);
  const satisfied = (): boolean => {
    if (spec.mode === 'payment') return capped(totals.paid) >= required;
    const available = capped(totals.available);
    const reserved = capped(totals.reserved);
    return (available > reserved ? available - reserved : 0n) >= required;
  };
  let since = Number.NEGATIVE_INFINITY;
  let was = satisfied();
  for (const x of counted) {
    totals[x.kind] += x.amount;
    const is = satisfied();
    if (is && !was) since = x.t;
    was = is;
  }
  return since;
}

/* ───────────── Shared balances ───────────── */

export interface Reservation {
  id: string;
  amountMinor: number;
}

export type ReserveResult = { ok: true; freeAfterMinor: number; reservations: Reservation[] } | { ok: false; code: 'money-insufficient' | 'money-amount-invalid'; freeMinor: number };

/**
 * Sets money of a shared balance aside without counting it twice: the request fits only in what
 * the OTHER reservations leave free. The same id with the same amount is idempotent (a retry);
 * the same id with another amount updates that reservation. The server applies the result under a
 * row lock or a serializable transaction, so two concurrent requests cannot both take the same
 * money.
 */
export function reserveFunds(pool: { availableMinor: number }, reservations: readonly Reservation[], request: Reservation): ReserveResult {
  const others = reservations.filter((r) => r.id !== request.id);
  const taken = others.reduce((n, r) => n + BigInt(Math.max(0, Math.trunc(r.amountMinor))), 0n);
  const available = BigInt(Math.max(0, Math.trunc(pool.availableMinor)));
  const free = available > taken ? available - taken : 0n;
  if (!Number.isSafeInteger(request.amountMinor) || request.amountMinor < 0) return { ok: false, code: 'money-amount-invalid', freeMinor: Number(free) };
  const want = BigInt(request.amountMinor);
  if (want > free) return { ok: false, code: 'money-insufficient', freeMinor: Number(free) };
  const existing = reservations.find((r) => r.id === request.id);
  const next = existing ? reservations.map((r) => (r.id === request.id ? { id: r.id, amountMinor: request.amountMinor } : r)) : [...reservations, { id: request.id, amountMinor: request.amountMinor }];
  return { ok: true, freeAfterMinor: Number(free - want), reservations: next };
}

/** Releases a reservation (its money becomes free again) */
export function releaseReservation(reservations: readonly Reservation[], id: string): Reservation[] {
  return reservations.filter((r) => r.id !== id);
}

/* ───────────── Format spec ───────────── */

export const MONEY_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Money',
  desc: 'Money the step needs. mode payment (default): met only by a confirmed payment of at least the amount; funds: met when the free money (available − reserved) reaches it. Progress: `state: { money: [...] }`',
  required: ['currency', 'amount'],
  fields: {
    currency: { kind: 'string', desc: 'ISO 4217 currency code (three uppercase letters)', examples: ['CLP', 'USD', 'EUR', 'BRL', 'CAD'] },
    amount: {
      kind: 'union',
      desc: 'Exact amount: a decimal text (recommended) or an integer, with at most the decimals of the currency (CLP 0, USD 2)',
      of: [
        { kind: 'string', desc: 'Decimal text', examples: ['150000', '1200.50'] },
        { kind: 'number', desc: 'Integer amount', min: 0 },
      ],
    },
    mode: {
      kind: 'string',
      desc: 'payment (default): needs a confirmed payment · funds: needs available money',
      enum: MONEY_MODES,
      enumAliases: { pago: 'payment', pay: 'payment', pagar: 'payment', fondos: 'funds', disponible: 'funds', saldo: 'funds', available: 'funds' },
    },
  },
  aliases: { moneda: 'currency', divisa: 'currency', monto: 'amount', importe: 'amount', cantidad: 'amount', total: 'amount', price: 'amount', precio: 'amount', modo: 'mode', tipo: 'mode', kind: 'mode', type: 'mode' },
};

export const MONEY_ENTRY_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Money entry',
  desc: 'One entry of the money ledger of a step (progress). available: really at hand · reserved: set aside for something else · paid: a confirmed payment · expected: asked for or promised, never counted as available',
  required: ['id', 'kind', 'amount'],
  fields: {
    id: { kind: 'string', desc: 'Key of the entry, unique in its step ([A-Za-z0-9_-], up to 64); a correction keeps it' },
    kind: {
      kind: 'string',
      desc: 'Kind of entry',
      enum: MONEY_ENTRY_KINDS,
      enumAliases: {
        disponible: 'available',
        reservado: 'reserved',
        reserva: 'reserved',
        pagado: 'paid',
        pago: 'paid',
        payment: 'paid',
        esperado: 'expected',
        solicitado: 'expected',
        promised: 'expected',
        requested: 'expected',
        prometido: 'expected',
      },
    },
    amount: {
      kind: 'union',
      desc: 'Exact amount in `currency` (decimal text or integer)',
      of: [
        { kind: 'string', desc: 'Decimal text', examples: ['120000', '99.90'] },
        { kind: 'number', desc: 'Integer amount', min: 0 },
      ],
    },
    currency: { kind: 'string', desc: 'Currency of this entry when it differs from the step (then rate and rate_date are required)', examples: ['USD'] },
    rate: {
      kind: 'union',
      desc: "Units of the step's currency per one unit of `currency`",
      of: [
        { kind: 'string', desc: 'Decimal text', examples: ['950.25'] },
        { kind: 'number', desc: 'Rate', min: 0 },
      ],
    },
    rate_date: { kind: 'date', desc: 'Day of the rate', examples: ['2026-11-01'] },
    at: { kind: 'date', desc: 'When it happened', examples: ['2026-11-02', '2026-11-02 10:00'] },
    note: { kind: 'string', desc: 'Note' },
  },
  aliases: { key: 'id', clave: 'id', tipo: 'kind', type: 'kind', monto: 'amount', importe: 'amount', moneda: 'currency', tasa: 'rate', tipo_de_cambio: 'rate', exchange_rate: 'rate', fecha_tasa: 'rate_date', fecha: 'at', date: 'at', nota: 'note' },
};
