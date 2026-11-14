import type { ReqAtom, ReqExpr, ReqThreshold } from '../model.ts';

/**
 * Requirement expressions.
 *
 *   A1                     step A1 is done
 *   DEC=«Yes»              decision DEC has option «Yes» chosen (also DEC="Yes", DEC=Yes)
 *   A1 and A2   (A1, A2)   all        — also: &, &&, +   (Spanish «y» is accepted)
 *   P2 or P4               any        — also: |, ||, /   (Spanish «o» is accepted)
 *   A, B or C              commas take the meaning of their group (here: any)
 *   CF and (E2 or E4)      parentheses; «and» binds tighter than «or»
 *   D3 and not D4          «not»: not done yet — also: !, ¬ (Spanish «no»). Meant for blocked_if
 *   SAVE>=60%  RUN>=40     v0.8.3 partial requirement: at least 60 % (or 40 units) of the quantity or
 *                          money of SAVE (AP2_PARCIAL_MODELO); without a threshold the step must be done
 *   PAY.available          v0.8.3: the free money of PAY covers its amount, without paying it (AP2_DINERO_MODELO)
 *
 * In YAML also:  list = all · {all: [...]} · {any: [...]} · {step: CF, label: "valid ID", style: critical}
 */

/** Parse error: a stable code (localized by the interface) and the offending position */
export class ExprError extends Error {
  constructor(
    public readonly code: ExprErrorCode,
    public readonly offset: number,
    public readonly params: Readonly<Record<string, string>> = {},
  ) {
    super(code);
    this.name = 'ExprError';
  }
}

export type ExprErrorCode =
  | 'unclosed-quote'
  | 'missing-option'
  | 'unexpected-char'
  | 'unexpected-end'
  | 'unclosed-paren'
  | 'stray-paren'
  | 'missing-step'
  | 'trailing-text'
  | 'empty'
  | 'not-a-date'
  | 'invalid-date'
  | 'invalid-time'
  | 'unknown-field'
  | 'expected-sign'
  | 'expected-number'
  | 'missing-unit'
  | 'unknown-unit'
  | 'decimal-unit'
  | 'negative-duration'
  | 'too-nested'
  | 'relative-word'
  | 'timezone'
  | 'invalid-threshold';

export const ID_PATTERN = /^[\p{L}\p{N}_]{1,64}$/u;
const ID_CHARS = /[\p{L}\p{N}_]/u;
const KEYWORDS_AND = new Set(['and', 'y']);
const KEYWORDS_OR = new Set(['or', 'o']);
const KEYWORDS_NOT = new Set(['not', 'no']);
/** Words that cannot be used as keys */
export const RESERVED_IDS = new Set(['and', 'or', 'not', 'y', 'o', 'no', 'none', 'ninguno', 'all', 'any', 'today', 'start', 'previous']);

export function atom(id: string, option: string | null = null, extra: Partial<ReqAtom> = {}): ReqExpr {
  const a: ReqAtom = { id, option, label: extra.label ?? null, strong: extra.strong ?? false, ...(extra.atLeast ? { atLeast: extra.atLeast } : {}), ...(extra.paidAtLeast ? { paidAtLeast: extra.paidAtLeast } : {}) };
  if (extra.min) a.min = extra.min;
  if (extra.measure) a.measure = extra.measure;
  return { op: 'atom', atom: a };
}

export function all(items: ReqExpr[]): ReqExpr | null {
  const flat = items.flatMap((i) => (i.op === 'all' ? i.items : [i]));
  if (!flat.length) return null;
  return flat.length === 1 ? (flat[0] ?? null) : { op: 'all', items: flat };
}

export function any(items: ReqExpr[]): ReqExpr | null {
  const flat = items.flatMap((i) => (i.op === 'any' ? i.items : [i]));
  if (!flat.length) return null;
  return flat.length === 1 ? (flat[0] ?? null) : { op: 'any', items: flat };
}

/* ───────────── Text → expression ───────────── */

