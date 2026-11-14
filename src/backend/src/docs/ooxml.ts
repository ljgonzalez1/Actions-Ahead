import { Zip, ZipDeflate } from 'fflate';

/**
 * A minimal WordprocessingML (.docx) writer that STREAMS the body of the document: the XML of
 * `word/document.xml` is produced in small pieces, deflated as it arrives and kept only as
 * compressed bytes. A huge plan (the complete base YAML of an edit) never exists as one XML string
 * in memory, only as its compressed output (the owner's item «Generar un solo DOCX por operación,
 * escribiendo sus secciones por flujo para reducir el pico de memoria»).
 *
 * Every text goes through `escapeText` (XML escaping + removal of what XML 1.0 forbids and of the
 * invisible characters that could hide an order from a reader: AP2_DOCX_SEPARAR). The writer never
 * emits hidden text (`w:vanish`), fields that run code, macros or external relationships.
 */

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** Characters XML 1.0 does not allow (Word refuses a file that has them) and lone surrogates */
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/**
 * Invisible characters that could carry a hidden order (zero-width and bidirectional controls, the
 * soft hyphen, the BOM and the Unicode «tag» characters U+E0000–U+E007F used to smuggle text to a
 * model): the same set the sanitizers of the app remove, plus the tags.
 */
export const HIDDEN_CHARACTERS = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]|\uDB40[\uDC00-\uDC7F]/g;

