/// <reference lib="dom" />
import { FALLBACK_LOCALE, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE_S, LOCALE_STORAGE_KEY, type LocaleCode } from '@plan/config';
import { isLocale, type LocaleSignals } from './detect.ts';

/* Browser helpers: where the chosen language is remembered (no-ops outside a browser) */

const hasWindow = (): boolean => typeof window !== 'undefined' && typeof document !== 'undefined';

export function readStoredLocale(): LocaleCode | null {
  if (!hasWindow()) return null;
  try {
    const v = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (v) return isLocale(v) ? v : FALLBACK_LOCALE;
  } catch {
    /* storage blocked */
  }
  const saved = new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]+)`).exec(document.cookie)?.[1];
  return saved ? (isLocale(saved) ? saved : FALLBACK_LOCALE) : null;
}

/** Remembers the language in this browser (storage + a cookie the server reads for the first page) */
export function storeLocale(locale: LocaleCode): void {
  if (!hasWindow() || !isLocale(locale)) return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    /* storage blocked */
  }
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=${LOCALE_COOKIE_MAX_AGE_S}; SameSite=Lax${secure}`;
}

export function browserSignals(): Omit<LocaleSignals, 'saved' | 'country'> {
  if (!hasWindow()) return {};
  const opts = Intl.DateTimeFormat().resolvedOptions();
  return { languages: navigator.languages?.length ? navigator.languages : [navigator.language], timeZone: opts.timeZone, extra: [opts.locale] };
}

/**
 * The 12 or 24 hours of this device (APP_RELOJ): what its own regional format uses — the language
 * and region of the browser, and on some systems the person's 24-hour switch. Used while the person
 * keeps «automatic»; the language of the app does not decide it.
 */
export function deviceHourCycle(): 'h12' | 'h23' {
  try {
    const f = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
    const o = f.resolvedOptions();
    if (o.hourCycle) return o.hourCycle === 'h11' || o.hourCycle === 'h12' ? 'h12' : 'h23';
    if (typeof o.hour12 === 'boolean') return o.hour12 ? 'h12' : 'h23';
    // Last resort: does 13:00 read as 13?
    return /13/.test(f.format(new Date(2026, 0, 1, 13))) ? 'h23' : 'h12';
  } catch {
    return 'h23';
  }
}