type Tok =
  | { t: 'and'; at: number }
  | { t: 'or'; at: number }
  | { t: 'not'; at: number }
  | { t: 'comma'; at: number }
  | { t: '('; at: number }
  | { t: ')'; at: number }
  | { t: 'atom'; at: number; id: string; option: string | null; min?: ReqThreshold | null; measure?: 'available' | null };

const QUOTES: Record<string, string> = { '"': '"', "'": "'", '«': '»', '“': '”', '”': '”', '„': '“', '‘': '’', '’': '’', '‹': '›' };

/** Words meaning «no requirements» */
export const NO_REQ = /^(none|nothing|no requirements?|n\/a|na|null|-|—|–|~|ninguno|ninguna|nada|sin requisitos?)$/i;

function tokenize(src: string, lenient: boolean, skipped: string[]): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  const isWs = (c: string | undefined) => c !== undefined && /\s/.test(c);
  while (i < n) {
    const c = src[i] ?? '';
    if (isWs(c)) {
      i++;
      continue;
    }
    if (c === '(' || c === ')' || c === '[' || c === ']') {
      out.push({ t: c === '(' || c === '[' ? '(' : ')', at: i });
      i++;
      continue;
    }
    if (c === ',' || c === ';') {
      out.push({ t: 'comma', at: i });
      i++;
      continue;
    }
    if (c === '&' || c === '+' || c === '∧') {
      out.push({ t: 'and', at: i });
      i += src.startsWith('&&', i) ? 2 : 1;
      continue;
    }
    if (c === '|' || c === '∨' || c === '/') {
      out.push({ t: 'or', at: i });
      i += src.startsWith('||', i) ? 2 : 1;
      continue;
    }
    if (c === '!' || c === '¬') {
      out.push({ t: 'not', at: i });
      i++;
      continue;
    }
    if (ID_CHARS.test(c)) {
      const start = i;
      while (i < n && ID_CHARS.test(src[i] ?? '')) i++;
      let word = src.slice(start, i);
      // v0.8.3: «ID.available» (money): a measure, not part of the key
      let measure: 'available' | null = null;
      if (src[i] === '.' && /^available(?![\p{L}\p{N}_])/u.test(src.slice(i + 1))) {
        measure = 'available';
        i += 1 + 'available'.length;
      }
      // When rescuing: «STEP-1» or «LINE.STEP» are one key (joined with «_»), not two steps
      if (lenient && !measure)
        while ((src[i] === '-' || src[i] === '.') && ID_CHARS.test(src[i + 1] ?? '')) {
          i++;
          const from = i;
          while (i < n && ID_CHARS.test(src[i] ?? '')) i++;
          word += `_${src.slice(from, i)}`;
        }
      const lower = word.toLowerCase();
      // A keyword only when it stands alone (not part of a key)
      if (KEYWORDS_AND.has(lower) && src[i] !== '=') {
        out.push({ t: 'and', at: start });
        continue;
      }
      if (KEYWORDS_OR.has(lower) && src[i] !== '=') {
        out.push({ t: 'or', at: start });
        continue;
      }
      if (KEYWORDS_NOT.has(lower) && src[i] !== '=') {
        out.push({ t: 'not', at: start });
        continue;
      }
      let option: string | null = null;
      let j = i;
      while (j < n && isWs(src[j])) j++;
      // v0.8.3: «ID>=60%» / «ID >= 40» (AP2_PARCIAL_MODELO)
      if (!measure && (src.startsWith('>=', j) || src[j] === '≥')) {
        j += src[j] === '≥' ? 1 : 2;
        while (j < n && isWs(src[j])) j++;
        const m = /^(\d+(?:\.\d+)?)\s*(%?)/.exec(src.slice(j));
        if (!m || !m[1]) {
          if (!lenient) throw new ExprError('invalid-threshold', j, { id: word });
          // Rescued: the step itself (the threshold that cannot be read is reported as fixed)
          skipped.push(`${word}>=`);
          out.push({ t: 'atom', at: start, id: word, option: null });
          i = j;
          continue;
        }
        const amount = Number(m[1]);
        const percent = m[2] === '%';
        j += m[0].length;
        out.push({ t: 'atom', at: start, id: word, option: null, min: percent ? { amount, percent: true } : { amount, percent: false } });
        i = j;
        continue;
      }
      if (measure) {
        out.push({ t: 'atom', at: start, id: word, option: null, measure });
        continue;
      }
      if (src[j] === '=' || (src[j] === ':' && src[j + 1] !== ':')) {
        j++;
        while (src[j] === '=') j++;
        while (j < n && isWs(src[j])) j++;
        const q = src[j] ?? '';
        const close = QUOTES[q];
        if (close) {
          let end = src.indexOf(close, j + 1);
          if (end < 0 && close !== q) end = src.indexOf(q, j + 1);
          if (end < 0) {
            if (!lenient) throw new ExprError('unclosed-quote', j, { id: word });
            end = n;
          }
          option = src.slice(j + 1, end).trim();
          j = Math.min(n, end + 1);
        } else {
          const optStart = j;
          while (j < n) {
            const ch = src[j] ?? '';
            if (ch === ')' || ch === ']' || ch === ',' || ch === ';' || ch === '&' || ch === '|') break;
            if (isWs(ch)) {
              const rest = src.slice(j);
              if (/^\s+(and|or|y|o)(\s|\(|$)/i.test(rest) || /^\s*[)\]&|,;]/.test(rest) || /^\s*$/.test(rest)) break;
            }
            j++;
          }
          option = src.slice(optStart, j).trim();
        }
        if (!option) {
          if (!lenient) throw new ExprError('missing-option', j, { id: word });
          option = null;
          skipped.push(`${word}=`);
        }
      }
      out.push({ t: 'atom', at: start, id: word, option });
      i = j > i ? j : i;
      continue;
    }
    if (!lenient) throw new ExprError('unexpected-char', i, { char: c });
    skipped.push(c);
    i++;
  }
  return out;
}

