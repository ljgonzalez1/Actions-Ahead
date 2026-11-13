import type { DateBase, DateExpr, DateField, DateOffset, DateUnit, Duration } from '../model.ts';
import { wallDate } from '../timeZone.ts';
import { ExprError } from './req.ts';

/**
 * Date expressions.
 *
 *   2026-11-04            all day (expires when the day ends); also 2026/11/04 and 04/11/2026 (day/month/year)
 *   2026-11-04 11:30      date and time (also 2026-11-04T11:30)
 *   APPT - 1 h            one hour before the scheduled date of APPT
 *   FORM + 8 bd           8 business days later (skips weekends and the plan's holidays)
 *   3 days after X        same as «X + 3 d» (also «before»)
 *   SEND.auto + 1 d       a field of another step
 *   BOOK.value - 10 d     the date entered when BOOK was checked, minus 10 days
 *   SEND.done + 4 w       4 weeks after SEND was checked
 *   today + 3 d · start + 1 mo
 *
 * Fields: date (= start of the range), end, not_before, due, deadline, auto, value, done.
 * Units: min · h · d · bd (business days) · w · mo · y (with English and Spanish synonyms).
 */

const FIELDS: Readonly<Record<string, DateField>> = {
  date: 'date', from: 'date', start: 'date', scheduled: 'date', fecha: 'date', desde: 'date', inicio: 'date',
  end: 'end', to: 'end', until: 'end', finish: 'end', fin: 'end', hasta: 'end', termino: 'end',
  not_before: 'notBefore', notbefore: 'notBefore', no_antes_de: 'notBefore',
  due: 'due', plazo: 'due',
  deadline: 'deadline', expires: 'deadline', vence: 'deadline',
  auto: 'auto', auto_complete: 'auto', autocomplete: 'auto', autocompletar: 'auto',
  value: 'value', input: 'value', entered: 'value', valor: 'value',
  done: 'done', completed: 'done', checked: 'done', hecho: 'done',
};

/** Lowercase without accents, keeping the length (positions still point at the right place) */
export function fold(s: string): string {
  let out = '';
  for (const ch of s) {
    if (ch.length > 1) {
      out += ch;
      continue;
    }
    const low = ch.toLowerCase();
    const c = low.length === 1 ? low : ch;
    const base = c.normalize('NFD').replace(/\p{Diacritic}/gu, '');
    out += base.length === 1 ? base : c;
  }
  return out;
}

/** [pattern, unit, multiplier] (tested on the folded unit word) */
const UNITS: ReadonlyArray<readonly [RegExp, DateUnit, number]> = [
  [/^(bd|business\s+days?|work\s?days?|working\s+days?|dh|d\.h\.|dias?\s+habiles?|habiles?)$/, 'bd', 1],
  [/^(min|mins|minutes?|minutos?)$/, 'min', 1],
  [/^(h|hr|hrs|hours?|horas?|hs)$/, 'h', 1],
  [/^(d|days?|dias?)$/, 'd', 1],
  [/^(w|wk|wks|weeks?|sem|semanas?)$/, 'w', 1],
  [/^(fortnights?|quincenas?)$/, 'd', 15],
  [/^(mo|mos|months?|mes|meses)$/, 'mo', 1],
  [/^(quarters?|trimestres?)$/, 'mo', 3],
  [/^(y|yr|yrs|years?|anos?)$/, 'y', 1],
];

function parseUnit(word: string): { unit: DateUnit; mult: number } | null {
  const w = fold(word).trim().replace(/\s+/g, ' ').replace(/\.+$/, '');
  for (const [re, unit, mult] of UNITS) if (re.test(w)) return { unit, mult };
  return null;
}

const RE_ISO = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/;
const RE_DMY = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?!\d)/;
const RE_TIME = /^(?:\s*t\s*|\s+at\s+|\s+a\s+las?\s+|\s+)(\d{1,2})[:h.](\d{2})(?::(\d{2}))?(?![\d])/i;
const RE_ZONE = /^(z|[+-]\d{2}:?\d{2})(?![\p{L}\p{N}])/iu;

function validDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= wallDate(y, m, 0).getUTCDate();
}

const pad = (n: number) => String(n).padStart(2, '0');

export interface AbsoluteDate {
  iso: string;
  dateOnly: boolean;
  /** Characters read from the start of the text */
  len: number;
}

