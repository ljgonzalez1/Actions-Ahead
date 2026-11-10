import { RATE_LIMITS, YAML_PARTS } from '@plan/config';
import { normalizeYamlName, orderParts, type PartFile } from '@plan/core/file';
import { AppError, badRequest, invalidBody, tooLarge, tooMany } from '../services/errors.ts';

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
    if (s.length > Math.ceil(maxBytes * BASE64_RATIO) + BASE64_SLACK) throw tooLarge('upload-too-large', maxBytes);
    if (!/^[A-Za-z0-9+/=\s]*$/.test(s)) throw invalidBody(`${field}base64`);
    buf = Buffer.from(s, 'base64');
  } else if (typeof b['text'] === 'string') buf = Buffer.from(b['text'], 'utf8');
  else throw invalidBody(`${field}text`);
  if (buf.length > maxBytes) throw tooLarge('upload-too-large', maxBytes);
  if (!buf.length) throw badRequest('upload-empty', 'The file is empty');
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
  const fileName = normalizeYamlName(safeFileName(b['fileName']));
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
  const named = list.map((f, i) => ({ f, i, name: normalizeYamlName(safeFileName(f['name'], list.length === 1 ? 'tasks.yaml' : '')) }));
  for (const n of named) if (!n.name) throw invalidBody(`files[${n.i}].name`);
  const order = orderParts(named);
  if (!order.ok) {
    const p = order.problem;
    throw new AppError(400, p.code, p.code === 'upload-extension' ? 'Only .yaml and .yml files' : 'The names of the parts do not fit together', { params: p.params });
  }
  let bytes = 0;
  const files = order.files.map((n) => {
    const r = readFileText(n.f, maxBytes - bytes, list.length > 1 ? `files[${n.i}].` : '');
    bytes += r.bytes;
    if (bytes > maxBytes) throw tooLarge('upload-too-large', maxBytes);
    return { name: n.name, text: r.text };
  });
  return { files, bytes };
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