/** Commas take the meaning of their group: «A, B and C» = all · «A, B or C» = any */
function resolveCommas(toks: Tok[]): Tok[] {
  const out = toks.map((t) => ({ ...t }));
  type Frame = { commas: number[]; and: boolean; or: boolean };
  const stack: Frame[] = [{ commas: [], and: false, or: false }];
  const close = (f: Frame) => {
    const as: 'and' | 'or' = !f.and && f.or ? 'or' : 'and';
    for (const i of f.commas) {
      const t = out[i];
      if (t) out[i] = { t: as, at: t.at };
    }
  };
  out.forEach((t, i) => {
    const top = stack[stack.length - 1];
    if (!top) return;
    if (t.t === '(') stack.push({ commas: [], and: false, or: false });
    else if (t.t === ')') {
      if (stack.length > 1) close(stack.pop() as Frame);
    } else if (t.t === 'comma') top.commas.push(i);
    else if (t.t === 'and') top.and = true;
    else if (t.t === 'or') top.or = true;
  });
  while (stack.length) close(stack.pop() as Frame);
  return out;
}

function parseTokens(toks: Tok[], text: string): ReqExpr {
  let pos = 0;
  const peek = () => toks[pos];
  const parseOr = (): ReqExpr => {
    const items = [parseAnd()];
    while (peek()?.t === 'or') {
      pos++;
      items.push(parseAnd());
    }
    return items.length === 1 ? (items[0] as ReqExpr) : { op: 'any', items };
  };
  const parseAnd = (): ReqExpr => {
    const items = [parseUnary()];
    while (peek()?.t === 'and') {
      pos++;
      items.push(parseUnary());
    }
    return items.length === 1 ? (items[0] as ReqExpr) : { op: 'all', items };
  };
  const parseUnary = (): ReqExpr => {
    const t = peek();
    if (!t) throw new ExprError('unexpected-end', text.length);
    if (t.t === '(') {
      pos++;
      const e = parseOr();
      const close = peek();
      if (close?.t !== ')') throw new ExprError('unclosed-paren', close?.at ?? text.length);
      pos++;
      return e;
    }
    if (t.t === 'atom') {
      pos++;
      return atom(t.id, t.option, { min: t.min ?? null, measure: t.measure ?? null });
    }
    if (t.t === 'not') {
      pos++;
      return { op: 'not', item: parseUnary() };
    }
    if (t.t === ')') throw new ExprError('stray-paren', t.at);
    throw new ExprError('missing-step', t.at, { near: text.slice(t.at, t.at + 3).trim() });
  };
  const e = parseOr();
  const rest = peek();
  if (rest) throw new ExprError('trailing-text', rest.at);
  return simplify(e);
}

