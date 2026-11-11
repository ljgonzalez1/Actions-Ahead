/**
 * Cleaning of what the user types, before sending it (the server cleans it again): Unicode
 * normalized, no control or invisible characters, trimmed, with a maximum length.
 */

/** Control characters and line separators: spaces in one-line texts */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/** Control characters of texts with line breaks (tabs and line breaks stay) */
const CONTROL_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/** Invisible format characters (zero-width characters, direction marks and overrides, soft hyphens): removed */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** What a password field drops (the same set the sign-in form always used) */
const PASSWORD_DROP = /[\u0000-\u001f\u007f-\u009f\u200b\u2028\u2029\ufeff]/g;
const SAFE_URL = /^(https?:\/\/|mailto:|tel:)/i;

/** One-line text */
export function cleanLine(value: string, max: number): string {
  return value.normalize('NFC').replace(INVISIBLE, '').replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Text with line breaks (descriptions) */
export function cleanText(value: string, max: number): string {
  return value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(CONTROL_TEXT, '')
    .replace(INVISIBLE, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
    .slice(0, max);
}

/** A web address, e-mail or phone link (anything else is refused: empty string) */
export function cleanUrl(value: string, max: number): string {
  let v = cleanLine(value, max);
  if (v && !SAFE_URL.test(v) && /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(v)) v = `https://${v}`;
  return SAFE_URL.test(v) ? v : '';
}

/** A comma-separated list (tags, contacts) */
export function cleanList(value: string, itemMax: number, maxItems: number): string[] {
  return value
    .split(',')
    .map((x) => cleanLine(x, itemMax))
    .filter(Boolean)
    .slice(0, maxItems);
}

/** Password fields: only control characters are refused (spaces and symbols are valid) */
export function cleanPassword(value: string, max: number): string {
  return value.normalize('NFC').replace(PASSWORD_DROP, '').slice(0, max);
}
