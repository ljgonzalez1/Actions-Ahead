import { YEAR_S } from './units.ts';

/**
 * Languages of the interface. Each locale has its own messages file in app/i18n/messages/
 * (same keys in every file). To add a language: add it here, create its messages file and
 * register its loader in app/i18n/src/index.ts.
 *
 * `weekStart`: first day of the week in calendars (0 = Sunday, 1 = Monday). Portugal uses Monday
 * (ISO 8601, as Portuguese calendars print it); the others follow the Unicode CLDR week data.
 */

export const LOCALES = [
  { code: 'es_ES', bcp47: 'es-ES', language: 'es', country: 'ES', name: 'Español (España)', weekStart: 1 },
  { code: 'es_MX', bcp47: 'es-MX', language: 'es', country: 'MX', name: 'Español (México)', weekStart: 0 },
  { code: 'es_AR', bcp47: 'es-AR', language: 'es', country: 'AR', name: 'Español (Argentina)', weekStart: 1 },
  { code: 'es_CL', bcp47: 'es-CL', language: 'es', country: 'CL', name: 'Español (Chile)', weekStart: 1 },
  { code: 'en_CA', bcp47: 'en-CA', language: 'en', country: 'CA', name: 'English (Canada)', weekStart: 0 },
  { code: 'en_US', bcp47: 'en-US', language: 'en', country: 'US', name: 'English (United States)', weekStart: 0 },
  { code: 'en_GB', bcp47: 'en-GB', language: 'en', country: 'GB', name: 'English (United Kingdom)', weekStart: 1 },
  { code: 'fr_CA', bcp47: 'fr-CA', language: 'fr', country: 'CA', name: 'Français (Canada)', weekStart: 0 },
  { code: 'en_IN', bcp47: 'en-IN', language: 'en', country: 'IN', name: 'English (India)', weekStart: 0 },
  { code: 'pt_BR', bcp47: 'pt-BR', language: 'pt', country: 'BR', name: 'Português (Brasil)', weekStart: 0 },
  { code: 'pt_PT', bcp47: 'pt-PT', language: 'pt', country: 'PT', name: 'Português (Portugal)', weekStart: 1 },
  { code: 'fr_FR', bcp47: 'fr-FR', language: 'fr', country: 'FR', name: 'Français (France)', weekStart: 1 },
  { code: 'it_IT', bcp47: 'it-IT', language: 'it', country: 'IT', name: 'Italiano (Italia)', weekStart: 1 },
  { code: 'hi_IN', bcp47: 'hi-IN', language: 'hi', country: 'IN', name: 'हिन्दी (भारत)', weekStart: 0 },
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
  { code: 'pt_BR', name: 'Português', flag: 'PT' },
  { code: 'fr_CA', name: 'Français', flag: 'FR' },
] as const satisfies ReadonlyArray<{ code: LocaleCode; name: string; flag: string }>;

/**
 * «Other languages», always written in English (whoever reads none of the languages above may read
 * this one): it keeps its mechanism, the fallback locale.
 */
export const OTHER_LANGUAGES = { name: 'Other languages', hint: 'Continues in English', code: 'en_US' as const } as const;

