import { AlignmentType, BorderStyle, Document, Footer, HeadingLevel, Packer, PageNumber, Paragraph, ShadingType, TextRun } from 'docx';

/**
 * Building blocks of the instruction documents (.docx).
 *
 * They are meant to be read as PLAIN TEXT too (an assistant may only receive the extracted
 * text): no tables, no automatic Word numbering (numbers are written in the text) and nothing
 * that depends on bold or colours to be understood.
 */

export type Block = Paragraph;

const FONT = 'Calibri';
const MONO = 'Consolas';
/** Complex scripts (Devanagari in the Hindi document): Word takes their font from the «cs» slot */
const CS_FONT = 'Nirmala UI';
const BODY_FONT = { ascii: FONT, hAnsi: FONT, eastAsia: FONT, cs: CS_FONT };
const CODE_FONT = { ascii: MONO, hAnsi: MONO, eastAsia: MONO, cs: CS_FONT };
/** Sizes in half points, spacing in twentieths of a point (Word units) */
const SIZE = { body: 22, title: 44, h1: 30, h2: 25, code: 18, footer: 18 } as const;
const INDENT = { list: 360, box: 200 } as const;
const COLOR = { title: '1F3A5F', h2: '2E5C8A', code: 'F3F4F6', note: 'EEF7EE', noteBar: '2E7D32', warn: 'FFF4E5', warnBar: 'E65100', mark: 'E3F2FD', markBar: '1565C0', markText: '0D47A1', muted: '6B7280', footer: '777777' } as const;
/** US Letter in twentieths of a point, with 0.9-inch margins */
const PAGE = { width: 12240, height: 15840, margin: 1300 } as const;

/** Styles of the document; «language» (BCP 47) lets Word check the spelling in the document's language */
const styles = (language: string) => ({
  default: { document: { run: { font: BODY_FONT, size: SIZE.body, language: { value: language, bidirectional: language } }, paragraph: { spacing: { after: 110, line: 276 } } } },
  paragraphStyles: [
    { id: 'Title', name: 'Title', basedOn: 'Normal', run: { font: BODY_FONT, size: SIZE.title, bold: true, color: COLOR.title }, paragraph: { spacing: { after: 160 }, keepNext: true } },
    {
      id: 'Heading1',
      name: 'Heading 1',
      basedOn: 'Normal',
      next: 'Normal',
      quickFormat: true,
      run: { font: BODY_FONT, size: SIZE.h1, bold: true, color: COLOR.title },
      paragraph: { spacing: { before: 360, after: 120 }, keepNext: true, outlineLevel: 0 },
    },
    {
      id: 'Heading2',
      name: 'Heading 2',
      basedOn: 'Normal',
      next: 'Normal',
      quickFormat: true,
      run: { font: BODY_FONT, size: SIZE.h2, bold: true, color: COLOR.h2 },
      paragraph: { spacing: { before: 240, after: 80 }, keepNext: true, outlineLevel: 1 },
    },
    { id: 'SourceCode', name: 'Source Code', basedOn: 'Normal', run: { font: CODE_FONT, size: SIZE.code }, paragraph: { spacing: { after: 0, line: 240 } } },
  ],
});

export const title = (text: string): Block => new Paragraph({ style: 'Title', children: [new TextRun(text)] });
export const h1 = (text: string, pageBreakBefore = false): Block => new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore, children: [new TextRun(text)] });
export const h2 = (text: string): Block => new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(text)] });

/** Paragraph. When it starts with a rule code («B.3.1», «E2.», «1)», «- ») it is indented */
export const p = (text: string): Block => {
  const listy = /^(- |\d+\) |[A-Z]{1,2}\d+\. |[A-Z]\.\d+(\.\d+)* )/.test(text);
  return new Paragraph({ children: [new TextRun(text)], indent: listy ? { left: INDENT.list, hanging: INDENT.list } : undefined, spacing: { after: listy ? 70 : 110 } });
};
export const ps = (...lines: string[]): Block[] => lines.map(p);

/**
 * YAML block: one paragraph per line in a monospaced font with plain spaces, between two marker
 * lines. Indentation survives any text extractor this way.
 */
export const code = (text: string, label = 'EXAMPLE'): Block[] => {
  const lines = [`===== BEGIN ${label} =====`, ...text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').split('\n'), `===== END ${label} =====`];
  return lines.map(
    (l, i) =>
      new Paragraph({
        style: 'SourceCode',
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: COLOR.code },
        indent: { left: INDENT.box, right: INDENT.box },
        spacing: { before: 0, after: i === lines.length - 1 ? 160 : 0, line: 240 },
        children: l.length ? [new TextRun({ text: l, font: CODE_FONT, size: SIZE.code })] : [],
      }),
  );
};

const boxed = (text: string, fill: string, bar: string): Block =>
  new Paragraph({
    shading: { type: ShadingType.CLEAR, color: 'auto', fill },
    border: { left: { style: BorderStyle.SINGLE, size: 18, color: bar, space: 8 } },
    indent: { left: INDENT.box, right: INDENT.box },
    spacing: { before: 80, after: 160 },
    children: [new TextRun(text)],
  });

/** Green box (a note for the person) */
export const note = (text: string): Block => boxed(text, COLOR.note, COLOR.noteBar);
/** Warning box */
export const warn = (text: string): Block => boxed(text, COLOR.warn, COLOR.warnBar);

/** Start or end of the editable zone */
export const marker = (text: string): Block =>
  new Paragraph({
    alignment: AlignmentType.CENTER,
    shading: { type: ShadingType.CLEAR, color: 'auto', fill: COLOR.mark },
    border: { top: { style: BorderStyle.SINGLE, size: 6, color: COLOR.markBar, space: 4 }, bottom: { style: BorderStyle.SINGLE, size: 6, color: COLOR.markBar, space: 4 } },
    spacing: { before: 120, after: 120 },
    children: [new TextRun({ text, bold: true, color: COLOR.markText })],
  });

/** Text the person replaces (grey, italics) */
export const placeholder = (text: string): Block =>
  new Paragraph({ indent: { left: INDENT.box, right: INDENT.box }, spacing: { after: 90 }, children: [new TextRun({ text, italics: true, color: COLOR.muted })] });

/** Text written by the person (or the scenario of an example) */
export const userText = (text: string): Block[] =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => new Paragraph({ indent: { left: INDENT.box, right: INDENT.box }, spacing: { after: 140 }, children: [new TextRun(l)] }));

export async function renderDocx(opts: { title: string; footer: string; language: string; children: Block[] }): Promise<Buffer> {
  const doc = new Document({
    creator: 'Action Plan',
    title: opts.title,
    description: 'Instructions for an AI assistant that writes or changes the tasks.yaml file of the Action Plan app',
    styles: styles(opts.language),
    sections: [
      {
        properties: { page: { size: { width: PAGE.width, height: PAGE.height }, margin: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin } } },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [new TextRun({ text: `${opts.footer} · `, size: SIZE.footer, color: COLOR.footer }), new TextRun({ children: [PageNumber.CURRENT], size: SIZE.footer, color: COLOR.footer })],
              }),
            ],
          }),
        },
        children: opts.children,
      },
    ],
  });
  return Packer.toBuffer(doc);
}
