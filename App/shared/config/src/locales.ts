import { YEAR_S } from './units.ts';

/** Supported catalogues and their presentation. The selector never displays the region. */
export const LOCALES = [
  { code: 'es_CL', bcp47: 'es-CL', language: 'es', country: 'CL', name: 'Español', flag: 'ES', weekStart: 1 },
  { code: 'en_US', bcp47: 'en-US', language: 'en', country: 'US', name: 'English (United States)', weekStart: 0 },
  { code: 'en_GB', bcp47: 'en-GB', language: 'en', country: 'GB', name: 'English', flag: 'GB-ENG', weekStart: 1 },
  { code: 'pt_BR', bcp47: 'pt-BR', language: 'pt', country: 'BR', name: 'Português', flag: 'BR', weekStart: 0 },
] as const;

export type LocaleCode = (typeof LOCALES)[number]['code'];
export type LocaleInfo = (typeof LOCALES)[number];

/** Used when nothing else tells the language (also the «Other languages» choice) */
export const FALLBACK_LOCALE: LocaleCode = 'en_GB';

/**
 * The entries of the language selector (APP_IDIOMAS): the name and the flag shown, and the locale
 * used inside. The region of these locales is never shown (Español uses the Chilean locale inside,
 * which only decides formats and words; the selector does not say so).
 */
export const LANGUAGE_CHOICES = [
  { code: 'es_CL', name: 'Español', flag: 'ES' },
  { code: 'en_GB', name: 'English', flag: 'GB-ENG' },
  { code: 'pt_BR', name: 'Português', flag: 'BR' },
  { code: 'fr_CA', name: 'Français', flag: 'FR' },
] as const satisfies ReadonlyArray<{ code: LocaleCode; name: string; flag: string }>;

/**
 * «Other languages», always written in English (whoever reads none of the languages above may read
 * this one): it keeps its mechanism, the fallback locale.
 */
export const OTHER_LANGUAGES = { name: 'Other languages', hint: 'Continues in English', code: 'en_US' as const } as const;

export function localeLabel(code: LocaleCode): { name: string; flag: LocaleInfo['flag'] } {
  const { name, flag } = LOCALES.find((l) => l.code === code) ?? LOCALES.find((l) => l.code === FALLBACK_LOCALE)!;
  return { name, flag };
}

/** The other locales of the app, offered folded under the selector (none of the entries above) */
export const MORE_LOCALES: readonly LocaleCode[] = LOCALES.map((l) => l.code).filter((c) => c !== OTHER_LANGUAGES.code && !LANGUAGE_CHOICES.some((x) => x.code === c));

/** Locale used for a language when the region is unknown */
export const LANGUAGE_DEFAULTS: Readonly<Record<string, LocaleCode>> = {
  es: 'es_ES',
  en: 'en_GB',
  fr: 'fr_FR',
  pt: 'pt_BR',
  it: 'it_IT',
  hi: 'hi_IN',
};

/**
 * Locale suggested by the IP country when the device has no supported language.
 * Countries without a match fall through to the time zone.
 */
export const COUNTRY_LOCALE: Readonly<Record<string, LocaleCode>> = {
  ES: 'es_ES', AD: 'es_ES', GQ: 'es_ES',
  MX: 'es_MX', US: 'en_US', GT: 'es_MX', HN: 'es_MX', SV: 'es_MX', NI: 'es_MX', CR: 'es_MX', PA: 'es_MX', CU: 'es_MX', DO: 'es_MX', PR: 'es_MX',
  CO: 'es_MX', VE: 'es_MX', EC: 'es_MX', PE: 'es_MX', BO: 'es_MX',
  AR: 'es_AR', UY: 'es_AR', PY: 'es_AR',
  CL: 'es_CL',
  CA: 'en_GB', GB: 'en_GB', IE: 'en_GB', AU: 'en_GB', NZ: 'en_GB', ZA: 'en_GB', MT: 'en_GB', GI: 'en_GB',
  IN: 'en_GB', LK: 'en_GB',
  BR: 'pt_BR',
  PT: 'pt_PT', AO: 'pt_PT', MZ: 'pt_PT', CV: 'pt_PT', GW: 'pt_PT', ST: 'pt_PT', TL: 'pt_PT',
  FR: 'fr_FR', BE: 'fr_FR', LU: 'fr_FR', MC: 'fr_FR', SN: 'fr_FR', CI: 'fr_FR', ML: 'fr_FR', BF: 'fr_FR', NE: 'fr_FR', TG: 'fr_FR', BJ: 'fr_FR', GA: 'fr_FR', CG: 'fr_FR', CD: 'fr_FR', MG: 'fr_FR', HT: 'fr_FR',
  IT: 'it_IT', SM: 'it_IT', VA: 'it_IT',
};

