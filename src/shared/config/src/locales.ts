import { YEAR_S } from './units.ts';

/**
 * Languages of the interface (v0.8.3). Each locale has its own messages file in shared/i18n/messages/
 * (same keys in every file, checked by the tests). To add a language: add it here (with its
 * optional presentation adjustments, see LOCALE_LAYOUT), create its messages file and register its
 * loader in shared/i18n/src/index.ts and src/all.ts. No component has branches per language.
 *
 * v0.8.3 ships five regional locales (AP2_IDIOMAS_TRES, extended by the v0.8.3 request with French):
 * each one follows its region, not the «original» language of the country of origin
 *   es_CL  Spanish of Chile (not es-ES: «ustedes», celular, computador…)
 *   en_GB  British English (colour, organise, cancelled, day-month dates)
 *   en_US  American English (color, organize, canceled, month-day dates): also «Other languages»
 *   fr_CA  French of Quebec (not fr-FR: courriel, fin de semaine, no space before ; ! ?)
 *   pt_BR  Portuguese of Brazil (not pt-PT: você, arquivo, tela, celular)
 *
 * `weekStart`: first day of the week in calendars (0 = Sunday, 1 = Monday), from the CLDR week
 * data of each region.
 */
export const LOCALES = [
  { code: 'es_CL', bcp47: 'es-CL', language: 'es', country: 'CL', name: 'Español', weekStart: 1 },
  { code: 'en_GB', bcp47: 'en-GB', language: 'en', country: 'GB', name: 'English', weekStart: 1 },
  { code: 'en_US', bcp47: 'en-US', language: 'en', country: 'US', name: 'English (US)', weekStart: 0 },
  { code: 'fr_CA', bcp47: 'fr-CA', language: 'fr', country: 'CA', name: 'Français', weekStart: 0 },
  { code: 'pt_BR', bcp47: 'pt-BR', language: 'pt', country: 'BR', name: 'Português', weekStart: 0 },
] as const;

export type LocaleCode = (typeof LOCALES)[number]['code'];
export type LocaleInfo = (typeof LOCALES)[number];

/**
 * Used when nothing else tells the language, when a preference is not one of ours and when a
 * translation is missing (also the «Other languages» choice). The v0.8.3 request asks for American
 * English for «others»; the instructions' British fallback (AP2_IDIOMAS_TRES) is superseded by it.
 */
export const FALLBACK_LOCALE: LocaleCode = 'en_US';

/** Flags drawn by the client (shared/i18n does not draw): ISO 3166 countries */
export type FlagCode = 'ES' | 'GB' | 'PT' | 'FR' | 'US';

/**
 * The entries of the language selector: the name and the flag shown, and the locale used inside.
 * The names never show a region (the selector does not announce that Spanish is the Chilean
 * locale, nor that Portuguese is Brazilian): Español with the flag of Spain, English with the flag
 * of the United Kingdom (the Union Flag), Português with the flag of Portugal and Français with the flag of France, as the
 * owner of the plan asked.
 */
export const LANGUAGE_CHOICES = [
  { code: 'es_CL', name: 'Español', flag: 'ES' },
  { code: 'en_GB', name: 'English', flag: 'GB' },
  { code: 'pt_BR', name: 'Português', flag: 'PT' },
  { code: 'fr_CA', name: 'Français', flag: 'FR' },
] as const satisfies ReadonlyArray<{ code: LocaleCode; name: string; flag: FlagCode }>;

/**
 * «Other languages», always written in English (whoever reads none of the languages above may read
 * this one): it continues in American English, the fallback locale.
 */
export const OTHER_LANGUAGES = { name: 'Other languages', hint: 'Continues in English', code: FALLBACK_LOCALE } as const;

/** The name and flag a locale is shown with: the selector's own for its entries */
export function localeLabel(code: LocaleCode): { name: string; flag: FlagCode | '' } {
  const choice = LANGUAGE_CHOICES.find((c) => c.code === code);
  if (choice) return { name: choice.name, flag: choice.flag };
  if (code === FALLBACK_LOCALE) return { name: OTHER_LANGUAGES.name, flag: '' };
  const info = LOCALES.find((l) => l.code === code);
  return info ? { name: info.name, flag: '' } : { name: code, flag: '' };
}

/** Other locales offered folded under the selector: none in v0.8.3 (every locale is an entry or the fallback) */
export const MORE_LOCALES: readonly LocaleCode[] = LOCALES.map((l) => l.code).filter((c) => c !== FALLBACK_LOCALE && !LANGUAGE_CHOICES.some((x) => x.code === c));