/** The name and flag (country code) a locale is shown with: the selector's own for its entries */
export function localeLabel(code: LocaleCode): { name: string; flag: string } {
  const choice = LANGUAGE_CHOICES.find((c) => c.code === code);
  if (choice) return { name: choice.name, flag: choice.flag };
  const info = LOCALES.find((l) => l.code === code);
  return info ? { name: info.name, flag: info.country } : { name: code, flag: '' };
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
 * Locale suggested by a country (from the IP address or a device region), used when the device
 * language is not one of ours. Countries not listed fall through to the time zone.
 */
export const COUNTRY_LOCALE: Readonly<Record<string, LocaleCode>> = {
  ES: 'es_ES', AD: 'es_ES', GQ: 'es_ES',
  MX: 'es_MX', US: 'en_US', GT: 'es_MX', HN: 'es_MX', SV: 'es_MX', NI: 'es_MX', CR: 'es_MX', PA: 'es_MX', CU: 'es_MX', DO: 'es_MX', PR: 'es_MX',
  CO: 'es_MX', VE: 'es_MX', EC: 'es_MX', PE: 'es_MX', BO: 'es_MX',
  AR: 'es_AR', UY: 'es_AR', PY: 'es_AR',
  CL: 'es_CL',
  CA: 'en_CA', GB: 'en_GB', IE: 'en_GB', AU: 'en_GB', NZ: 'en_GB', ZA: 'en_GB', MT: 'en_GB', GI: 'en_GB',
  IN: 'en_IN', LK: 'en_IN', NP: 'hi_IN',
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
  'America/Buenos_Aires': 'es_AR', 'America/Cordoba': 'es_AR', 'America/Mendoza': 'es_AR', 'America/Montevideo': 'es_AR', 'America/Asuncion': 'es_AR',
  'America/Mexico_City': 'es_MX', 'America/Monterrey': 'es_MX', 'America/Tijuana': 'es_MX', 'America/Cancun': 'es_MX', 'America/Merida': 'es_MX',
  'America/Chihuahua': 'es_MX', 'America/Hermosillo': 'es_MX', 'America/Mazatlan': 'es_MX', 'America/Matamoros': 'es_MX', 'America/Bahia_Banderas': 'es_MX',
  'America/Ojinaga': 'es_MX', 'America/Ciudad_Juarez': 'es_MX',
  'America/Bogota': 'es_MX', 'America/Lima': 'es_MX', 'America/Caracas': 'es_MX', 'America/Guayaquil': 'es_MX', 'America/La_Paz': 'es_MX',
  'America/Guatemala': 'es_MX', 'America/Tegucigalpa': 'es_MX', 'America/El_Salvador': 'es_MX', 'America/Managua': 'es_MX', 'America/Costa_Rica': 'es_MX',
  'America/Panama': 'es_MX', 'America/Havana': 'es_MX', 'America/Santo_Domingo': 'es_MX', 'America/Puerto_Rico': 'es_MX',
  'Europe/Madrid': 'es_ES', 'Atlantic/Canary': 'es_ES', 'Africa/Ceuta': 'es_ES',
  'America/Sao_Paulo': 'pt_BR', 'America/Bahia': 'pt_BR', 'America/Fortaleza': 'pt_BR', 'America/Recife': 'pt_BR', 'America/Manaus': 'pt_BR', 'America/Belem': 'pt_BR',
  'America/Cuiaba': 'pt_BR', 'America/Porto_Velho': 'pt_BR', 'America/Boa_Vista': 'pt_BR', 'America/Campo_Grande': 'pt_BR', 'America/Rio_Branco': 'pt_BR',
  'America/Araguaina': 'pt_BR', 'America/Maceio': 'pt_BR', 'America/Noronha': 'pt_BR', 'America/Santarem': 'pt_BR',
  'Europe/Lisbon': 'pt_PT', 'Atlantic/Madeira': 'pt_PT', 'Atlantic/Azores': 'pt_PT', 'Africa/Luanda': 'pt_PT', 'Africa/Maputo': 'pt_PT',
  'Europe/Paris': 'fr_FR', 'Europe/Brussels': 'fr_FR', 'Europe/Luxembourg': 'fr_FR', 'Europe/Monaco': 'fr_FR', 'Africa/Dakar': 'fr_FR', 'Africa/Abidjan': 'fr_FR',
  'America/Montreal': 'fr_CA',
  'America/Toronto': 'en_CA', 'America/Vancouver': 'en_CA', 'America/Edmonton': 'en_CA', 'America/Winnipeg': 'en_CA', 'America/Halifax': 'en_CA',
  'America/St_Johns': 'en_CA', 'America/Regina': 'en_CA', 'America/Moncton': 'en_CA', 'America/Whitehorse': 'en_CA',
  'Asia/Kolkata': 'en_IN', 'Asia/Calcutta': 'en_IN',
  'Europe/London': 'en_GB', 'Europe/Dublin': 'en_GB', 'Europe/Belfast': 'en_GB', 'Europe/Gibraltar': 'en_GB', 'Europe/Malta': 'en_GB',
  'Australia/Sydney': 'en_GB', 'Australia/Melbourne': 'en_GB', 'Australia/Brisbane': 'en_GB', 'Australia/Perth': 'en_GB', 'Australia/Adelaide': 'en_GB',
  'Pacific/Auckland': 'en_GB', 'Africa/Johannesburg': 'en_GB',
  'Europe/Rome': 'it_IT', 'Europe/Vatican': 'it_IT', 'Europe/San_Marino': 'it_IT',
};

/** Time zone prefixes (checked after the exact names) */
export const TIMEZONE_PREFIX_LOCALE: ReadonlyArray<readonly [string, LocaleCode]> = [['America/Argentina/', 'es_AR']];

/** Where the chosen language is remembered in the browser (also sent to the server as a cookie) */
export const LOCALE_STORAGE_KEY = 'ap:locale';
export const LOCALE_COOKIE = 'ap_locale';
export const LOCALE_COOKIE_MAX_AGE_S = YEAR_S;
