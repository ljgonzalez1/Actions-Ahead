import { COLOR_ALIASES, NAMED_COLORS } from '@plan/config';
import { fold, formatDateExpr } from '../expr/date.ts';
import { formatReq } from '../expr/req.ts';
import type { DateExpr, Duration, ReqExpr } from '../model.ts';

/**
 * Format 5 writes expressions in one systematic, English form. The reader still understands the
 * usual variants (other languages, synonyms, symbols) only to explain the rejection with the exact
 * text expected: «FORM + 8 días hábiles» → write «FORM + 8 bd».
 *
 * Every function returns the canonical text when the written one is not canonical, or null.
 */

const UNIT = '(?:min|h|d|bd|w|mo|y)';
const FIELD = '(?:date|end|not_before|due|deadline|auto|value|done)';
const ABS = '\\d{4}-\\d{2}-\\d{2}(?:[ T]\\d{2}:\\d{2})?';
const ID = '[A-Za-z][A-Za-z0-9_]*';
const OFFSET = `\\s*[+-]\\s*\\d+\\s*${UNIT}(?![A-Za-z0-9_])`;
const ITEM_RE = new RegExp(`^\\s*(${ABS}|${ID}(?:\\.${FIELD})?)((?:${OFFSET})*)\\s*$`);
const DURATION_RE = new RegExp(`^\\s*\\d+\\s*${UNIT}(?:\\s+\\d+\\s*${UNIT})*\\s*$`);

/** Words that are operators in other languages (or in another case), never step keys */
const OPERATOR_WORDS = new Set([
  'y', 'e', 'u', 'o', 'ou', 'oppure', 'et', 'und', 'oder', 'ni', 'no', 'non', 'nao', 'nicht', 'sin',
  'और', 'या', 'नहीं', 'तथा', 'एवं',
]);
const OPERATORS = new Set(['and', 'or', 'not']);

/** Canonical text of a date expression when `raw` is not written in the canonical form */
export function dateNotCanonical(raw: string, parsed: DateExpr): string | null {
  const canonical = formatDateExpr(parsed);
  const items = raw.split('|');
  const parsedItems = parsed.type === 'first' ? parsed.items : [parsed];
  if (items.length !== parsedItems.length) return canonical;
  for (let i = 0; i < items.length; i++) {
    const m = ITEM_RE.exec(items[i] ?? '');
    const p = parsedItems[i];
    if (!m || !p || p.type !== 'calc') return canonical;
    const base = m[1] ?? '';
    // «today» and «start» must be written so (not «hoy», «now», «inicio»…)
    if (p.base.type === 'today' && base !== 'today') return canonical;
    if (p.base.type === 'start' && base !== 'start') return canonical;
    if (p.base.type === 'ref' && (base === 'today' || base === 'start')) return canonical;
    if (p.base.type === 'abs' && !new RegExp(`^${ABS}$`).test(base)) return canonical;
    // Every offset of the parsed expression comes from the text as written (no conversions)
    const written = (m[2] ?? '').match(new RegExp(OFFSET, 'g')) ?? [];
    if (written.length !== p.offsets.length) return canonical;
    for (let k = 0; k < written.length; k++) {
      const w = /([+-])\s*(\d+)\s*([a-z]+)/.exec(written[k] ?? '');
      const o = p.offsets[k];
      if (!w || !o) return canonical;
      const n = Number(w[2]) * (w[1] === '-' ? -1 : 1);
      if (n !== o.n || w[3] !== o.unit) return canonical;
    }
  }
  return null;
}

/** Canonical text of a duration («90 min», «1 mo 15 d») */
export function formatDuration(d: Duration): string {
  return d.offsets.map((o) => `${Math.abs(o.n)} ${o.unit}`).join(' ');
}

export function durationNotCanonical(raw: string | number, parsed: Duration): string | null {
  const canonical = formatDuration(parsed);
  if (typeof raw === 'number') return canonical;
  if (!DURATION_RE.test(raw)) return canonical;
  const written = raw.trim().split(/\s+(?=\d)/);
  if (written.length !== parsed.offsets.length) return canonical;
  return written.every((w, i) => {
    const m = /^(\d+)\s*([a-z]+)$/.exec(w.trim());
    const o = parsed.offsets[i];
    return !!m && !!o && Number(m[1]) === Math.abs(o.n) && m[2] === o.unit;
  })
    ? null
    : canonical;
}

const QUOTE_OPEN = new Set(['"', "'", '«', '“', '„', '‘', '‹']);
const QUOTE_CLOSE: Readonly<Record<string, string>> = { '"': '"', "'": "'", '«': '»', '“': '”', '„': '“', '‘': '’', '‹': '›' };

/**
 * Requirements use «and», «or», «not», parentheses and «DECISION=«Option»». Symbols (&, |, !, «,»)
 * and operators in other languages or in uppercase are not canonical.
 */
export function reqNotCanonical(raw: string, parsed: ReqExpr | null): string | null {
  const canonical = formatReq(parsed);
  const text = raw.trim();
  if (!parsed) return text === 'none' || text === '' ? null : canonical;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i] ?? '';
    if (/\s/.test(c) || c === '(' || c === ')') {
      i++;
      continue;
    }
    if (/[\p{L}\p{N}_]/u.test(c)) {
      const start = i;
      while (i < n && /[\p{L}\p{N}_\p{M}]/u.test(text[i] ?? '')) i++;
      const word = text.slice(start, i);
      // v0.8.3: «STEP.available» and «STEP>=60%» / «STEP>=40» (AP2_PARCIAL_MODELO) are canonical
      if (text.startsWith('.available', i)) {
        i += '.available'.length;
        continue;
      }
      const threshold = /^>=\d+(?:\.\d+)?%?/.exec(text.slice(i));
      if (threshold) {
        i += threshold[0].length;
        continue;
      }
      let j = i;
      while (j < n && /\s/.test(text[j] ?? '')) j++;
      if (text[j] === '=') {
        // DECISION=«Option»: the option is free text (any language)
        j++;
        while (j < n && /\s/.test(text[j] ?? '')) j++;
        const q = text[j] ?? '';
        if (QUOTE_OPEN.has(q)) {
          const end = text.indexOf(QUOTE_CLOSE[q] ?? q, j + 1);
          if (end < 0) return canonical;
          i = end + 1;
        } else {
          while (j < n && !/[\s()]/.test(text[j] ?? '')) j++;
          i = j;
        }
        continue;
      }
      if (OPERATORS.has(word)) continue;
      const low = fold(word);
      if (OPERATORS.has(low) || OPERATOR_WORDS.has(low) || OPERATOR_WORDS.has(word)) return canonical;
      continue;
    }
    // &, |, !, «,», «;», «+», «/», brackets…
    return canonical;
  }
  return null;
}

/** English name of a color written in another language or as a synonym («rojo» → «red») */
export function colorNotCanonical(raw: string): string | null {
  const v = raw.trim();
  if (v.startsWith('#') || /^\d+(\.\d+)?$/.test(v)) return null;
  if (Object.hasOwn(NAMED_COLORS, v)) return null;
  const k = fold(v).replace(/\s+/g, '');
  if (Object.hasOwn(NAMED_COLORS, k)) return k;
  return COLOR_ALIASES[k] ?? null;
}