/** Locale used for a language when the region is unknown (or is not one of ours) */
export const LANGUAGE_DEFAULTS: Readonly<Record<string, LocaleCode>> = {
  es: 'es_CL',
  en: 'en_US',
  fr: 'fr_CA',
  pt: 'pt_BR',
};

/**
 * Locale suggested by a country (from the IP address or a device region), used when the device
 * language is not one of ours. Countries not listed fall through to the time zone.
 */
export const COUNTRY_LOCALE: Readonly<Record<string, LocaleCode>> = {
  // Spanish-speaking countries: the only Spanish of the app
  CL: 'es_CL', AR: 'es_CL', UY: 'es_CL', PY: 'es_CL', BO: 'es_CL', PE: 'es_CL', EC: 'es_CL', CO: 'es_CL', VE: 'es_CL',
  MX: 'es_CL', GT: 'es_CL', HN: 'es_CL', SV: 'es_CL', NI: 'es_CL', CR: 'es_CL', PA: 'es_CL', CU: 'es_CL', DO: 'es_CL', PR: 'es_CL',
  ES: 'es_CL', AD: 'es_CL', GQ: 'es_CL',
  // British usage
  GB: 'en_GB', IE: 'en_GB', AU: 'en_GB', NZ: 'en_GB', ZA: 'en_GB', MT: 'en_GB', GI: 'en_GB', IN: 'en_GB', SG: 'en_GB', HK: 'en_GB',
  // American usage
  US: 'en_US', PH: 'en_US', LR: 'en_US',
  // Canada: English Canada uses en_US for formats (French Canada: see COUNTRY_LANGUAGE_LOCALE)
  CA: 'en_US',
  // Portuguese-speaking countries: the only Portuguese of the app
  BR: 'pt_BR', PT: 'pt_BR', AO: 'pt_BR', MZ: 'pt_BR', CV: 'pt_BR', GW: 'pt_BR', ST: 'pt_BR', TL: 'pt_BR',
  // French-speaking countries: the only French of the app
  FR: 'fr_CA', BE: 'fr_CA', LU: 'fr_CA', MC: 'fr_CA', SN: 'fr_CA', CI: 'fr_CA', ML: 'fr_CA', BF: 'fr_CA', NE: 'fr_CA', TG: 'fr_CA', BJ: 'fr_CA',
  GA: 'fr_CA', CG: 'fr_CA', CD: 'fr_CA', MG: 'fr_CA', HT: 'fr_CA',
};

/** Country + device language → locale, for countries with more than one of our languages */
export const COUNTRY_LANGUAGE_LOCALE: Readonly<Record<string, LocaleCode>> = {
  'CA:fr': 'fr_CA', 'CA:en': 'en_US',
  'GB:en': 'en_GB', 'IE:en': 'en_GB', 'AU:en': 'en_GB', 'NZ:en': 'en_GB', 'IN:en': 'en_GB',
  'US:es': 'es_CL', 'US:en': 'en_US', 'US:pt': 'pt_BR', 'US:fr': 'fr_CA',
  'CH:fr': 'fr_CA', 'BE:fr': 'fr_CA', 'LU:fr': 'fr_CA',
};

