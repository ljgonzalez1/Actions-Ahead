import { formatMoney, getCurrencyMinorDigits, isCurrencyCode, parseMoneyAmount, readDecimal } from '@plan/core';

/**
 * AP2_DINERO_CONTROLES: the model of the money and partial-progress controls (a slider and an exact
 * field on the same value), apart from any component.
 *
 *  · Amounts are exact integers of the currency's minor unit (CLP 0 decimals, USD 2, KWD 3):
 *    the text is read with the core (more decimals than the currency has are refused, never rounded);
 *    the slider moves on a step of whole units of the currency.
 *  · The scale goes from 0 to the target (or what is missing); an amount above it is never cut: the
 *    field keeps it and the slider shows it at the end with an «exceeds» mark.
 *  · The exact field is a draft: an invalid text stays with its error and the last valid amount is
 *    kept for the slider and the save (the same one-way sync as the date sliders).
 */

export type AmountError = 'invalid' | 'decimals' | 'negative' | 'range' | 'currency';

export type AmountRead = { ok: true; minor: number } | { ok: false; error: AmountError; decimals: number };

/**
 * The amount as a plain decimal, whatever the separators the person used: spaces never count; with
 * «.» and «,» together the last one is the decimal mark; a single kind of mark followed by exactly
 * three digits, in a currency with fewer than three decimals, groups thousands («150.000» CLP =
 * 150000, «1,500» USD = 1500); otherwise it is the decimal mark («1,5» = 1.5).
 */
export function normalizeAmountText(text: string, digits: number): string {
  let t = text.trim().replace(/[\s  _'’]/g, '');
  const dot = t.lastIndexOf('.');
  const comma = t.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) {
    const decimal = dot > comma ? '.' : ',';
    const other = decimal === '.' ? ',' : '.';
    t = t.split(other).join('');
    return decimal === ',' ? t.replace(',', '.') : t;
  }
  const mark = dot >= 0 ? '.' : comma >= 0 ? ',' : null;
  if (!mark) return t;
  const parts = t.split(mark);
  const grouped = parts.length > 2 || (digits < 3 && parts.length === 2 && /^\d{3}$/.test(parts[1] ?? '') && /^\d{1,3}$/.test(parts[0] ?? ''));
  if (grouped && parts.slice(1).every((p) => /^\d{3}$/.test(p))) return parts.join('');
  return parts.length === 2 ? `${parts[0]}.${parts[1]}` : t;
}

/** Reads an amount written by a person (exact: more decimals than the currency has are an error) */
export function readAmount(text: string, currency: string): AmountRead {
  const digits = isCurrencyCode(currency) ? getCurrencyMinorDigits(currency) : 0;
  if (!isCurrencyCode(currency)) return { ok: false, error: 'currency', decimals: digits };
  const t = normalizeAmountText(text, digits);
  if (!t) return { ok: false, error: 'invalid', decimals: digits };
  const r = parseMoneyAmount(t, currency);
  if (r.ok) return { ok: true, minor: r.amountMinor };
  const code = r.code;
  return { ok: false, error: code === 'money-decimals' ? 'decimals' : code === 'money-negative' ? 'negative' : code === 'money-out-of-range' ? 'range' : 'invalid', decimals: digits };
}

/** The canonical text of an amount (every decimal of the currency) */
export const writeAmount = (minor: number, currency: string): string => formatMoney(minor, currency);

/** An amount for people: «$150.000», «US$1,200.50» in the language of the interface */
export function displayAmount(minor: number, currency: string, locale: string): string {
  const digits = getCurrencyMinorDigits(currency);
  const value = minor / 10 ** digits;
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  } catch {
    return `${formatMoney(minor, currency)} ${currency}`;
  }
}

export interface AmountScale {
  /** In minor units */
  min: number;
  max: number;
  step: number;
}

/** A «round» step: 1, 2 or 5 × a power of ten, of whole units of the currency */
function niceStep(span: number, unitMinor: number): number {
  const target = Math.max(unitMinor, span / 100);
  const pow = 10 ** Math.floor(Math.log10(target / unitMinor));
  for (const k of [1, 2, 5, 10]) if (unitMinor * k * pow >= target) return unitMinor * k * pow;
  return unitMinor * 10 * pow;
}

/** The scale of an amount towards a target (minor units); the value never changes the scale's top */
export function buildAmountScale(targetMinor: number, currency: string): AmountScale {
  const unitMinor = 10 ** getCurrencyMinorDigits(currency);
  const max = Math.max(targetMinor, unitMinor);
  return { min: 0, max, step: niceStep(max, unitMinor) };
}

/** Where the thumb is for an amount (an excess stays at the end and is marked) */
export function amountPosition(s: AmountScale, minor: number): { p: number; exceeds: boolean } {
  if (minor > s.max) return { p: 1, exceeds: true };
  return { p: s.max > s.min ? Math.max(0, (minor - s.min) / (s.max - s.min)) : 0, exceeds: false };
}

/** The amount of a position of the track (on the step; the top is exact) */
export function amountAt(s: AmountScale, p: number): number {
  if (p >= 1) return s.max;
  const raw = s.min + Math.max(0, p) * (s.max - s.min);
  return Math.min(s.max, Math.round(raw / s.step) * s.step);
}

/** The keys of the slider pattern on an amount (from the exact amount, landing on the step) */
export function amountForKey(s: AmountScale, minor: number, key: string): number | null {
  const up = (big: boolean) => {
    const size = big ? s.step * 10 : s.step;
    return Math.min(s.max, (Math.floor(minor / size) + 1) * size);
  };
  const down = (big: boolean) => {
    const size = big ? s.step * 10 : s.step;
    return Math.max(s.min, minor % size === 0 ? minor - size : Math.floor(minor / size) * size);
  };
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return minor >= s.max ? minor : up(false);
    case 'ArrowLeft':
    case 'ArrowDown':
      return down(false);
    case 'PageUp':
      return minor >= s.max ? minor : up(true);
    case 'PageDown':
      return down(true);
    case 'Home':
      return s.min;
    case 'End':
      return Math.max(s.max, minor);
    default:
      return null;
  }
}

export interface AmountDraft {
  text: string;
  /** The last valid amount (minor units) */
  minor: number | null;
  error: AmountError | null;
}

export const amountFromMinor = (minor: number | null, currency: string): AmountDraft => ({ text: minor === null ? '' : writeAmount(minor, currency), minor, error: null });

export function typeAmount(prev: AmountDraft, text: string, currency: string): AmountDraft {
  if (!text.trim()) return { text, minor: null, error: null };
  const r = readAmount(text, currency);
  return r.ok ? { text, minor: r.minor, error: null } : { ...prev, text, error: r.error };
}

/** The required, what there is and what is missing or exceeds, for the labels of the controls */
export function describeTarget(requiredMinor: number, haveMinor: number): { missing: number; excess: number; ratio: number } {
  return { missing: Math.max(0, requiredMinor - haveMinor), excess: Math.max(0, haveMinor - requiredMinor), ratio: requiredMinor > 0 ? haveMinor / requiredMinor : 0 };
}

/* ───────────── Partial quantities (AP2_PARCIAL_MODELO) ───────────── */

/** Reads a contribution («2,5» or «2.5»), up to `decimals` decimals; null when invalid */
export function readQuantityText(text: string, decimals: number): number | null {
  const d = readDecimal(text.trim().replace(',', '.'));
  if (!d.ok || d.negative || d.frac.length > decimals) return null;
  return Number(`${d.int}.${d.frac || '0'}`);
}
