import { RATE_LIMITS, YAML_PARTS } from '@plan/config';
import { orderParts, type PartFile } from '@plan/core/file';
import { AppError, badRequest, invalidBody, tooMany } from '../services/errors.ts';

/** More YAML than a delivery may have (AP2_LIMITE_YAML): 413, the limit in bytes and the file that went over it */
export const yamlTooLarge = (max: number, file?: string) => new AppError(413, 'upload-too-large', `The YAML is larger than ${max} bytes`, { params: { max, ...(file ? { file } : {}) } });
/** A request body larger than the transport allows (the API's own copy of the gateway's limit, AP2_LIMITE_NGINX) */
export const requestTooLarge = (max: number) => new AppError(413, 'request-too-large', `The request is larger than ${max} bytes`, { params: { max } });

/**
 * Cleaning of everything that comes from outside (request bodies, uploaded files, file names)
 * BEFORE it is interpreted:
 *  · Unicode normalized (NFC) · no control characters (except line breaks where they belong)
 *  · a maximum length for every field · file names without folders and with a known extension
 * Uploaded YAML is parsed by the `yaml` library in safe mode (no custom tags, nothing executed,
 * a limit of aliases) and then checked as a whole plan.
 */

const CONTROL_ALL = /[\u0000-\u001f\u007f-\u009f\u200B\u2028\u2029\uFEFF]/g;
const FILE_NAME_MAX = 120;
const FIELD_MAX = 255;
/** Base64 grows the content by 4/3 */
const BASE64_RATIO = 4 / 3;
const BASE64_SLACK = 8;
const UTF16_LE = [0xff, 0xfe];
const UTF16_BE = [0xfe, 0xff];
const REPLACEMENT = '�';

