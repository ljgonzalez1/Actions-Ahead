import { strFromU8, unzipSync, Zip, ZipDeflate } from 'fflate';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';

const encoder = new TextEncoder();
const CHUNK = 32 * 1024;
const DOCUMENT = 'word/document.xml';

function escapeXml(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function* yamlParagraphs(yaml: string): Generator<string> {
  const paragraph = '<w:p><w:pPr><w:pStyle w:val="SourceCode"/></w:pPr>';
  let start = 0;
  while (start < yaml.length) {
    const end = yaml.indexOf('\n', start);
    const line = yaml.slice(start, end < 0 ? undefined : end);
    yield `${paragraph}<w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
    if (end < 0) break;
    start = end + 1;
  }
}

function* documentChunks(xml: string, marker: string, yaml: string): Generator<string> {
  const markerAt = xml.indexOf(marker);
  const first = xml.lastIndexOf('<w:p>', markerAt);
  const last = xml.indexOf('</w:p>', markerAt);
  if (markerAt < 0 || first < 0 || last < 0) throw new Error('The DOCX data paragraph is missing');
  yield xml.slice(0, first);
  let batch = '';
  for (const paragraph of yamlParagraphs(yaml)) {
    batch += paragraph;
    if (batch.length < CHUNK) continue;
    yield batch;
    batch = '';
  }
  if (batch) yield batch;
  yield xml.slice(last + '</w:p>'.length);
}

/** Stream ZIP members and Word paragraphs with backpressure. Only the small formatted template is unzipped. */
export function streamDocx(template: Buffer, marker: string, yaml: string, signal?: AbortSignal): Readable {
  async function* archive(): AsyncGenerator<Uint8Array> {
    const ready: Uint8Array[] = [];
    let error: Error | null = null;
    const zip = new Zip((err, bytes) => {
      if (err) error = err;
      else if (bytes.length) ready.push(bytes);
    });
    function* drain(): Generator<Uint8Array> {
      if (error) throw error;
      for (const bytes of ready) yield bytes;
      ready.length = 0;
    }
    try {
      for (const [name, bytes] of Object.entries(unzipSync(template))) {
        signal?.throwIfAborted();
        const member = new ZipDeflate(name, { level: 3 });
        zip.add(member);
        if (name === DOCUMENT) {
          for (const chunk of documentChunks(strFromU8(bytes), marker, yaml)) {
            signal?.throwIfAborted();
            member.push(encoder.encode(chunk));
            yield* drain();
            await setImmediate();
          }
          member.push(new Uint8Array(), true);
        } else member.push(bytes, true);
        yield* drain();
      }
      zip.end();
      yield* drain();
    } finally {
      zip.terminate();
    }
  }
  return Readable.from(archive(), { objectMode: false, signal });
}
