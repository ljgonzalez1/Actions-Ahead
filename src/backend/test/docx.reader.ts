import { strFromU8, unzipSync } from 'fflate';

/**
 * Reads a generated .docx back as a text extractor would: every paragraph of word/document.xml with its
 * style and its plain text. Also a small well-formedness check of the XML (every tag closed in order,
 * only the five predefined entities), so a broken escape fails the tests before Word refuses the file.
 */

export interface Para {
  style: string;
  text: string;
}

export interface DocxRead {
  files: Record<string, Uint8Array>;
  xml: string;
  paras: Para[];
  /** The whole text, one line per paragraph */
  text: string;
}

const unescape = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

export function readDocx(data: Uint8Array | Buffer): DocxRead {
  const files = unzipSync(data instanceof Uint8Array ? data : new Uint8Array(data));
  const xml = strFromU8(files['word/document.xml'] ?? new Uint8Array());
  const paras: Para[] = [];
  for (const m of xml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)) {
    const body = m[1] ?? '';
    const style = /<w:pStyle w:val="([^"]+)"\/>/.exec(body)?.[1] ?? 'Normal';
    const text = [...body.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => unescape(t[1] ?? '')).join('');
    paras.push({ style, text });
  }
  return { files, xml, paras, text: paras.map((p) => p.text).join('\n') };
}

/** Problems of well-formedness of an XML document (empty: well formed) */
export function xmlProblems(xml: string): string[] {
  const problems: string[] = [];
  const stack: string[] = [];
  const body = xml.replace(/^<\?xml[^>]*\?>/, '');
  for (const m of body.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|&(?!(?:amp|lt|gt|quot|apos);)|</g)) {
    if (m[0] === '<') {
      problems.push(`a bare «<» at ${m.index}`);
      continue;
    }
    if (m[0].startsWith('&')) {
      problems.push(`a bare «&» at ${m.index}`);
      continue;
    }
    const [, close, name = '', , self] = m;
    if (self) continue;
    if (close) {
      const open = stack.pop();
      if (open !== name) problems.push(`</${name}> closes <${open ?? '?'}> at ${m.index}`);
    } else stack.push(name);
  }
  if (stack.length) problems.push(`not closed: ${stack.slice(-3).join(', ')}`);
  // Characters XML 1.0 forbids
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/.test(xml)) problems.push('a character XML 1.0 forbids');
  return problems;
}

export interface CodeBlock {
  begin: string;
  end: string;
  text: string;
}

/** Every block between «===== BEGIN … =====» and «===== END … =====» of the given styles */
export function codeBlocks(paras: readonly Para[], styles: readonly string[] = ['Code']): CodeBlock[] {
  const out: CodeBlock[] = [];
  let open: { begin: string; lines: string[] } | null = null;
  for (const p of paras) {
    if (!styles.includes(p.style) && !(p.style === 'Marker' && styles.includes('Data'))) continue;
    if (/^===== BEGIN .* =====$/.test(p.text)) open = { begin: p.text, lines: [] };
    else if (open && /^===== END .* =====$/.test(p.text)) {
      out.push({ begin: open.begin, end: p.text, text: open.lines.join('\n') });
      open = null;
    } else if (open) open.lines.push(p.text);
  }
  return out;
}