/** One-line text: no line breaks or control characters, trimmed, with a maximum length */
export function cleanLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC').replace(CONTROL_ALL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Safe file name (only the name, no folders) */
export function safeFileName(value: unknown, fallback = 'tasks.yaml'): string {
  const raw = cleanLine(value, FIELD_MAX);
  const base = raw.split(/[\\/]/).pop() ?? '';
  const clean = base
    .replace(/[<>:"|?*]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, FILE_NAME_MAX);
  return clean || fallback;
}

export const isYamlFileName = (name: string): boolean => /\.ya?ml$/i.test(name);

/** Content-Disposition with a file name in any language (RFC 6266 / 5987) */
export function disposition(kind: 'attachment' | 'inline', fileName: string): string {
  const ascii = fileName
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w.\- ]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

function decodeText(buf: Buffer): string {
  if (buf[0] === UTF16_LE[0] && buf[1] === UTF16_LE[1]) return buf.subarray(2).toString('utf16le');
  if (buf[0] === UTF16_BE[0] && buf[1] === UTF16_BE[1]) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buf.toString('utf8');
}

export interface UploadBody {
  fileName: string;
  text: string;
}

/** One file of an upload: its bytes, read as text (UTF-8 with or without BOM, UTF-16, or Latin-1) */
function readFileText(b: Record<string, unknown>, maxBytes: number, field: string): { text: string; bytes: number } {
  let buf: Buffer;
  if (typeof b['base64'] === 'string') {
    const s = b['base64'];
    if (s.length > Math.ceil(maxBytes * BASE64_RATIO) + BASE64_SLACK || !/^[A-Za-z0-9+/=\s]*$/.test(s)) throw invalidBody(`${field}base64`);
    buf = Buffer.from(s, 'base64');
  } else if (typeof b['text'] === 'string') buf = Buffer.from(b['text'], 'utf8');
  else throw invalidBody(`${field}text`);
  return decodeFileBytes(buf, maxBytes, field, typeof b['name'] === 'string' ? b['name'] : undefined);
}

/** The raw bytes of a YAML file (measured BEFORE they are decoded: AP2_LIMITE_YAML), read as text */
export function decodeFileBytes(buf: Buffer, maxBytes: number, field: string, name?: string): { text: string; bytes: number } {
  if (buf.length > maxBytes) throw yamlTooLarge(maxBytes, name);
  if (!buf.length) throw badRequest('upload-empty', 'The file is empty', name ? { params: { file: name } } : {});
  const utf16 = buf.length >= 2 && ((buf[0] === UTF16_LE[0] && buf[1] === UTF16_LE[1]) || (buf[0] === UTF16_BE[0] && buf[1] === UTF16_BE[1]));
  if (!utf16 && buf.includes(0)) throw invalidBody(`${field}binary`);
  const text = decodeText(buf);
  // Invalid UTF-8 bytes: probably Latin-1 (Windows): read it that way
  if (text.includes(REPLACEMENT) && !utf16) return { text: buf.toString('latin1'), bytes: buf.length };
  return { text, bytes: buf.length };
}

/**
 * An uploaded YAML file: `{ fileName, base64 }` (the exact bytes; UTF-8 with or without BOM, or
 * UTF-16) or `{ fileName, text }`. What does not look like text is rejected.
 */
export function readUpload(body: unknown, maxBytes: number): UploadBody {
  const b = objectBody(body);
  const fileName = safeFileName(b['fileName']);
  if (!isYamlFileName(fileName)) throw invalidBody('fileName');
  return { fileName, text: readFileText(b, maxBytes, '').text };
}

export interface UploadFiles {
  /** In the order of their parts */
  files: PartFile[];
  /** Bytes of all of them (they are one plan: together they count against the largest plan) */
  bytes: number;
}

/**
 * The YAML files of an upload (APP_YAML_MULTIPLES, APP_YAML_EXTENSIONES): `{ files: [{ name, text |
 * base64 }…] }`, or one file as before (`{ fileName, text | base64 }`). Only .yaml and .yml (any
 * case); several files must be the parts of one plan (orderParts: the same rules as the browser).
 */
export function readUploadFiles(body: unknown, maxBytes: number): UploadFiles {
  const b = objectBody(body);
  const list: Array<Record<string, unknown>> = [];
  if (b['files'] !== undefined) {
    if (!Array.isArray(b['files']) || !b['files'].length) throw invalidBody('files');
    if (b['files'].length > YAML_PARTS.max) throw new AppError(400, 'upload-parts', `At most ${YAML_PARTS.max} files`, { params: { max: YAML_PARTS.max } });
    for (const f of b['files']) {
      if (typeof f !== 'object' || f === null || Array.isArray(f)) throw invalidBody('files');
      list.push(f as Record<string, unknown>);
    }
  } else list.push({ ...b, name: b['fileName'] });
  const named = list.map((f, i) => ({ f, i, name: safeFileName(f['name'], list.length === 1 ? 'tasks.yaml' : '') }));
  for (const n of named) if (!n.name) throw invalidBody(`files[${n.i}].name`);
  const order = orderParts(named);
  if (!order.ok) {
    const p = order.problem;
    throw new AppError(400, p.code, p.code === 'upload-extension' ? 'Only .yaml and .yml files' : 'The names of the parts do not fit together', { params: p.params });
  }
  let bytes = 0;
  const files = order.files.map((n) => {
    const r = readFileText(n.f, maxBytes, list.length > 1 ? `files[${n.i}].` : '');
    bytes += r.bytes;
    if (bytes > maxBytes) throw yamlTooLarge(maxBytes, n.name);
    return { name: n.name, text: r.text };
  });
  return { files, bytes };
}

/* ───────────── multipart/form-data (AP2_LIMITE_YAML, AP2_LIMITE_NGINX) ───────────── */

/** One part of a multipart body: a form field or a file */
export interface MultipartPart {
  name: string;
  fileName: string | null;
  contentType: string | null;
  data: Buffer;
}

export interface MultipartLimits {
  /** Largest body (the transport: GATEWAY_BODY_MAX) */
  maxBodyBytes: number;
  /** Largest sum of the file parts (the YAML of a delivery) */
  maxFileBytes: number;
  /** Parts of the body */
  maxParts: number;
}

const PART_HEADERS_MAX = 8 * 1024;
/** Room for the framing of every part (boundaries, headers) and the small fields */
const MULTIPART_SLACK = 2 * 1024 * 1024;
const CRLF = Buffer.from('\r\n');
const HEADER_END = Buffer.from('\r\n\r\n');

/** The boundary of «multipart/form-data; boundary=…» (RFC 7578), or null */
export function multipartBoundary(contentType: string | undefined): string | null {
  if (!contentType || !/^multipart\/form-data\b/i.test(contentType)) return null;
  const m = /;\s*boundary=(?:"([^"]{1,70})"|([^\s;]{1,70}))/i.exec(contentType);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function headerParam(header: string, key: string): string | null {
  const star = new RegExp(`;\\s*${key}\\*=([^;]+)`, 'i').exec(header);
  if (star?.[1]) {
    const v = star[1].trim().replace(/^UTF-8''/i, '');
    try {
      return decodeURIComponent(v);
    } catch {
      return null;
    }
  }
  const quoted = new RegExp(`;\\s*${key}="((?:[^"\\\\]|\\\\.)*)"`, 'i').exec(header);
  if (quoted?.[1] !== undefined) return quoted[1].replace(/\\(.)/g, '$1');
  const bare = new RegExp(`;\\s*${key}=([^;\\s]+)`, 'i').exec(header);
  return bare?.[1] ?? null;
}

/**
 * Reads a multipart body from its stream, counting the bytes as they arrive: past the transport limit
 * (413 request-too-large) or past what the YAML of a delivery could need (413 upload-too-large) the
 * reading stops at once, before anything is decoded or parsed. Then it splits the parts.
 */
export async function readMultipart(stream: AsyncIterable<Buffer | string>, contentType: string | undefined, limits: MultipartLimits): Promise<MultipartPart[]> {
  const boundary = multipartBoundary(contentType);
  if (!boundary) throw invalidBody('content-type');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const raw of stream) {
    const chunk = typeof raw === 'string' ? Buffer.from(raw) : raw;
    total += chunk.length;
    if (total > limits.maxBodyBytes) throw requestTooLarge(limits.maxBodyBytes);
    if (total > limits.maxFileBytes + MULTIPART_SLACK) throw yamlTooLarge(limits.maxFileBytes);
    chunks.push(chunk);
  }
  return splitMultipart(Buffer.concat(chunks, total), boundary, limits);
}

