import { isAlias, isMap, isPair, isScalar, isSeq, LineCounter, parseAllDocuments, Scalar, type Document, type YAMLError } from 'yaml';
import type { SourcePath } from '../model.ts';
import type { Origin } from './normalize.ts';

/**
 * YAML parsing with positions. Custom tags are disabled and aliases are limited: a malicious
 * file can neither run code nor expand without bound.
 */

/** Upper bound of alias expansions while converting the YAML to data */
export const MAX_ALIAS_COUNT = 0;
const MAX_DOCUMENT_DEPTH = 64;

export type YamlErrorKind =
  | 'indent'
  | 'colon'
  | 'not-key-value'
  | 'quote'
  | 'bracket'
  | 'brace'
  | 'tab'
  | 'list-as-key'
  | 'missing-colon'
  | 'reserved-char'
  | 'duplicate-key'
  | 'other';

export interface YamlProblem {
  kind: YamlErrorKind;
  /** Character for «reserved-char», first line of the parser message for «other» */
  detail: string;
  line?: number;
  col?: number;
}

const KINDS: ReadonlyArray<readonly [RegExp, YamlErrorKind]> = [
  [/Sequence item without - indicator/, 'indent'],
  [/All mapping items must start at the same column/, 'indent'],
  [/Nested mappings are not allowed in compact mappings/, 'colon'],
  [/Implicit keys need to be on a single line/, 'not-key-value'],
  [/Missing closing ["']quote/, 'quote'],
  [/Flow sequence .*end with a \]/, 'bracket'],
  [/Flow map .*end with a \}/, 'brace'],
  [/Tabs are not allowed/, 'tab'],
  [/A block sequence may not be used as an implicit map key/, 'list-as-key'],
  [/Implicit map keys need to be followed by map values/, 'missing-colon'],
  [/Plain value cannot start with reserved character/, 'reserved-char'],
];

const CODE_KINDS: Readonly<Record<string, YamlErrorKind>> = {
  DUPLICATE_KEY: 'duplicate-key',
  TAB_AS_INDENT: 'tab',
  BAD_INDENT: 'indent',
  MISSING_CHAR: 'quote',
  BLOCK_AS_IMPLICIT_KEY: 'not-key-value',
  MULTILINE_IMPLICIT_KEY: 'not-key-value',
  BAD_SCALAR_START: 'reserved-char',
};

function classify(code: string, message: string): { kind: YamlErrorKind; detail: string } {
  const first = message.split('\n')[0] ?? message;
  for (const [re, kind] of KINDS)
    if (re.test(first)) return { kind, detail: kind === 'reserved-char' ? (/character (\S)/.exec(first)?.[1] ?? '') : first };
  return { kind: CODE_KINDS[code] ?? 'other', detail: first };
}

export interface ParsedYaml {
  doc: Document.Parsed | null;
  /** Number of non-empty YAML documents in the text (several «---») */
  documents: number;
  lc: LineCounter;
  problems: YamlProblem[];
}

/** NUL cannot occur literally in a YAML 1.2 stream, including inside quoted scalars.
 * Detect it before yaml.parseAllDocuments: some parser versions accept it as plain text.
 * Unlike harmless Unicode formatting cleanup, this is a malformed input, not a repair.
 */