/** A fixed date at the start of the text → local ISO, or null when the text does not start with a date */
export function parseAbsolute(text: string): AbsoluteDate | null {
  let y: number;
  let mo: number;
  let d: number;
  let len: number;
  let m: RegExpExecArray | null;
  if ((m = RE_ISO.exec(text))) [y, mo, d, len] = [Number(m[1]), Number(m[2]), Number(m[3]), m[0].length];
  else if ((m = RE_DMY.exec(text))) [y, mo, d, len] = [Number(m[3]), Number(m[2]), Number(m[1]), m[0].length];
  else return null;
  if (!validDate(y, mo, d)) throw new ExprError('invalid-date', 0, { value: text.slice(0, len) });
  const iso = `${String(y).padStart(4, '0')}-${pad(mo)}-${pad(d)}`;
  const t = RE_TIME.exec(text.slice(len));
  if (t?.[1] && t[2]) {
    const h = Number(t[1]);
    const min = Number(t[2]);
    if (h > 23 || min > 59 || Number(t[3] ?? 0) > 59) throw new ExprError('invalid-time', len, { value: t[0].trim() });
    const after = len + t[0].length;
    if (RE_ZONE.test(text.slice(after))) throw new ExprError('timezone', after);
    return { iso: `${iso}T${pad(h)}:${pad(min)}${t[3] ? `:${t[3]}` : ''}`, dateOnly: false, len: after };
  }
  return { iso, dateOnly: true, len };
}

/** Word joining two offsets (followed by the next number) */
const CONNECTOR = /^(?:and|plus|y|&|,)\s*(?=[+\-−–—]?\s*\d)/i;

function parseOffsets(text: string, startAt: number, allowUnsigned: boolean): DateOffset[] {
  const out: DateOffset[] = [];
  let i = startAt;
  const n = text.length;
  let lastSign = 1;
  while (i < n) {
    while (i < n && /\s/.test(text[i] ?? '')) i++;
    if (i >= n) break;
    // «1 month and 15 days», «1 mes y 15 días»: a connector between two offsets
    const connector = out.length ? CONNECTOR.exec(text.slice(i)) : null;
    if (connector) i += connector[0].length;
    let sign = 1;
    const c = text[i];
    if (c === '+') i++;
    else if (c === '-' || c === '−' || c === '–' || c === '—') {
      sign = -1;
      i++;
    } else if (out.length) sign = lastSign;
    else if (!allowUnsigned) throw new ExprError('expected-sign', i, { near: text.slice(i, i + 8).trim() });
    while (i < n && /\s/.test(text[i] ?? '')) i++;
    let value: number | null = null;
    const num = /^(\d+(?:[.,]\d+)?)/.exec(text.slice(i));
    if (num?.[1]) {
      value = Number(num[1].replace(',', '.'));
      i += num[1].length;
    }
    while (i < n && /\s/.test(text[i] ?? '')) i++;
    const unitMatch = /^[\p{L}.]+(?:\s+(?:days?|d[ií]as|h[aá]biles?))?/u.exec(text.slice(i));
    if (value === null) {
      // «every week», «month»: no number = 1
      if (allowUnsigned && unitMatch && parseUnit(unitMatch[0])) value = 1;
      else throw new ExprError('expected-number', i, { near: text.slice(i, i + 8).trim() });
    }
    if (!unitMatch) throw new ExprError('missing-unit', i);
    const unit = parseUnit(unitMatch[0]);
    if (!unit) throw new ExprError('unknown-unit', i, { unit: unitMatch[0] });
    let v = value * unit.mult;
    i += unitMatch[0].length;
    let u = unit.unit;
    if (!Number.isInteger(v) && u === 'h' && Number.isInteger(v * 60)) {
      v *= 60;
      u = 'min';
    }
    if (!Number.isInteger(v) && u !== 'h' && u !== 'min') throw new ExprError('decimal-unit', i);
    out.push({ n: sign * v, unit: u });
    lastSign = sign;
  }
  return out;
}

function appendOffsets(e: DateExpr, shift: DateOffset[], src: string): DateExpr {
  if (!shift.length) return { ...e, src };
  if (e.type === 'first') return { ...e, items: e.items.map((i) => appendOffsets(i, shift, i.src)), src };
  return { ...e, offsets: [...e.offsets, ...shift], src };
}