/** The parts of a complete multipart body (malformed framing: 400 invalid-body) */
export function splitMultipart(body: Buffer, boundary: string, limits: Pick<MultipartLimits, 'maxParts' | 'maxFileBytes'>): MultipartPart[] {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts: MultipartPart[] = [];
  let pos = body.indexOf(delimiter);
  if (pos < 0) throw invalidBody('multipart');
  let fileBytes = 0;
  for (;;) {
    pos += delimiter.length;
    // «--» after a delimiter closes the body
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break;
    if (body[pos] !== CRLF[0] || body[pos + 1] !== CRLF[1]) throw invalidBody('multipart');
    pos += 2;
    const headEnd = body.indexOf(HEADER_END, pos);
    if (headEnd < 0 || headEnd - pos > PART_HEADERS_MAX) throw invalidBody('multipart');
    const headers = body.subarray(pos, headEnd).toString('latin1').split('\r\n');
    const start = headEnd + HEADER_END.length;
    const next = body.indexOf(Buffer.concat([CRLF, delimiter]), start);
    if (next < 0) throw invalidBody('multipart');
    const disposition = headers.find((h) => /^content-disposition:/i.test(h)) ?? '';
    const type = headers.find((h) => /^content-type:/i.test(h));
    const name = headerParam(disposition, 'name');
    if (!/form-data/i.test(disposition) || name === null) throw invalidBody('multipart');
    const rawFileName = headerParam(disposition, 'filename');
    // File names arrive as UTF-8 bytes read as latin1 (browsers do not escape them)
    const fileName = rawFileName === null ? null : Buffer.from(rawFileName, 'latin1').toString('utf8');
    const data = body.subarray(start, next);
    if (fileName !== null) {
      fileBytes += data.length;
      if (fileBytes > limits.maxFileBytes) throw yamlTooLarge(limits.maxFileBytes, fileName);
    }
    parts.push({ name, fileName, contentType: type ? type.slice(type.indexOf(':') + 1).trim() : null, data });
    if (parts.length > limits.maxParts) throw new AppError(400, 'upload-parts', `At most ${YAML_PARTS.max} files`, { params: { max: YAML_PARTS.max } });
    pos = next + CRLF.length;
  }
  return parts;
}