export function invalidYamlNul(text: string): { line: number; col: number } | null {
  const at = text.indexOf('\0');
  if (at < 0) return null;
  const before = text.slice(0, at);
  const lines = before.split(/\r\n|\n|\r/);
  return { line: lines.length, col: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

export function parseYaml(text: string): ParsedYaml {
  const lc = new LineCounter();
  const invalid = invalidYamlNul(text);
  if (invalid) return { doc: null, documents: 0, lc, problems: [{ kind: 'reserved-char', detail: 'NUL (U+0000) is not permitted in YAML', ...invalid }] };
  let docs: ReturnType<typeof parseAllDocuments>;
  try {
    docs = parseAllDocuments(text, { lineCounter: lc, prettyErrors: false, merge: false, uniqueKeys: true, version: '1.2', strict: true, customTags: [] });
  } catch {
    return { doc: null, documents: 0, lc, problems: [{ kind: 'other', detail: 'The YAML parser could not read this document' }] };
  }
  const list = docs as unknown as Document.Parsed[];
  const stream = docs as unknown as { empty?: boolean; errors?: YAMLError[] };
  const raw: YAMLError[] = stream.empty ? (stream.errors ?? []) : list.flatMap((d) => d.errors);
  // A syntax error usually drags others along: only the first one of each line is reported
  const seen = new Set<number>();
  const problems: YamlProblem[] = [];
  for (const e of raw) {
    const pos = e.linePos?.[0] ?? (e.pos ? lc.linePos(e.pos[0]) : undefined);
    if (pos?.line !== undefined) {
      if (seen.has(pos.line)) continue;
      seen.add(pos.line);
    }
    problems.push({ ...classify(e.code, e.message), line: pos?.line, col: pos?.col });
  }
  const nonEmpty = stream.empty ? [] : list.filter((d) => !(isScalar(d.contents) && (d.contents.value === null || d.contents.value === '')) && d.contents !== null);
  const stack: Array<{ node: unknown; depth: number }> = nonEmpty.map((doc) => ({ node: doc.contents, depth: 0 }));
  while (stack.length) {
    const next = stack.pop();
    if (!next) break;
    const { node, depth } = next;
    if (depth > MAX_DOCUMENT_DEPTH) {
      const range = rangeOf(node);
      const pos = range ? lc.linePos(range.start) : undefined;
      problems.push({ kind: 'other', detail: `YAML nesting exceeds ${MAX_DOCUMENT_DEPTH} levels`, line: pos?.line, col: pos?.col });
      break;
    }
    if (isMap(node) || isSeq(node)) {
      for (const item of node.items) stack.push({ node: item, depth: depth + 1 });
    } else if (isPair(node)) {
      stack.push({ node: node.key, depth }, { node: node.value, depth });
    }
  }
  return { doc: nonEmpty[0] ?? (stream.empty ? null : (list[0] ?? null)), documents: nonEmpty.length, lc, problems };
}

export interface TextRange {
  start: number;
  end: number;
  /** Plain or quoted scalar (offsets inside an expression can be added) */
  inline: boolean;
  quote: number;
}

function rangeOf(n: unknown): TextRange | null {
  if (isScalar(n) && n.range) {
    const t = n.type;
    const inline = t === Scalar.PLAIN || t === Scalar.QUOTE_DOUBLE || t === Scalar.QUOTE_SINGLE;
    return { start: n.range[0], end: n.range[1], inline, quote: t === Scalar.QUOTE_DOUBLE || t === Scalar.QUOTE_SINGLE ? 1 : 0 };
  }
  if ((isMap(n) || isSeq(n) || isAlias(n)) && n.range) return { start: n.range[0], end: n.range[1], inline: false, quote: 0 };
  return null;
}

/**
 * Path in the normalized document → path in the original text (keys were renamed and invalid items
 * dropped), using the trace kept by the normalizer.
 */
export function originalPath(normalized: unknown, origin: Origin, path: SourcePath): SourcePath {
  const out: SourcePath = [];
  let node: unknown = normalized;
  for (const seg of path) {
    if (Array.isArray(node) && typeof seg === 'number') {
      out.push(origin.index.get(node)?.[seg] ?? seg);
      node = node[seg];
    } else if (node && typeof node === 'object') {
      const key = String(seg);
      const map = origin.keys.get(node as object);
      const orig = map?.get(key);
      if (orig === undefined && map) {
        // The key was moved or does not exist in the text: stop at the parent
        break;
      }
      out.push(orig ?? key);
      node = (node as Record<string, unknown>)[key];
    } else break;
  }
  return out;
}

/** Path (keys/indices of the original text) → range in the text */
export function locate(doc: Document, path: SourcePath, wantKey: boolean): TextRange | null {
  let node: unknown = doc.contents;
  let found = rangeOf(node);
  for (let i = 0; i < path.length; i++) {
    const seg = path[i];
    const last = i === path.length - 1;
    if (isAlias(node)) node = node.resolve(doc);
    if (isMap(node)) {
      const pair = node.items.find((p) => isPair(p) && isScalar(p.key) && String(p.key.value) === String(seg));
      if (!pair) break;
      if (last && wantKey) return rangeOf(pair.key) ?? found;
      const r = rangeOf(pair.value) ?? rangeOf(pair.key);
      if (r) found = r;
      node = pair.value;
    } else if (isSeq(node) && typeof seg === 'number') {
      const item = node.items[seg];
      if (!item) break;
      const r = rangeOf(item);
      if (r) found = r;
      node = item;
    } else break;
  }
  return found;
}