/** Re-throws an error with the position shifted (for sub-expressions) */
function shifted<T>(by: number, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ExprError) throw new ExprError(e.code, e.offset + by, e.params);
    throw e;
  }
}

const RE_NATURAL = /^(.+?)\s+(after|before|despues\s+del?|antes\s+del?)\s+(.+)$/;
const MAX_NESTING = 6;

/** «A | B»: the first of these dates that exists (e.g. «APPT.auto | FORM.done + 2 w») */
const FIRST_OF = '|';

export function parseDateString(src: string): DateExpr {
  const text = src.normalize('NFC').trim().replace(/[.,;]+$/, '').trim();
  if (!text) throw new ExprError('empty', 0);
  if (!text.includes(FIRST_OF)) return parseCore(text, 0);
  const items: DateExpr[] = [];
  let at = 0;
  for (const part of text.split(FIRST_OF)) {
    const lead = part.length - part.trimStart().length;
    const piece = part.trim();
    if (!piece) throw new ExprError('empty', at);
    items.push(shifted(at + lead, () => parseCore(piece, 0)));
    at += part.length + FIRST_OF.length;
  }
  return { type: 'first', items, src: text };
}

function parseCore(text: string, depth: number): DateExpr {
  if (depth > MAX_NESTING) throw new ExprError('too-nested', 0);
  const low = fold(text);

  // «3 business days after C2», «2 weeks before TRIP»
  const nat = RE_NATURAL.exec(low);
  if (nat?.[1] && nat[3]) {
    let dur: DateOffset[] | null = null;
    try {
      dur = parseOffsets(text.slice(0, nat[1].length), 0, true);
    } catch {
      dur = null;
    }
    if (dur?.length && dur.every((o) => o.n >= 0)) {
      const sign = nat[2]?.startsWith('before') || nat[2]?.startsWith('antes') ? -1 : 1;
      const at = text.length - nat[3].length;
      const base = shifted(at, () => parseCore(text.slice(at), depth + 1));
      return appendOffsets(
        base,
        dur.map((o) => ({ n: o.n * sign, unit: o.unit })),
        text,
      );
    }
  }

  let base: DateBase;
  let rest: number;
  const abs = parseAbsolute(text);
  if (abs) {
    base = { type: 'abs', iso: abs.iso, dateOnly: abs.dateOnly };
    rest = abs.len;
  } else {
    const kw = /^(today|now|hoy|start|plan\s+start|inicio)(?![\p{L}\p{N}_.])/u.exec(low);
    if (kw?.[1]) {
      base = kw[1] === 'today' || kw[1] === 'now' || kw[1] === 'hoy' ? { type: 'today' } : { type: 'start' };
      rest = kw[0].length;
    } else {
      if (/^(tomorrow|yesterday|manana|ayer)(?![\p{L}])/u.test(low)) throw new ExprError('relative-word', 0);
      const m = /^([\p{L}\p{N}_]+)(?:\.([\p{L}_]+))?/u.exec(text);
      if (!m || !m[1]) throw new ExprError('not-a-date', 0, { value: text });
      const word = m[1];
      rest = m[0].length;
      const field = m[2] ? FIELDS[fold(m[2])] : 'date';
      if (!field) throw new ExprError('unknown-field', word.length + 1, { field: m[2] ?? '' });
      base = { type: 'ref', id: word, field };
    }
  }
  const offsets = parseOffsets(text, rest, false);
  return { type: 'calc', base, offsets, src: text };
}

const PERIOD_WORDS: ReadonlyArray<readonly [RegExp, DateOffset]> = [
  [/^(daily|every\s+day|diari[oa]|cada\s+dia)$/, { n: 1, unit: 'd' }],
  [/^(weekly|every\s+week|semanal|cada\s+semana)$/, { n: 1, unit: 'w' }],
  [/^(monthly|every\s+month|mensual|cada\s+mes)$/, { n: 1, unit: 'mo' }],
  [/^(yearly|annually|every\s+year|anual|cada\s+ano)$/, { n: 1, unit: 'y' }],
];

export function parseDuration(src: string): Duration {
  let text = src.normalize('NFC').trim();
  const low = fold(text);
  for (const [re, o] of PERIOD_WORDS) if (re.test(low)) return { offsets: [o], src: text };
  const lead = /^(every|for|within|in|cada|durante|por)\s+/.exec(low);
  if (lead) text = text.slice(lead[0].length);
  const offsets = parseOffsets(text, 0, true);
  if (!offsets.length) throw new ExprError('empty', 0);
  if (offsets.some((o) => o.n < 0)) throw new ExprError('negative-duration', 0);
  return { offsets, src: src.trim() };
}