/**
 * The YAML files of a multipart upload (AP2_YAML_TXT, AP2_LIMITE_YAML): every `file` part (names
 * normalized and ordered by the same rules as the browser), or the pasted `text` field as one file;
 * the other fields (`route`/`intent`, `source`) come back apart.
 */
export function readMultipartUpload(parts: readonly MultipartPart[], maxBytes: number): { upload: UploadFiles; fields: Record<string, string> } {
  const fields: Record<string, string> = {};
  const files: Array<{ name: string; data: Buffer; i: number }> = [];
  for (const [i, p] of parts.entries()) {
    if (p.fileName !== null && (p.name === 'file' || p.name === 'files' || p.name === 'files[]')) files.push({ name: safeFileName(p.fileName, ''), data: p.data, i });
    else if (p.fileName === null && p.data.length <= FIELD_MAX * 4) fields[p.name] = cleanLine(p.data.toString('utf8'), FIELD_MAX);
    else if (p.fileName === null && p.name === 'text') fields['text'] = '\u0000';
  }
  const textPart = parts.find((p) => p.fileName === null && p.name === 'text');
  const pasted = textPart && textPart.data.toString('utf8').trim() !== '' ? textPart : null;
  if (pasted && files.length) throw invalidBody('text');
  delete fields['text'];
  if (pasted) {
    const r = decodeFileBytes(pasted.data, maxBytes, 'text');
    return { upload: { files: [{ name: 'tasks.yaml', text: r.text }], bytes: r.bytes }, fields };
  }
  if (!files.length) throw invalidBody('file');
  for (const f of files) if (!f.name) throw invalidBody(`files[${f.i}].name`);
  const order = orderParts(files);
  if (!order.ok) {
    const p = order.problem;
    throw new AppError(400, p.code, p.code === 'upload-extension' ? 'Only .yaml and .yml files' : 'The names of the parts do not fit together', { params: p.params });
  }
  let bytes = 0;
  const out = order.files.map((f) => {
    const r = decodeFileBytes(f.data, maxBytes, `files[${f.i}].`, f.name);
    bytes += r.bytes;
    if (bytes > maxBytes) throw yamlTooLarge(maxBytes, f.name);
    return { name: f.name, text: r.text };
  });
  return { upload: { files: out, bytes }, fields };
}

/** A plain JSON object (or a 400 error) */
export function objectBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw invalidBody('body');
  return body as Record<string, unknown>;
}

/** Throttles requests by key (IP or user) within a time window */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly max: number,
  ) {}

  /** true when allowed; false when over the limit */
  hit(key: string, now = Date.now()): boolean {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const ok = list.length < this.max;
    if (ok) list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > RATE_LIMITS.maxKeys) for (const [k, v] of this.hits) if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
    return ok;
  }

  /** Over the limit? (a query that does not count as an attempt) */
  blocked(key: string, now = Date.now()): boolean {
    return (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs).length >= this.max;
  }

  retryAfterS(key: string, now = Date.now()): number {
    const oldest = (this.hits.get(key) ?? []).find((t) => now - t < this.windowMs);
    return oldest !== undefined ? Math.max(1, Math.ceil((this.windowMs - (now - oldest)) / 1000)) : 1;
  }

  /** Throws 429 when over the limit (counting this attempt) */
  take(key: string): void {
    if (!this.hit(key)) throw tooMany(this.retryAfterS(key));
  }
}
