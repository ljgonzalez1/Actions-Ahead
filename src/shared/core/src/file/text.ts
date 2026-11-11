/**
 * Clean-up of the text before reading the YAML (never changes its meaning): invisible characters,
 * odd spaces (NBSP…), Unicode line separators, typographic quotes around a whole value, tabs used
 * as indentation and the Markdown code fences assistants often add (```yaml … ```).
 * Every fix keeps the number of lines, so problems still point at the right line.
 */

export type CleanKind = 'invisible' | 'quotes' | 'fence' | 'tabs';

export interface TextNote {
  kind: CleanKind;
  /** First line where it happened (1-based) */
  line: number;
  count: number;
}

/**
 * Invisible characters: zero-width spaces and joiners, direction marks, embeddings and overrides, word joiners,
 * soft hyphens, and the Unicode «tag» characters U+E0000–U+E007F (invisible, but read by language models: a
 * way to hide an order in a text, AP2_DOCX_INYECCION_QA)
 */
const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD]|\uDB40[\uDC00-\uDC7F]/g;
const ODD_SPACES = /[\u00A0\u2000-\u200A\u202F\u3000]/g;
const LINE_SEPS = /[\u2028\u2029\u0085]/g;
/** Control characters (except tab and line feed): they have no use in a text file */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u0084\u0086-\u009F]/g;
/** A whole value between typographic quotes: `key: “text”` or `- “text”` */
const SMART_DOUBLE = /^(\s*(?:-\s+)*(?:[^\s#"'“”„‘’][^#"“”„]*?:\s+)?)[“”„]([^\n]*)[”“]\s*(#.*)?$/;
const SMART_SINGLE = /^(\s*(?:-\s+)*(?:[^\s#"'“”„‘’][^#'‘’‚]*?:\s+)?)[‘’‚]([^\n]*)[’‘]\s*(#.*)?$/;
const FENCE = /^\s*```[\w-]*\s*$/;
const LEADING_TABS = /^(\t+)/;
/** Spaces that replace each indentation tab */
const TAB_SPACES = '  ';

export function cleanText(input: string): { text: string; notes: TextNote[] } {
  const notes = new Map<CleanKind, TextNote>();
  const note = (kind: CleanKind, line: number) => {
    const n = notes.get(kind);
    if (n) n.count++;
    else notes.set(kind, { kind, line, count: 1 });
  };
  let text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  text = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(LINE_SEPS, '\n');
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i] ?? '';
    const before = l;
    l = l.replace(ZERO_WIDTH, '').replace(CONTROL, '').replace(ODD_SPACES, ' ');
    if (l !== before) note('invisible', i + 1);
    if (FENCE.test(l)) {
      note('fence', i + 1);
      l = '';
    }
    const tabs = LEADING_TABS.exec(l);
    if (tabs?.[1]) {
      l = TAB_SPACES.repeat(tabs[1].length) + l.slice(tabs[1].length);
      note('tabs', i + 1);
    }
    const d = SMART_DOUBLE.exec(l);
    if (d) {
      l = `${d[1] ?? ''}"${(d[2] ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"${d[3] ? ` ${d[3]}` : ''}`;
      note('quotes', i + 1);
    } else {
      const s = SMART_SINGLE.exec(l);
      if (s) {
        l = `${s[1] ?? ''}'${(s[2] ?? '').replace(/'/g, "''")}'${s[3] ? ` ${s[3]}` : ''}`;
        note('quotes', i + 1);
      }
    }
    lines[i] = l;
  }
  return { text: lines.join('\n'), notes: [...notes.values()] };
}

/** Only spaces and comments? */
export function isBlankYaml(text: string): boolean {
  return text.split('\n').every((l) => {
    const t = l.trim();
    return !t || t.startsWith('#') || t === '---' || t === '...';
  });
}
