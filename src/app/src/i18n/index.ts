import { FALLBACK_LOCALE, localeLayout, LOCALES, UI_TIMING, type HourCyclePref, type LocaleCode, type LocaleInfo } from '@plan/config';
import type { LocaleHintResponse } from '@plan/core';
import { detectLocale, isLocale, loadLocale, type HourCycle, type LoadedLocale, type LocaleSource } from '@plan/i18n';
import { browserSignals, deviceHourCycle, readStoredLocale, storeLocale } from '@plan/i18n/browser';
import { useSyncExternalStore } from 'react';
import { apiFetch } from '../app/http.ts';

/**
 * The interface language in the browser. Only the messages of the language shown are
 * downloaded (one chunk per locale). The language is never part of the address: it is kept in
 * this browser (storage + cookie) and, once signed in, in the account (any device).
 */

/** The IP hint is only awaited this long (the device languages usually decide before; AP2_TIMEOUT_AUMENTAR: 1.95 s) */
const HINT_TIMEOUT_MS = UI_TIMING.localeHintTimeoutMs;

let current: LoadedLocale | null = null;
let source: LocaleSource = 'fallback';
/** 12 or 24 hours of the times (APP_RELOJ): the person's choice, or this device's format */
let hourPref: HourCyclePref = 'auto';
const hourCycle = (): HourCycle => (hourPref === 'auto' ? deviceHourCycle() : hourPref);
const listeners = new Set<() => void>();

/**
 * AP2_UI_IDIOMAS: the optional presentation values of a language (shared/config LOCALE_LAYOUT) as CSS
 * variables, so no component branches per language; a language without values uses the defaults
 */
export function applyLocaleLayout(code: LocaleCode, root: HTMLElement = document.documentElement): void {
  const l = localeLayout(code);
  // Outside a real page (tests with a bare document) there is no style to write
  if (typeof root?.style?.setProperty !== 'function') return;
  root.style.setProperty('--locale-label-scale', String(l.labelScale));
  root.style.setProperty('--locale-letter-spacing', `${l.letterSpacing}em`);
}

function apply(loaded: LoadedLocale): void {
  current = loaded;
  const info = localeInfo(loaded.locale);
  document.documentElement.lang = info.bcp47;
  document.documentElement.dir = 'ltr';
  applyLocaleLayout(loaded.locale);
  for (const l of listeners) l();
}

export function localeInfo(code: LocaleCode): LocaleInfo {
  return LOCALES.find((l) => l.code === code) ?? (LOCALES.find((l) => l.code === FALLBACK_LOCALE) as LocaleInfo);
}

async function hint(): Promise<LocaleHintResponse | null> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), HINT_TIMEOUT_MS);
  try {
    const res = await apiFetch('/api/locale-hint', { credentials: 'omit', signal: ctrl.signal, cache: 'no-store' }, { session: false });
    return res.ok ? ((await res.json()) as LocaleHintResponse) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * First language of this visit: the one remembered in this browser; otherwise the device
 * languages; otherwise the country of the IP, the time zone and other hints; otherwise English.
 */
export async function initLocale(): Promise<LoadedLocale> {
  const saved = readStoredLocale();
  const signals = browserSignals();
  let picked = detectLocale({ saved, ...signals });
  if (picked.source !== 'saved') {
    // The country helps to choose the variant (es-419 → es_MX / es_AR…) or decides when the device language is not ours
    const h = await hint();
    if (h) picked = detectLocale({ saved, ...signals, country: h.country });
  }
  source = picked.source;
  const loaded = await loadLocale(picked.locale, { hourCycle: hourCycle() });
  apply(loaded);
  return loaded;
}

/** Changes the language now (and remembers it in this browser) */
export async function setLocale(code: LocaleCode): Promise<void> {
  if (!isLocale(code)) return;
  storeLocale(code);
  source = 'saved';
  if (current?.locale === code) return;
  apply(await loadLocale(code, { hourCycle: hourCycle() }));
}

/** 12 or 24 hours: «auto» follows the device; the times on screen change at once */
export function setHourCycle(pref: HourCyclePref): void {
  hourPref = pref;
  if (current && current.fmt.hourCycle !== hourCycle()) apply(current.rebuild({ hourCycle: hourCycle() }));
}

/** What a time looks like with each choice (for the setting) */
export function hourExample(pref: HourCyclePref): string {
  const hc: HourCycle = pref === 'auto' ? deviceHourCycle() : pref;
  const tag = current?.fmt.tag;
  return new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', hourCycle: hc }).format(new Date(2026, 0, 1, 19, 30));
}

export const localeSource = (): LocaleSource => source;

/** Messages and formatters of the current language (for controllers) */
export function i18n(): LoadedLocale {
  if (!current) throw new Error('The language is not loaded yet');
  return current;
}

export const t = () => i18n().m;
export const fmt = () => i18n().fmt;

export function useI18n(): LoadedLocale {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => i18n(),
  );
}
