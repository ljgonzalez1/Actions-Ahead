import { ATTACHMENT_KINDS, ATTACHMENT_NAMES, type AttachmentKind } from '@plan/config';

/**
 * Text files (.md, .txt) and file names, shared by the browser (before sending), the API (after
 * receiving) and future apps.
 *
 * The content of a document is kept exactly as it was uploaded: it is only checked (valid UTF-8,
 * no binary data). It never runs: it is stored compressed, served with a fixed type and a
 * sandboxing policy, and displayed as text or through a Markdown sanitizer.
 */

/** Bytes → text (invalid UTF-8 is rejected: null) */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** A NUL byte in the first part of a file means it is binary, not text */
export function looksBinary(bytes: Uint8Array): boolean {
  const SNIFF = 8000;
  const end = Math.min(bytes.length, SNIFF);
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return true;
  return false;
}

/** Characters never kept in a displayed name: controls, separators and reserved characters */
const NAME_REMOVE = /[\u0000-\u001f\u007f-\u009f<>:"|?*\\/\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g;

/** Splits «name.ext» (the extension in lowercase, without the dot) */
export function splitName(raw: string): { base: string; ext: string } {
  const name = raw.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, dot), ext: name.slice(dot + 1).toLowerCase() };
}

/**
 * Name shown for a file (as uploaded, cleaned): no folders, controls or reserved characters, and
 * the extension of the stored file.
 */
export function displayName(raw: string, ext: string): string {
  const { base } = splitName(raw.normalize('NFC'));
  let name = base.replace(NAME_REMOVE, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  const suffix = `.${ext}`;
  name = (name || 'file').slice(0, ATTACHMENT_NAMES.displayMax - suffix.length).trim();
  return `${name}${suffix}`;
}

const TRANSLIT: Readonly<Record<string, string>> = {
  ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', þ: 'th', Þ: 'Th', ð: 'd', Ð: 'D', ı: 'i',
};

/**
 * Real (stored) name of a file: only [A-Za-z0-9., _-]. Accents are removed («Señal.pdf» →
 * «Senal.pdf») and other characters become «_». Downloads use this name.
 */
export function storedName(display: string): string {
  const { base, ext } = splitName(display);
  const ascii = [...base.normalize('NFD').replace(/\p{M}/gu, '')].map((ch) => TRANSLIT[ch] ?? ch).join('');
  const r = ATTACHMENT_NAMES.storedReplacement;
  let clean = ascii.replace(/[^A-Za-z0-9., _-]/g, r);
  clean = clean.replace(new RegExp(`${r}{2,}`, 'g'), r).replace(/\s+/g, ' ').replace(/^[ ._-]+|[ ._-]+$/g, '');
  if (!/[A-Za-z0-9]/.test(clean)) clean = 'file';
  const safeExt = ext.replace(/[^a-z0-9]/g, '');
  return safeExt ? `${clean}.${safeExt}` : clean;
}

/** Shortens a name in the middle, keeping its extension: «nombre muy largo.pdf» → «nombre m….pdf» */
export function shortName(name: string, max: number = ATTACHMENT_NAMES.listMax): string {
  const chars = [...name];
  if (chars.length <= max) return name;
  const { ext } = splitName(name);
  const tail = ext ? `.${ext}` : '';
  const keep = Math.max(1, max - [...tail].length - 1);
  return `${chars.slice(0, keep).join('').trimEnd()}…${tail}`;
}

/** Kind of an uploaded file from its name and the type the browser reported */
export function kindOfFile(name: string, mime: string): AttachmentKind | null {
  const { ext } = splitName(name);
  const type = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  for (const spec of Object.values(ATTACHMENT_KINDS)) if (spec.extensions.includes(ext)) return spec.kind;
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf') return 'pdf';
  if (type === 'text/markdown' || type === 'text/x-markdown') return 'markdown';
  if (type === 'text/plain') return 'text';
  return null;
}

/** Whether a browser-reported MIME type fits the kind */
export function mimeFits(kind: AttachmentKind, mime: string): boolean {
  const type = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  return ATTACHMENT_KINDS[kind].mimes.includes(type) || (kind === 'image' && type.startsWith('image/'));
}
