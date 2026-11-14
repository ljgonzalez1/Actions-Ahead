import { DocxStream, linkParagraph, paragraph, type DocxMeta, type DocxOutput, type DocxStreamOptions, type ParagraphStyle } from './ooxml.ts';

/**
 * Typed blocks of the document for an assistant (AP2_DOCX_SEPARAR). The generator never mixes the
 * three kinds of content:
 *
 *   rule     fixed rules written by the app (English, Parts A, B, E, F)
 *   request  the literal request of the person (Part C): one paragraph per line, as typed
 *   data     the plan and anything read from it (Part D): a monospaced block between two markers
 *            that carry the code of this document, streamed line by line from its source
 *
 * plus the parts for the person (Part 0, in their language), headings, markers and fixed examples.
 * Every text is escaped by the writer; a block cannot produce markup.
 */

export type Block =
  | { type: 'title'; text: string }
  | { type: 'heading'; level: 1 | 2; text: string }
  /** The table of contents: every heading of levels 1 and 2, linked to it */
  | { type: 'toc'; heading: string }
  /** A fixed rule; a function is read only when it is written (a value known after the data before it, like its digest) */
  | { type: 'rule'; text: string | (() => string) }
  | { type: 'note'; text: string }
  | { type: 'warn'; text: string }
  /** For the person, in their language: Part 0 and the notes of Part C */
  | { type: 'person'; text: string; tone?: 'plain' | 'step' | 'note' | 'warn' }
  | { type: 'marker'; text: string }
  | { type: 'request'; text: string }
  /** A fixed block of the document (examples, the uid generator): code between two marker lines */
  | { type: 'code'; begin: string; end: string; text: string }
  /** Plan data: the source is read only while it is written (a huge YAML is never copied) */
  | { type: 'data'; begin: string; end: string; source: () => Iterable<string>; onLine?: (line: string) => void };

export const title = (text: string): Block => ({ type: 'title', text });
export const h1 = (text: string): Block => ({ type: 'heading', level: 1, text });
export const h2 = (text: string): Block => ({ type: 'heading', level: 2, text });
export const rule = (text: string | (() => string)): Block => ({ type: 'rule', text });
export const rules = (...texts: string[]): Block[] => texts.map(rule);
export const note = (text: string): Block => ({ type: 'note', text });
export const warn = (text: string): Block => ({ type: 'warn', text });
export const person = (text: string, tone: 'plain' | 'step' | 'note' | 'warn' = 'plain'): Block => ({ type: 'person', text, tone });
export const marker = (text: string): Block => ({ type: 'marker', text });

/** A paragraph that starts with a rule code («B.3.1», «E2.», «1)», «- ») is indented as a list */
const LISTY = /^(- |\d+\) |\d+\. |[A-Z]{1,2}\d+\. |[A-Z]\.\d+(\.\d+)* )/;

/** Lines of a text (any line break), without the line breaks */
export function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

/**
 * The lines of a sequence of text chunks (a chunk may end in the middle of a line): never builds the
 * whole text. A final line break does not add an empty line.
 */
export function* linesOf(chunks: Iterable<string>): Generator<string> {
  let carry = '';
  for (const chunk of chunks) {
    let text = carry + chunk;
    // A «\r» at the end may be the first half of a «\r\n» split between two chunks: decide with the next one
    const held = text.endsWith('\r');
    if (held) text = text.slice(0, -1);
    text = text.replace(/\r\n?/g, '\n');
    let from = 0;
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', from)) {
      yield text.slice(from, at);
      from = at + 1;
    }
    carry = text.slice(from) + (held ? '\r' : '');
  }
  if (carry.endsWith('\r')) {
    yield carry.slice(0, -1);
    return;
  }
  if (carry) yield carry;
}

const STYLE_OF_TONE: Readonly<Record<'plain' | 'step' | 'note' | 'warn', ParagraphStyle>> = { plain: 'Person', step: 'PersonStep', note: 'PersonNote', warn: 'PersonWarning' };

/** Writes the blocks into a streamed .docx: only the paragraph being written is ever in memory as XML */
export async function writeBlocks(meta: DocxMeta, blocks: readonly Block[], opts: DocxStreamOptions = {}): Promise<DocxOutput> {
  const out = new DocxStream(meta, opts);
  const anchors = new Map<Block, string>();
  let n = 0;
  for (const b of blocks) if (b.type === 'heading') anchors.set(b, `part_${++n}`);
  let bookmark = 0;
  for (const b of blocks) {
    switch (b.type) {
      case 'title':
        await out.write(paragraph('Title', b.text));
        break;
      case 'heading': {
        const name = anchors.get(b) ?? `part_${bookmark}`;
        await out.write(paragraph(b.level === 1 ? 'Heading1' : 'Heading2', b.text, { id: ++bookmark, name }));
        break;
      }
      case 'toc':
        await out.write(paragraph('Heading1', b.heading));
        for (const h of blocks) if (h.type === 'heading') await out.write(linkParagraph(h.level === 1 ? 'Toc1' : 'Toc2', h.text, anchors.get(h) ?? ''));
        break;
      case 'rule': {
        const text = typeof b.text === 'function' ? b.text() : b.text;
        await out.write(paragraph(LISTY.test(text) ? 'Rule' : 'Normal', text));
        break;
      }
      case 'note':
        await out.write(paragraph('Note', b.text));
        break;
      case 'warn':
        await out.write(paragraph('Warning', b.text));
        break;
      case 'person':
        await out.write(paragraph(STYLE_OF_TONE[b.tone ?? 'plain'], b.text));
        break;
      case 'marker':
        await out.write(paragraph('Marker', b.text));
        break;
      case 'request':
        // One paragraph per line, as typed (blank lines kept: the request is literal)
        for (const line of splitLines(b.text)) await out.write(paragraph('Request', line));
        break;
      case 'code':
        await out.write(paragraph('Code', b.begin));
        for (const line of splitLines(b.text)) await out.write(paragraph('Code', line));
        await out.write(paragraph('Code', b.end));
        break;
      case 'data':
        await out.write(paragraph('Marker', b.begin));
        for (const line of linesOf(b.source())) {
          b.onLine?.(line);
          await out.write(paragraph('Data', line));
        }
        await out.write(paragraph('Marker', b.end));
        break;
    }
  }
  return out.finish();
}