/** Drops the words around the expression: «after A1.», «requires A1 and A2» */
function trimReq(src: string): string {
  return src
    .normalize('NFC')
    .trim()
    .replace(/^(?:requires?|requirements?|depends\s+on|after|once|requiere|requisitos?|depende\s+de|despu[eé]s\s+del?|tras)\s*:?\s+/i, '')
    .replace(/[.;:]+$/, '')
    .trim();
}

export function parseReqString(src: string): ReqExpr | null {
  const text = trimReq(src);
  if (!text || NO_REQ.test(text)) return null;
  return parseTokens(resolveCommas(tokenize(text, false, [])), text);
}

/**
 * Like parseReqString, but rescues expressions with small mistakes (stray characters, extra
 * operators, unclosed parentheses, «A1 A2» without «and»). When it had to fix something,
 * `fixed` is the expression as it was understood.
 */
export function parseReqLenient(src: string): { expr: ReqExpr | null; fixed: string | null; error: ExprError | null } {
  const text = trimReq(src);
  if (!text || NO_REQ.test(text)) return { expr: null, fixed: null, error: null };
  let first: ExprError;
  try {
    return { expr: parseTokens(resolveCommas(tokenize(text, false, [])), text), fixed: null, error: null };
  } catch (e) {
    if (!(e instanceof ExprError)) throw e;
    first = e;
  }
  const skipped: string[] = [];
  const toks = tokenize(text, true, skipped);
  // Structure: no operators at the ends or repeated, balanced parentheses, «A B» = «A and B»
  const fixedToks: Tok[] = [];
  let depth = 0;
  for (const t of toks) {
    // A lone «not» before an operator or «)» negates nothing
    while ((t.t === 'and' || t.t === 'or' || t.t === 'comma' || t.t === ')') && fixedToks[fixedToks.length - 1]?.t === 'not') fixedToks.pop();
    const prev = fixedToks[fixedToks.length - 1];
    const isOp = t.t === 'and' || t.t === 'or' || t.t === 'comma';
    if (isOp) {
      if (!prev || prev.t === '(' || prev.t === 'and' || prev.t === 'or' || prev.t === 'comma') continue;
      fixedToks.push(t);
      continue;
    }
    if (t.t === ')') {
      if (depth === 0) continue;
      if (prev && (prev.t === 'and' || prev.t === 'or' || prev.t === 'comma')) fixedToks.pop();
      if (fixedToks[fixedToks.length - 1]?.t === '(') {
        fixedToks.pop();
        depth--;
        continue;
      }
      depth--;
      fixedToks.push(t);
      continue;
    }
    // atom or «(»
    if (prev && (prev.t === 'atom' || prev.t === ')')) fixedToks.push({ t: 'and', at: t.at });
    if (t.t === '(') depth++;
    fixedToks.push(t);
  }
  while (fixedToks.length) {
    const last = fixedToks[fixedToks.length - 1];
    if (last && (last.t === 'and' || last.t === 'or' || last.t === 'comma' || last.t === 'not' || last.t === '(')) {
      if (last.t === '(') depth--;
      fixedToks.pop();
    } else break;
  }
  while (depth-- > 0) fixedToks.push({ t: ')', at: text.length });
  if (!fixedToks.some((t) => t.t === 'atom')) return { expr: null, fixed: null, error: first };
  try {
    const expr = parseTokens(resolveCommas(fixedToks), text);
    return { expr, fixed: formatReq(expr), error: first };
  } catch {
    return { expr: null, fixed: null, error: first };
  }
}

