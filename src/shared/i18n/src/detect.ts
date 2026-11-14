import { COUNTRY_LANGUAGE_LOCALE, COUNTRY_LOCALE, FALLBACK_LOCALE, LANGUAGE_DEFAULTS, LOCALES, TIMEZONE_LOCALE, TIMEZONE_PREFIX_LOCALE, type LocaleCode } from '@plan/config';

/**
 * Which language to show. In order:
 *  1. the choice the user saved (account, or this browser)
 *  2. the device languages (the region comes from the tag, or from the IP country / time zone)
 *  3. the country of the IP address
 *  4. the time zone
 *  5. other hints (the Intl locale of the system, the Accept-Language header)
 *  6. English (the fallback, also the «Other languages» choice)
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
const LANGUAGES = new Set<string>(LOCALES.map((l) => l.language));

export function isLocale(v: unknown): v is LocaleCode {
  return typeof v === 'string' && CODES.has(v);
}

const languageOf = (code: LocaleCode): string => LOCALES.find((l) => l.code === code)?.language ?? '';

/** «es-ar», «es_AR», «es-419» → { lang: 'es', region: 'AR' | '419' | null } */
function splitTag(tag: string): { lang: string; region: string | null } {
  const parts = tag.trim().replace(/_/g, '-').split('-');
  const lang = (parts[0] ?? '').toLowerCase();
  const region = parts.slice(1).find((p) => /^([A-Za-z]{2}|\d{3})$/.test(p));
  return { lang, region: region ? region.toUpperCase() : null };
}

function byTimeZone(tz: string | null | undefined): LocaleCode | null {
  if (!tz) return null;
  const exact = TIMEZONE_LOCALE[tz];
  if (isLocale(exact)) return exact;
  return TIMEZONE_PREFIX_LOCALE.find(([prefix]) => tz.startsWith(prefix))?.[1] ?? null;
}

function byCountry(country: string | null | undefined, lang?: string): LocaleCode | null {
  if (!country) return null;
  const c = country.toUpperCase();
  if (lang) {
    const pair = COUNTRY_LANGUAGE_LOCALE[`${c}:${lang}`];
    if (pair) return pair;
    const loc = COUNTRY_LOCALE[c];
    return loc && languageOf(loc) === lang ? loc : null;
  }
  return COUNTRY_LOCALE[c] ?? null;
}

/** A language tag of ours → locale (the region decided by the tag, the country or the time zone) */
function fromTag(tag: string, s: LocaleSignals): LocaleCode | null {
  const { lang, region } = splitTag(tag);
  if (!LANGUAGES.has(lang)) return null;
  if (region) {
    const exact = `${lang}_${region}`;
    if (isLocale(exact)) return exact;
    const r = byCountry(region, lang);
    if (r) return r;
  }
  const ip = byCountry(s.country, lang);
  if (ip) return ip;
  const tz = byTimeZone(s.timeZone);
  if (tz && languageOf(tz) === lang) return tz;
  return LANGUAGE_DEFAULTS[lang] ?? null;
}

export function detectLocale(s: LocaleSignals): { locale: LocaleCode; source: LocaleSource } {
  if (isLocale(s.saved)) return { locale: s.saved, source: 'saved' };
  for (const tag of s.languages ?? []) {
    const l = fromTag(tag, s);
    if (l) return { locale: l, source: 'device' };
  }
  const ip = byCountry(s.country);
  if (ip) return { locale: ip, source: 'ip' };
  const tz = byTimeZone(s.timeZone);
  if (tz) return { locale: tz, source: 'timezone' };
  for (const tag of s.extra ?? []) {
    const l = fromTag(tag, s);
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
