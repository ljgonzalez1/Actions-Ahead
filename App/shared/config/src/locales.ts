import { YEAR_S } from './units.ts';

/**
 * Publicly supported locales in v8. Adding a language requires its messages, formatting
 * metadata and detection rules; unsupported regions of a supported language resolve to
 * its supported variant rather than downloading unshipped resources.
 */
export const LOCALES = [
  { code: 'es_CL', bcp47: 'es-CL', language: 'es', country: 'CL', name: 'Español', weekStart: 1 },
  { code: 'en_GB', bcp47: 'en-GB', language: 'en', country: 'GB', name: 'English', weekStart: 1 },
  { code: 'pt_BR', bcp47: 'pt-BR', language: 'pt', country: 'BR', name: 'Português', weekStart: 0 },
] as const;

export type LocaleCode = (typeof LOCALES)[number]['code'];
export type LocaleInfo = (typeof LOCALES)[number];

/** English is the fallback for unsupported languages and missing locale preferences. */
export const FALLBACK_LOCALE: LocaleCode = 'en_GB';

/** Names do not expose the internal regional variant. */
export const LANGUAGE_CHOICES = [
  { code: 'es_CL', name: 'Español', flag: 'ES' },
  { code: 'en_GB', name: 'English', flag: 'GB-ENG' },
  { code: 'pt_BR', name: 'Português', flag: 'BR' },
] as const satisfies ReadonlyArray<{ code: LocaleCode; name: string; flag: string }>;

export function localeLabel(code: LocaleCode): { name: string; flag: string } {
  const chosen = LANGUAGE_CHOICES.find((choice) => choice.code === code);
  return chosen ? { name: chosen.name, flag: chosen.flag } : { name: 'English', flag: 'GB-ENG' };
}

export const LANGUAGE_DEFAULTS: Readonly<Record<string, LocaleCode>> = { es: 'es_CL', en: 'en_GB', pt: 'pt_BR' };

/** Region and time-zone signals are used only to select one of the supported languages. */
export const COUNTRY_LOCALE: Readonly<Record<string, LocaleCode>> = {
  ES: 'es_CL', MX: 'es_CL', AR: 'es_CL', CL: 'es_CL', UY: 'es_CL', PY: 'es_CL',
  GT: 'es_CL', HN: 'es_CL', SV: 'es_CL', NI: 'es_CL', CR: 'es_CL', PA: 'es_CL',
  CO: 'es_CL', VE: 'es_CL', EC: 'es_CL', PE: 'es_CL', BO: 'es_CL', CU: 'es_CL', DO: 'es_CL', PR: 'es_CL',
  BR: 'pt_BR', PT: 'pt_BR', AO: 'pt_BR', MZ: 'pt_BR',
  US: 'en_GB', CA: 'en_GB', GB: 'en_GB', IE: 'en_GB', AU: 'en_GB', NZ: 'en_GB', IN: 'en_GB', ZA: 'en_GB',
};

export const COUNTRY_LANGUAGE_LOCALE: Readonly<Record<string, LocaleCode>> = {
  'US:es': 'es_CL', 'CA:en': 'en_GB', 'CA:fr': 'en_GB',
  'GB:en': 'en_GB', 'IN:en': 'en_GB',
  'BR:pt': 'pt_BR', 'PT:pt': 'pt_BR',
};

export const TIMEZONE_LOCALE: Readonly<Record<string, LocaleCode>> = {
  'America/Santiago': 'es_CL', 'America/Punta_Arenas': 'es_CL', 'Pacific/Easter': 'es_CL',
  'America/Buenos_Aires': 'es_CL', 'America/Montevideo': 'es_CL', 'America/Mexico_City': 'es_CL',
  'America/Bogota': 'es_CL', 'America/Lima': 'es_CL', 'Europe/Madrid': 'es_CL',
  'America/Sao_Paulo': 'pt_BR', 'America/Bahia': 'pt_BR', 'America/Manaus': 'pt_BR', 'Europe/Lisbon': 'pt_BR',
  'Europe/London': 'en_GB', 'Europe/Dublin': 'en_GB', 'America/Toronto': 'en_GB', 'America/Vancouver': 'en_GB',
  'Asia/Kolkata': 'en_GB', 'Australia/Sydney': 'en_GB',
};
export const TIMEZONE_PREFIX_LOCALE: ReadonlyArray<readonly [string, LocaleCode]> = [
  ['America/Argentina/', 'es_CL'],
];

export const LOCALE_STORAGE_KEY = 'ap:locale';
export const LOCALE_COOKIE = 'ap_locale';
export const LOCALE_COOKIE_MAX_AGE_S = YEAR_S;