/** Text → XML character data: escaped, without forbidden or invisible characters, tabs as two spaces */
export function escapeText(text: string): string {
  return text.replace(INVALID_XML, '').replace(HIDDEN_CHARACTERS, '').replace(/\t/g, '  ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Text → XML attribute value */
export function escapeAttr(text: string): string {
  return escapeText(text).replace(/"/g, '&quot;');
}

export type PageSize = 'letter' | 'a4';

export interface DocxMeta {
  title: string;
  /** BCP 47 tag of the instructions (the default language of the document) */
  language: string;
  /** BCP 47 tag of the person (Part 0, notes for the person and the literal request) */
  personLanguage: string;
  /** Text of the footer, before the page number */
  footer: string;
  /** Creation instant (also the date of every file of the package: stable output for a given input) */
  createdAt: Date;
  page: PageSize;
}

/** Twentieths of a point; Letter for the United States, A4 elsewhere; margins of 0.9 in */
const PAGES: Readonly<Record<PageSize, { w: number; h: number }>> = { letter: { w: 12240, h: 15840 }, a4: { w: 11906, h: 16838 } };
const MARGIN = 1300;

const FONT = 'Calibri';
const MONO = 'Consolas';
const COLOR = {
  title: '1F3A5F',
  h2: '2E5C8A',
  code: 'F3F4F6',
  data: 'ECEFF4',
  dataBar: '64748B',
  note: 'EEF7EE',
  noteBar: '2E7D32',
  warn: 'FFF4E5',
  warnBar: 'E65100',
  mark: 'E3F2FD',
  markBar: '1565C0',
  markText: '0D47A1',
  request: 'F5F9FF',
  requestBar: '1565C0',
  footer: '777777',
  link: '1F4E9A',
} as const;

/** ZIP dates go from 1980 to 2099 */
/**
 * The modification time of the entries. ZIP stores a DOS date and time without a zone, and fflate
 * writes it with the local getters of the Date: the instant is re-expressed so its LOCAL fields are its
 * UTC fields, and the same document gives the same bytes on every server, whatever its TZ (the
 * committed prompt.docx of the examples are compared entry by entry: test/docs-prompts.test.ts).
 */
const zipDate = (d: Date): Date => {
  const t = new Date(Math.min(Math.max(d.getTime(), Date.UTC(1980, 0, 1, 12)), Date.UTC(2099, 11, 31)));
  return new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds());
};

const fonts = (f: string) => `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f}"/>`;
const box = (fill: string, bar: string, extra = '') => `<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="${bar}"/>${extra}</w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/><w:ind w:left="200" w:right="200"/>`;

/**
 * Paragraph styles. Each typed block of the document has its own (the YAML base is «Data», the
 * literal request «Request», the fixed examples «Code»), so the kind of a paragraph is visible and
 * a text extractor still gets plain lines.
 */
function stylesXml(meta: DocxMeta): string {
  const lang = (l: string) => `<w:lang w:val="${escapeAttr(l)}" w:eastAsia="${escapeAttr(l)}" w:bidi="${escapeAttr(l)}"/>`;
  const para = (id: string, name: string, pPr: string, rPr = '', extra = '') =>
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${extra}<w:pPr>${pPr}</w:pPr>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}</w:style>`;
  const code = (fill: string, bar?: string) => `${bar ? box(fill, bar) : `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/><w:ind w:left="200" w:right="200"/>`}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>`;
  return [
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W_NS}>`,
    `<w:docDefaults><w:rPrDefault><w:rPr>${fonts(FONT)}<w:sz w:val="22"/><w:szCs w:val="22"/>${lang(meta.language)}</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="110" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`,
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>`,
    `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:after="160"/></w:pPr><w:rPr><w:b/><w:color w:val="${COLOR.title}"/><w:sz w:val="44"/><w:szCs w:val="44"/>${lang(meta.personLanguage)}</w:rPr></w:style>`,
    `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="${COLOR.title}"/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>`,
    `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="${COLOR.h2}"/><w:sz w:val="25"/><w:szCs w:val="25"/></w:rPr></w:style>`,
    para('Rule', 'Rule', '<w:ind w:left="360" w:hanging="360"/><w:spacing w:after="70"/>'),
    para('Person', 'Person', '<w:spacing w:after="110"/>', lang(meta.personLanguage)),
    para('PersonStep', 'Person step', '<w:ind w:left="360" w:hanging="360"/><w:spacing w:after="70"/>', lang(meta.personLanguage)),
    para('Note', 'Note', `${box(COLOR.note, COLOR.noteBar)}<w:spacing w:before="80" w:after="160"/>`),
    para('PersonNote', 'Person note', `${box(COLOR.note, COLOR.noteBar)}<w:spacing w:before="80" w:after="160"/>`, lang(meta.personLanguage)),
    para('Warning', 'Warning', `${box(COLOR.warn, COLOR.warnBar)}<w:spacing w:before="80" w:after="160"/>`),
    para('PersonWarning', 'Person warning', `${box(COLOR.warn, COLOR.warnBar)}<w:spacing w:before="80" w:after="160"/>`, lang(meta.personLanguage)),
    para(
      'Marker',
      'Marker',
      `<w:keepNext/><w:pBdr><w:top w:val="single" w:sz="6" w:space="4" w:color="${COLOR.markBar}"/><w:bottom w:val="single" w:sz="6" w:space="4" w:color="${COLOR.markBar}"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${COLOR.mark}"/><w:spacing w:before="120" w:after="120"/><w:jc w:val="center"/>`,
      `<w:b/><w:color w:val="${COLOR.markText}"/>`,
    ),
    para('Request', 'Request', `${box(COLOR.request, COLOR.requestBar)}<w:spacing w:after="0"/>`, lang(meta.personLanguage)),
    para('Code', 'Code', code(COLOR.code), `${fonts(MONO)}<w:sz w:val="18"/><w:szCs w:val="18"/>`),
    para('Data', 'Data', code(COLOR.data, COLOR.dataBar), `${fonts(MONO)}<w:sz w:val="18"/><w:szCs w:val="18"/>`),
    para('Toc1', 'toc 1', '<w:spacing w:after="40"/>', '<w:b/>'),
    para('Toc2', 'toc 2', '<w:ind w:left="360"/><w:spacing w:after="20"/>'),
    para('Footer', 'footer', '<w:jc w:val="center"/>', `<w:color w:val="${COLOR.footer}"/><w:sz w:val="18"/><w:szCs w:val="18"/>${lang(meta.personLanguage)}`),
    `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${COLOR.link}"/><w:u w:val="single"/></w:rPr></w:style>`,
    '</w:styles>',
  ].join('');
}

function staticParts(meta: DocxMeta): Array<[string, string]> {
  const created = meta.createdAt.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return [
    [
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>',
    ],
    [
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>',
    ],
    [
      'docProps/core.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeText(meta.title)}</dc:title><dc:creator>Action Plan</dc:creator><dc:description>Instructions for an AI assistant that writes or changes the tasks.yaml file of the Action Plan app</dc:description><dc:language>${escapeText(meta.language)}</dc:language><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified></cp:coreProperties>`,
    ],
    ['docProps/app.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Action Plan</Application></Properties>'],
    [
      'word/_rels/document.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/><Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>',
    ],
    ['word/styles.xml', stylesXml(meta)],
    [
      'word/settings.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W_NS}><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
    ],
    [
      'word/footer1.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W_NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr><w:r><w:t xml:space="preserve">${escapeText(meta.footer)} · </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`,
    ],
  ];
}

/** Thrown when the generation is aborted (time limit or the client went away) */
export class DocxAborted extends Error {
  override name = 'DocxAborted';
}

export interface DocxStreamOptions {
  /** Aborts the generation between two pieces of XML */
  signal?: AbortSignal;
  /** Characters of XML gathered before they are encoded and deflated (default 64 Ki) */
  flushChars?: number;
  /** Yield to the event loop after this many flushes (the server keeps answering; default 4) */
  yieldEvery?: number;
  /** Deflate level (0–9, default 6) */
  level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}