/** A range written in one text: «2027-02-05 to 2027-02-20», «2026-11-10 09:00 - 11:00» */
export function parseDateRange(src: string): { from: string; to: string } | null {
  const text = src.normalize('NFC').trim();
  const seps = [/\s+(?:to|until|al|hasta)\s+/i, /\s*[–—]\s*/, /\s+-\s+/, /\s+a\s+(?!las?\s)/i];
  for (const re of seps) {
    const m = re.exec(text);
    if (!m) continue;
    const left = text.slice(0, m.index).trim();
    const right = text.slice(m.index + m[0].length).trim();
    let l: AbsoluteDate | null = null;
    let r: AbsoluteDate | null = null;
    try {
      l = parseAbsolute(left);
      r = parseAbsolute(right);
    } catch {
      continue;
    }
    if (l && l.len === left.length) {
      if (r && r.len === right.length) return { from: l.iso, to: r.iso };
      const t = /^(\d{1,2})[:h.](\d{2})$/.exec(right);
      if (t?.[1] && t[2] && Number(t[1]) <= 23 && Number(t[2]) <= 59) return { from: l.iso, to: `${l.iso.slice(0, 10)}T${pad(Number(t[1]))}:${t[2]}` };
    }
  }
  return null;
}

export function refsOfDate(e: DateExpr | null | undefined): Array<{ id: string; field: DateField }> {
  if (!e) return [];
  if (e.type === 'first') return e.items.flatMap(refsOfDate);
  return e.base.type === 'ref' ? [{ id: e.base.id, field: e.base.field }] : [];
}

export function mapDateIds(e: DateExpr, fn: (id: string) => string): DateExpr {
  if (e.type === 'first') return { ...e, items: e.items.map((i) => mapDateIds(i, fn)) };
  if (e.base.type !== 'ref') return e;
  return { ...e, base: { ...e.base, id: fn(e.base.id) } };
}

/** Rewrites the references (key and field) of an expression; null drops the item */
export function mapDateRefs(e: DateExpr, fn: (id: string, field: DateField) => DateBase | null): DateExpr | null {
  if (e.type === 'first') {
    const items = e.items.map((i) => mapDateRefs(i, fn)).filter((i): i is DateExpr => !!i);
    if (!items.length) return null;
    return items.length === 1 ? (items[0] ?? null) : { ...e, items };
  }
  if (e.base.type !== 'ref') return e;
  const base = fn(e.base.id, e.base.field);
  return base ? { ...e, base } : null;
}

/** Is it a fixed date (absolute, or relative to the plan start only)? */
export function isStaticDate(e: DateExpr | null): boolean {
  if (!e) return false;
  if (e.type === 'first') return e.items.every(isStaticDate);
  return e.base.type === 'abs' || e.base.type === 'start';
}

/** Does the expression depend on «today» (changes every day)? */
export function usesToday(e: DateExpr | null): boolean {
  if (!e) return false;
  if (e.type === 'first') return e.items.some(usesToday);
  return e.base.type === 'today';
}

/** Canonical name of a date field as written in YAML («X.not_before») */
export const FIELD_KEYWORD: Readonly<Record<DateField, string>> = {
  date: 'date',
  end: 'end',
  notBefore: 'not_before',
  due: 'due',
  deadline: 'deadline',
  auto: 'auto',
  value: 'value',
  done: 'done',
};

/** Canonical text of an offset: «+ 3 d», «- 90 min» */
export function formatOffset(o: DateOffset): string {
  return `${o.n < 0 ? '-' : '+'} ${Math.abs(o.n)} ${o.unit}`;
}

/** Canonical text of an expression (used when keys are renamed) */
export function formatDateExpr(e: DateExpr): string {
  if (e.type === 'first') return e.items.map(formatDateExpr).join(' | ');
  const b = e.base;
  const base =
    b.type === 'abs' ? b.iso.replace('T', ' ') : b.type === 'today' ? 'today' : b.type === 'start' ? 'start' : b.field === 'date' ? b.id : `${b.id}.${FIELD_KEYWORD[b.field]}`;
  return [base, ...e.offsets.map(formatOffset)].join(' ');
}
