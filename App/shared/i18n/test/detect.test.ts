import { FALLBACK_LOCALE } from '@plan/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserSignals, deviceHourCycle, readStoredLocale, storeLocale } from '../src/browser.ts';
import { localeSync } from '../src/all.ts';
import { detectLocale, isLocale, parseAcceptLanguage } from '../src/detect.ts';
import { loadLocale, LOCALE_LIST } from '../src/index.ts';

/** APP_IDIOMAS, APP_CASOS_BORDE: which language is shown first, and loading a language */

describe('the first language', () => {
  it('follows the saved choice, then the device, the IP country, the time zone, other hints, and English', () => {
    expect(detectLocale({ saved: 'pt_BR', languages: ['es-CL'] })).toEqual({ locale: 'pt_BR', source: 'saved' });
    expect(detectLocale({ saved: 'pt_PT', languages: ['es-CL'] })).toEqual({ locale: FALLBACK_LOCALE, source: 'fallback' });
    expect(detectLocale({ languages: ['de-DE'], country: 'AR' })).toEqual({ locale: 'es_CL', source: 'ip' });
    expect(detectLocale({ languages: ['de-DE'], timeZone: 'America/Santiago' })).toEqual({ locale: 'es_CL', source: 'timezone' });
    expect(detectLocale({ timeZone: 'America/Argentina/Salta' })).toEqual({ locale: 'es_CL', source: 'timezone' });
    expect(detectLocale({ languages: ['de'], extra: ['pt-PT'] })).toEqual({ locale: 'pt_BR', source: 'other' });
    expect(detectLocale({ languages: ['de', 'ja'], timeZone: 'Asia/Tokyo' })).toEqual({ locale: FALLBACK_LOCALE, source: 'fallback' });
    expect(detectLocale({})).toEqual({ locale: FALLBACK_LOCALE, source: 'fallback' });
  });

  it.each([
    ['es_AR', 'es_CL'], ['es-UY', 'es_CL'], ['es-419', 'es_CL'], ['es', 'es_CL'],
    ['en-US', 'en_GB'], [' en-gb ', 'en_GB'], ['pt-PT', 'pt_BR'], ['pt', 'pt_BR'],
    ['fr-CA', 'en_GB'], ['hi', 'en_GB'],
  ])('maps browser language %s to %s', (tag, expected) => {
    expect(detectLocale({ languages: [tag] }).locale).toBe(expected);
  });

  it('accepts only the canonical stored codes and rejects inherited lookup keys', () => {
    expect(isLocale('es_CL')).toBe(true);
    for (const invalid of ['es-CL', 'pt_PT', 'fr_CA', 'constructor', 42, null]) expect(isLocale(invalid)).toBe(false);
    expect(detectLocale({ timeZone: 'constructor', extra: ['pt'] })).toEqual({ locale: 'pt_BR', source: 'other' });
  });

  it('reads the Accept-Language header by preference, ignoring junk and zero weights', () => {
    expect(parseAcceptLanguage('es-CL,es;q=0.9,en;q=0.8')).toEqual(['es-CL', 'es', 'en']);
    expect(parseAcceptLanguage('en;q=0.5, fr-CA , de;q=0')).toEqual(['fr-CA', 'en']);
    expect(parseAcceptLanguage('<script>,es')).toEqual(['es']);
    expect(parseAcceptLanguage('')).toEqual([]);
    expect(parseAcceptLanguage(null)).toEqual([]);
    expect(parseAcceptLanguage(Array.from({ length: 40 }, (_, i) => `x${String.fromCharCode(97 + (i % 26))}`).join(',')).length).toBe(20);
  });
});

describe('outside a browser', () => {
  it('remembers nothing and asks nothing of the page, and still knows the 12 or 24 hours of the system', () => {
    expect(readStoredLocale()).toBeNull();
    expect(() => storeLocale('es_CL')).not.toThrow();
    expect(browserSignals()).toEqual({});
    expect(['h12', 'h23']).toContain(deviceHourCycle());
  });
});

describe('browser preference', () => {
  afterEach(() => vi.unstubAllGlobals());

  function browser(saved: string | null, cookie: string, protocol = 'https:') {
    const setItem = vi.fn();
    vi.stubGlobal('window', { localStorage: { getItem: () => saved, setItem }, location: { protocol } });
    vi.stubGlobal('document', { cookie });
    return setItem;
  }

  it('prefers storage and persists a choice to storage and a secure cookie', () => {
    const setItem = browser('es_CL', 'ap_locale=pt_BR');
    expect(readStoredLocale()).toBe('es_CL');
    storeLocale('pt_BR');
    expect(setItem).toHaveBeenCalledWith('ap:locale', 'pt_BR');
    expect(document.cookie).toContain('ap_locale=pt_BR; Path=/;');
    expect(document.cookie).toContain('SameSite=Lax; Secure');
  });

  it.each(['fr_CA', 'pt_PT', 'invalid!'])('uses en-GB for obsolete or malformed stored choice %s', (saved) => {
    browser(saved, 'ap_locale=es_CL');
    expect(readStoredLocale()).toBe(FALLBACK_LOCALE);
  });

  it('uses the exact cookie when storage is unavailable', () => {
    browser(null, 'unrelated=one; ap_locale=pt_BR');
    Object.defineProperty(window, 'localStorage', { get: () => { throw new Error('denied'); } });
    expect(readStoredLocale()).toBe('pt_BR');
  });

  it('does not treat the valid prefix of a malformed cookie as a preference', () => {
    browser(null, 'ap_locale=es_CL!');
    expect(readStoredLocale()).toBe(FALLBACK_LOCALE);
  });
});

describe('loading a language', () => {
  it('loads each language on demand, and English for a code it does not know', async () => {
    const pt = await loadLocale('pt_BR');
    expect(pt.locale).toBe('pt_BR');
    expect(pt.m.tabs.main).toBeTruthy();
    const unknown = await loadLocale('xx_XX' as never);
    expect(unknown.locale).toBe(FALLBACK_LOCALE);
    expect(LOCALE_LIST.length).toBe(14);
  });

  it.each(['', 'es-CL', 'old', '__proto__', 'constructor', 'toString'])('falls back safely for a stale locale %j', async (invalid) => {
    expect(detectLocale({ saved: invalid, timeZone: invalid })).toEqual({ locale: FALLBACK_LOCALE, source: 'fallback' });
    expect((await loadLocale(invalid as never)).locale).toBe(FALLBACK_LOCALE);
    expect(localeSync(invalid as never, 'h23')).toBe(localeSync(FALLBACK_LOCALE, 'h23'));
  });

  it('builds the same messages again in 12 or 24 hours without loading them again', async () => {
    const es = await loadLocale('es_CL', { hourCycle: 'h23' });
    const at = new Date(2026, 10, 8, 15, 5);
    expect(es.fmt.time(at)).toMatch(/15:05/);
    const twelve = es.rebuild({ hourCycle: 'h12' });
    expect(twelve.fmt.time(at)).toMatch(/3:05/);
    expect(twelve.locale).toBe('es_CL');
  });
});