/** Time zone → locale (last resort before the fallback) */
export const TIMEZONE_LOCALE: Readonly<Record<string, LocaleCode>> = {
  'America/Santiago': 'es_CL', 'America/Punta_Arenas': 'es_CL', 'Pacific/Easter': 'es_CL',
  'America/Buenos_Aires': 'es_CL', 'America/Cordoba': 'es_CL', 'America/Mendoza': 'es_CL', 'America/Montevideo': 'es_CL', 'America/Asuncion': 'es_CL',
  'America/Mexico_City': 'es_CL', 'America/Monterrey': 'es_CL', 'America/Tijuana': 'es_CL', 'America/Cancun': 'es_CL', 'America/Merida': 'es_CL',
  'America/Bogota': 'es_CL', 'America/Lima': 'es_CL', 'America/Caracas': 'es_CL', 'America/Guayaquil': 'es_CL', 'America/La_Paz': 'es_CL',
  'America/Guatemala': 'es_CL', 'America/Tegucigalpa': 'es_CL', 'America/El_Salvador': 'es_CL', 'America/Managua': 'es_CL', 'America/Costa_Rica': 'es_CL',
  'America/Panama': 'es_CL', 'America/Havana': 'es_CL', 'America/Santo_Domingo': 'es_CL', 'America/Puerto_Rico': 'es_CL',
  'Europe/Madrid': 'es_CL', 'Atlantic/Canary': 'es_CL', 'Africa/Ceuta': 'es_CL',
  'America/Sao_Paulo': 'pt_BR', 'America/Bahia': 'pt_BR', 'America/Fortaleza': 'pt_BR', 'America/Recife': 'pt_BR', 'America/Manaus': 'pt_BR', 'America/Belem': 'pt_BR',
  'America/Cuiaba': 'pt_BR', 'America/Porto_Velho': 'pt_BR', 'America/Boa_Vista': 'pt_BR', 'America/Campo_Grande': 'pt_BR', 'America/Rio_Branco': 'pt_BR',
  'America/Araguaina': 'pt_BR', 'America/Maceio': 'pt_BR', 'America/Noronha': 'pt_BR', 'America/Santarem': 'pt_BR',
  'Europe/Lisbon': 'pt_BR', 'Atlantic/Madeira': 'pt_BR', 'Atlantic/Azores': 'pt_BR', 'Africa/Luanda': 'pt_BR', 'Africa/Maputo': 'pt_BR',
  'America/Montreal': 'fr_CA', 'America/Toronto': 'en_US', 'America/Vancouver': 'en_US', 'America/Edmonton': 'en_US', 'America/Winnipeg': 'en_US',
  'America/Halifax': 'en_US', 'America/St_Johns': 'en_US', 'America/Regina': 'en_US', 'America/Moncton': 'en_US', 'America/Whitehorse': 'en_US',
  'Europe/Paris': 'fr_CA', 'Europe/Brussels': 'fr_CA', 'Europe/Luxembourg': 'fr_CA', 'Europe/Monaco': 'fr_CA', 'Africa/Dakar': 'fr_CA', 'Africa/Abidjan': 'fr_CA',
  'America/New_York': 'en_US', 'America/Chicago': 'en_US', 'America/Denver': 'en_US', 'America/Los_Angeles': 'en_US', 'America/Phoenix': 'en_US',
  'America/Anchorage': 'en_US', 'Pacific/Honolulu': 'en_US', 'America/Detroit': 'en_US', 'America/Indiana/Indianapolis': 'en_US', 'America/Boise': 'en_US',
  'Europe/London': 'en_GB', 'Europe/Dublin': 'en_GB', 'Europe/Belfast': 'en_GB', 'Europe/Gibraltar': 'en_GB', 'Europe/Malta': 'en_GB',
  'Australia/Sydney': 'en_GB', 'Australia/Melbourne': 'en_GB', 'Australia/Brisbane': 'en_GB', 'Australia/Perth': 'en_GB', 'Australia/Adelaide': 'en_GB',
  'Pacific/Auckland': 'en_GB', 'Africa/Johannesburg': 'en_GB', 'Asia/Kolkata': 'en_GB', 'Asia/Calcutta': 'en_GB', 'Asia/Singapore': 'en_GB',
};

/** Time zone prefixes (checked after the exact names) */
export const TIMEZONE_PREFIX_LOCALE: ReadonlyArray<readonly [string, LocaleCode]> = [['America/Argentina/', 'es_CL']];

/**
 * Optional presentation adjustments of a language (AP2_UI_IDIOMAS): applied as CSS variables, so
 * components never branch per language. A locale without an entry uses the shared defaults.
 * `labelScale` shrinks (or grows) the longest labels of buttons and chips; `letterSpacing` is in em.
 */
export interface LocaleLayout {
  labelScale?: number;
  letterSpacing?: number;
}
export const LOCALE_LAYOUT_DEFAULTS: Required<LocaleLayout> = { labelScale: 1, letterSpacing: 0 };
export const LOCALE_LAYOUT: Readonly<Partial<Record<LocaleCode, LocaleLayout>>> = {
  // French and Portuguese words are some 15–20 % longer than English ones in buttons and chips
  fr_CA: { labelScale: 0.96 },
  pt_BR: { labelScale: 0.97 },
};

/** The presentation adjustments of a locale, with the shared defaults for what it does not set */
export function localeLayout(code: LocaleCode): Required<LocaleLayout> {
  return { ...LOCALE_LAYOUT_DEFAULTS, ...(LOCALE_LAYOUT[code] ?? {}) };
}

/** Where the chosen language is remembered in the browser (also sent to the server as a cookie) */
export const LOCALE_STORAGE_KEY = 'ap:locale';
export const LOCALE_COOKIE = 'ap_locale';
export const LOCALE_COOKIE_MAX_AGE_S = YEAR_S;