export function simplify(e: ReqExpr): ReqExpr {
  if (e.op === 'atom') return e;
  if (e.op === 'not') return e.item.op === 'not' ? simplify(e.item.item) : { op: 'not', item: simplify(e.item) };
  const items = e.items.map(simplify);
  return (e.op === 'all' ? all(items) : any(items)) ?? e;
}

/* ───────────── Utilities ───────────── */

export function atomsOf(e: ReqExpr | null): ReqAtom[] {
  if (!e) return [];
  if (e.op === 'atom') return [e.atom];
  if (e.op === 'not') return atomsOf(e.item);
  return e.items.flatMap(atomsOf);
}

/** Does the expression use «not»? */
export function hasNot(e: ReqExpr | null): boolean {
  if (!e || e.op === 'atom') return false;
  if (e.op === 'not') return true;
  return e.items.some(hasNot);
}

/**
 * Splits the «not» out of a requirement. «A and not B» holds when A is done and B is not: the same
 * as requiring A with «blocked_if: B», so B moves to the block. A «not» inside an alternative
 * («A or not B») has no such equivalent and is dropped.
 */
export function liftNegations(e: ReqExpr | null): { req: ReqExpr | null; block: ReqExpr | null; dropped: number } {
  if (!e) return { req: null, block: null, dropped: 0 };
  const top = e.op === 'all' ? e.items : [e];
  const negated = top.filter((i): i is Extract<ReqExpr, { op: 'not' }> => i.op === 'not').map((i) => i.item);
  let dropped = 0;
  const strip = (x: ReqExpr): ReqExpr | null => {
    if (x.op === 'atom') return x;
    if (x.op === 'not') {
      dropped++;
      return null;
    }
    const items = x.items.map(strip).filter((i): i is ReqExpr => !!i);
    return x.op === 'all' ? all(items) : any(items);
  };
  const rest = top.filter((i) => i.op !== 'not').map(strip).filter((i): i is ReqExpr => !!i);
  return { req: all(rest), block: any(negated), dropped };
}

export function mapReqIds(e: ReqExpr, fn: (id: string) => string): ReqExpr {
  if (e.op === 'atom') return { op: 'atom', atom: { ...e.atom, id: fn(e.atom.id) } };
  if (e.op === 'not') return { op: 'not', item: mapReqIds(e.item, fn) };
  return { op: e.op, items: e.items.map((i) => mapReqIds(i, fn)) };
}

/** Removes the atoms for which `keep` returns false (and the groups left empty) */
export function filterReq(e: ReqExpr | null, keep: (a: ReqAtom) => boolean): ReqExpr | null {
  if (!e) return null;
  if (e.op === 'atom') return keep(e.atom) ? e : null;
  if (e.op === 'not') {
    const item = filterReq(e.item, keep);
    return item ? { op: 'not', item } : null;
  }
  const items = e.items.map((i) => filterReq(i, keep)).filter((i): i is ReqExpr => !!i);
  return e.op === 'all' ? all(items) : any(items);
}

/** Canonical text: «CF and (E2 or E4)», «DEC=«Yes»». `name` can replace keys by titles for display */
export function formatReq(e: ReqExpr | null, name: (id: string) => string = (id) => id, top = true): string {
  if (!e) return 'none';
  if (e.op === 'atom') {
    const base = name(e.atom.id);
    if (e.atom.min) return `${base}>=${e.atom.min.amount}${e.atom.min.percent ? '%' : ''}`;
    if (e.atom.measure) return `${base}.${e.atom.measure}`;
    return e.atom.option ? `${base}=«${e.atom.option}»` : base;
  }
  if (e.op === 'not') return `not ${e.item.op === 'atom' || e.item.op === 'not' ? formatReq(e.item, name, false) : `(${formatReq(e.item, name)})`}`;
  const sep = e.op === 'all' ? ' and ' : ' or ';
  const body = e.items.map((i) => formatReq(i, name, false)).join(sep);
  return top || e.op === 'all' ? body : `(${body})`;
}