export interface DocxOutput {
  /** The .docx file in compressed chunks (send them as they are, or concatenate them) */
  chunks: Uint8Array[];
  sizeBytes: number;
  /** Characters of XML written to word/document.xml */
  bodyChars: number;
}

/**
 * The package with every fixed part, and `word/document.xml` written through `write()`: open the
 * body, write paragraphs, then `finish()` closes the section (page size, margins, footer).
 */
export class DocxStream {
  private readonly zip: Zip;
  private readonly body: ZipDeflate;
  private readonly chunks: Uint8Array[] = [];
  private readonly encoder = new TextEncoder();
  private pending: string[] = [];
  private pendingChars = 0;
  private flushes = 0;
  private bodyChars = 0;
  private sizeBytes = 0;
  private failure: Error | null = null;
  private done = false;
  private readonly flushChars: number;
  private readonly yieldEvery: number;

  constructor(
    private readonly meta: DocxMeta,
    private readonly opts: DocxStreamOptions = {},
  ) {
    this.flushChars = opts.flushChars ?? 65_536;
    this.yieldEvery = opts.yieldEvery ?? 4;
    this.zip = new Zip((err, data, final) => {
      if (err) this.failure = err;
      else {
        this.chunks.push(data);
        this.sizeBytes += data.length;
        if (final) this.done = true;
      }
    });
    const level = opts.level ?? 6;
    for (const [name, xml] of staticParts(meta)) {
      const f = new ZipDeflate(name, { level });
      f.mtime = zipDate(meta.createdAt);
      this.zip.add(f);
      f.push(this.encoder.encode(xml), true);
    }
    this.body = new ZipDeflate('word/document.xml', { level });
    this.body.mtime = zipDate(meta.createdAt);
    this.zip.add(this.body);
    this.pending.push(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W_NS}><w:body>`);
  }

  private check(): void {
    if (this.failure) throw this.failure;
    if (this.opts.signal?.aborted) throw new DocxAborted('The generation of the document was aborted');
  }

  private flush(final: boolean): void {
    const xml = this.pending.join('');
    this.pending = [];
    this.pendingChars = 0;
    this.bodyChars += xml.length;
    this.body.push(this.encoder.encode(xml), final);
    this.flushes++;
  }

  /** Appends XML of the body (already escaped: build it with the paragraph helpers) */
  async write(xml: string): Promise<void> {
    this.pending.push(xml);
    this.pendingChars += xml.length;
    if (this.pendingChars < this.flushChars) return;
    this.check();
    this.flush(false);
    if (this.flushes % this.yieldEvery === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      this.check();
    }
  }

  async finish(): Promise<DocxOutput> {
    this.check();
    const page = PAGES[this.meta.page];
    this.pending.push(
      `<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="${page.w}" w:h="${page.h}"/><w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    );
    this.flush(true);
    this.zip.end();
    if (this.failure) throw this.failure;
    if (!this.done) throw new Error('The .docx package was not completed');
    return { chunks: this.chunks, sizeBytes: this.sizeBytes, bodyChars: this.bodyChars };
  }
}

/* ───────────── Paragraphs (already escaped XML) ───────────── */

export type ParagraphStyle = 'Title' | 'Heading1' | 'Heading2' | 'Normal' | 'Rule' | 'Person' | 'PersonStep' | 'Note' | 'PersonNote' | 'Warning' | 'PersonWarning' | 'Marker' | 'Request' | 'Code' | 'Data' | 'Toc1' | 'Toc2';

/** One paragraph with one run of text (no text: an empty line of the style) */
export function paragraph(style: ParagraphStyle, text: string, bookmark?: { id: number; name: string }): string {
  const pPr = style === 'Normal' ? '' : `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`;
  const mark = bookmark ? [`<w:bookmarkStart w:id="${bookmark.id}" w:name="${escapeAttr(bookmark.name)}"/>`, `<w:bookmarkEnd w:id="${bookmark.id}"/>`] : ['', ''];
  const run = text ? `<w:r><w:t xml:space="preserve">${escapeText(text)}</w:t></w:r>` : '';
  return `<w:p>${pPr}${mark[0]}${run}${mark[1]}</w:p>`;
}

/** A paragraph that links to a bookmark of the same document (the table of contents) */
export function linkParagraph(style: ParagraphStyle, text: string, anchor: string): string {
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:hyperlink w:anchor="${escapeAttr(anchor)}" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t xml:space="preserve">${escapeText(text)}</w:t></w:r></w:hyperlink></w:p>`;
}

/** The output as one buffer (tests and the command line) */
export function concatChunks(out: DocxOutput): Buffer {
  return Buffer.concat(out.chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
}
