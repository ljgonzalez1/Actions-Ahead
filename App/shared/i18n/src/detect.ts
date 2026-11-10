import { COUNTRY_LOCALE, FALLBACK_LOCALE, LOCALES, TIMEZONE_LOCALE, TIMEZONE_PREFIX_LOCALE, type LocaleCode } from '@plan/config';

/**
 * Which language to show. In order:
 *  1. the choice the user saved (account, or this browser)
 *  2. the device languages, matched to a supported variant
 *  3. the country of the IP address
 *  4. the time zone
 *  5. other hints (the Intl locale of the system, the Accept-Language header)
 *  6. British English
 * The language never appears in the address of the page.
 */

export type LocaleSource = 'saved' | 'device' | 'ip' | 'timezone' | 'other' | 'fallback';

export interface LocaleSignals {
  saved?: string | null;
  languages?: readonly string[];
  country?: string | null;
  timeZone?: string | null;
  extra?: readonly string[];
}

const CODES = new Set<string>(LOCALES.map((l) => l.code));
export function isLocale(v: unknown): v is LocaleCode {
  return typeof v === 'string' && CODES.has(v);
}

function byTimeZone(tz: string | null | undefined): LocaleCode | null {
  if (!tz) return null;
  const exact = TIMEZONE_LOCALE[tz];
  if (isLocale(exact)) return exact;
  return TIMEZONE_PREFIX_LOCALE.find(([prefix]) => tz.startsWith(prefix))?.[1] ?? null;
}

/** An exact locale or the supported variant of the requested language. */
export function localeForTag(tag: string): LocaleCode | undefined {
  const normal = tag.trim().replaceAll('_', '-').toLowerCase();
  const language = normal.split('-', 1)[0];
  return (LOCALES.find((l) => l.bcp47.toLowerCase() === normal) ?? LOCALES.find((l) => l.language === language))?.code;
}

export function detectLocale(s: LocaleSignals): { locale: LocaleCode; source: LocaleSource } {
  if (isLocale(s.saved)) return { locale: s.saved, source: 'saved' };
  if (s.saved) return { locale: FALLBACK_LOCALE, source: 'fallback' };
  for (const tag of s.languages ?? []) {
    const l = localeForTag(tag);
    if (l) return { locale: l, source: 'device' };
  }
  const ip = s.country ? COUNTRY_LOCALE[s.country.toUpperCase()] : undefined;
  if (isLocale(ip)) return { locale: ip, source: 'ip' };
  const tz = byTimeZone(s.timeZone);
  if (tz) return { locale: tz, source: 'timezone' };
  for (const tag of s.extra ?? []) {
    const l = localeForTag(tag);
    if (l) return { locale: l, source: 'other' };
  }
  return { locale: FALLBACK_LOCALE, source: 'fallback' };
}

/** Accept-Language header → tags by preference («es-CL,es;q=0.9,en;q=0.8» → [es-CL, es, en]) */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  const MAX_TAGS = 20;
  return header
    .split(',')
    .slice(0, MAX_TAGS)
    .map((part, i) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find((x) => x !== undefined);
      return { tag: tag.trim(), q: q === undefined ? 1 : Number(q), i };
    })
    .filter((x) => /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(x.tag) && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i)
    .map((x) => x.tag);
}