/** Country + device language → locale, for countries with more than one of our languages */
export const COUNTRY_LANGUAGE_LOCALE: Readonly<Record<string, LocaleCode>> = {
  'CA:fr': 'fr_CA', 'CA:en': 'en_CA',
  'GB:en': 'en_GB', 'IE:en': 'en_GB',
  'IN:hi': 'hi_IN', 'IN:en': 'en_IN',
  'US:es': 'es_MX', 'US:en': 'en_US',
  'CH:fr': 'fr_FR', 'CH:it': 'it_IT',
  'BE:fr': 'fr_FR',
};

/** Time zone → locale (last resort before the fallback) */
export const TIMEZONE_LOCALE: Readonly<Record<string, LocaleCode>> = {
  'America/Santiago': 'es_CL', 'America/Punta_Arenas': 'es_CL', 'Pacific/Easter': 'es_CL',
  'America/Buenos_Aires': 'es_CL', 'America/Cordoba': 'es_CL', 'America/Mendoza': 'es_CL', 'America/Montevideo': 'es_CL', 'America/Asuncion': 'es_CL',
  'America/Mexico_City': 'es_CL', 'America/Monterrey': 'es_CL', 'America/Tijuana': 'es_CL', 'America/Cancun': 'es_CL', 'America/Merida': 'es_CL',
  'America/Chihuahua': 'es_CL', 'America/Hermosillo': 'es_CL', 'America/Mazatlan': 'es_CL', 'America/Matamoros': 'es_CL', 'America/Bahia_Banderas': 'es_CL',
  'America/Ojinaga': 'es_CL', 'America/Ciudad_Juarez': 'es_CL',
  'America/Bogota': 'es_CL', 'America/Lima': 'es_CL', 'America/Caracas': 'es_CL', 'America/Guayaquil': 'es_CL', 'America/La_Paz': 'es_CL',
  'America/Guatemala': 'es_CL', 'America/Tegucigalpa': 'es_CL', 'America/El_Salvador': 'es_CL', 'America/Managua': 'es_CL', 'America/Costa_Rica': 'es_CL',
  'America/Panama': 'es_CL', 'America/Havana': 'es_CL', 'America/Santo_Domingo': 'es_CL', 'America/Puerto_Rico': 'es_CL',
  'Europe/Madrid': 'es_CL', 'Atlantic/Canary': 'es_CL', 'Africa/Ceuta': 'es_CL',
  'America/Sao_Paulo': 'pt_BR', 'America/Bahia': 'pt_BR', 'America/Fortaleza': 'pt_BR', 'America/Recife': 'pt_BR', 'America/Manaus': 'pt_BR', 'America/Belem': 'pt_BR',
  'America/Cuiaba': 'pt_BR', 'America/Porto_Velho': 'pt_BR', 'America/Boa_Vista': 'pt_BR', 'America/Campo_Grande': 'pt_BR', 'America/Rio_Branco': 'pt_BR',
  'America/Araguaina': 'pt_BR', 'America/Maceio': 'pt_BR', 'America/Noronha': 'pt_BR', 'America/Santarem': 'pt_BR',
  'Europe/Lisbon': 'pt_BR', 'Atlantic/Madeira': 'pt_BR', 'Atlantic/Azores': 'pt_BR', 'Africa/Luanda': 'pt_BR', 'Africa/Maputo': 'pt_BR',
  'America/Toronto': 'en_GB', 'America/Vancouver': 'en_GB', 'America/Edmonton': 'en_GB', 'America/Winnipeg': 'en_GB', 'America/Halifax': 'en_GB',
  'America/St_Johns': 'en_GB', 'America/Regina': 'en_GB', 'America/Moncton': 'en_GB', 'America/Whitehorse': 'en_GB',
  'Asia/Kolkata': 'en_GB', 'Asia/Calcutta': 'en_GB',
  'Europe/London': 'en_GB', 'Europe/Dublin': 'en_GB', 'Europe/Belfast': 'en_GB', 'Europe/Gibraltar': 'en_GB', 'Europe/Malta': 'en_GB',
  'Australia/Sydney': 'en_GB', 'Australia/Melbourne': 'en_GB', 'Australia/Brisbane': 'en_GB', 'Australia/Perth': 'en_GB', 'Australia/Adelaide': 'en_GB',
  'Pacific/Auckland': 'en_GB', 'Africa/Johannesburg': 'en_GB',
};

/** Time zone prefixes (checked after the exact names) */
export const TIMEZONE_PREFIX_LOCALE: ReadonlyArray<readonly [string, LocaleCode]> = [['America/Argentina/', 'es_CL']];

/** Where the chosen language is remembered in the browser (also sent to the server as a cookie) */
export const LOCALE_STORAGE_KEY = 'ap:locale';
export const LOCALE_COOKIE = 'ap_locale';
export const LOCALE_COOKIE_MAX_AGE_S = YEAR_S;
