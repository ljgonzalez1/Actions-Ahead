import { FALLBACK_LOCALE } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { browserSignals, deviceHourCycle, readStoredLocale, storeLocale } from '../src/browser.ts';
import { detectLocale, isLocale, parseAcceptLanguage } from '../src/detect.ts';
import { loadLocale, LOCALE_LIST } from '../src/index.ts';

/** REQ_LANGUAGES, REQ_CASES_EDGE: which language is shown first, and loading a language */

describe('the first language', () => {
  it('follows the saved choice, then the device, the IP country, the time zone, other hints, and American English', () => {
    expect(detectLocale({ saved: 'pt_BR', languages: ['es-CL'] })).toEqual({ locale: 'pt_BR', source: 'saved' });
    expect(detectLocale({ saved: 'pt_PT', languages: ['es-CL'] })).toEqual({ locale: 'es_CL', source: 'device' });
    expect(detectLocale({ saved: 'xx_XX', languages: ['es-CL'] })).toEqual({ locale: 'es_CL', source: 'device' });
    expect(detectLocale({ languages: ['de-DE'], country: 'AR' })).toEqual({ locale: 'es_CL', source: 'ip' });
    expect(detectLocale({ languages: ['de-DE'], timeZone: 'America/Santiago' })).toEqual({ locale: 'es_CL', source: 'timezone' });
    expect(detectLocale({ timeZone: 'America/Argentina/Salta' })).toEqual({ locale: 'es_CL', source: 'timezone' });
    expect(detectLocale({ languages: ['de'], extra: ['fr-FR'] })).toEqual({ locale: 'fr_CA', source: 'other' });
    expect(detectLocale({ languages: ['de', 'ja'], timeZone: 'Asia/Tokyo' })).toEqual({ locale: FALLBACK_LOCALE, source: 'fallback' });
    expect(detectLocale({})).toEqual({ locale: FALLBACK_LOCALE, source: 'fallback' });
    expect(FALLBACK_LOCALE).toBe('en_US');
  });

  it('maps every regional variant to the one locale of its language, British or American English by region', () => {
    expect(detectLocale({ languages: ['es_AR'] }).locale).toBe('es_CL');
    expect(detectLocale({ languages: ['es-ES'] }).locale).toBe('es_CL');
    expect(detectLocale({ languages: ['es-419'], country: 'MX' }).locale).toBe('es_CL');
    expect(detectLocale({ languages: ['fr'], country: 'CA' }).locale).toBe('fr_CA');
    expect(detectLocale({ languages: ['fr-FR'] }).locale).toBe('fr_CA');
    expect(detectLocale({ languages: ['pt-PT'] }).locale).toBe('pt_BR');
    expect(detectLocale({ languages: ['en-GB'] }).locale).toBe('en_GB');
    expect(detectLocale({ languages: ['en-AU'] }).locale).toBe('en_GB');
    expect(detectLocale({ languages: ['en-US'] }).locale).toBe('en_US');
    expect(detectLocale({ languages: ['en'], country: 'IN' }).locale).toBe('en_GB');
    expect(detectLocale({ languages: ['en'], country: 'CA' }).locale).toBe('en_US');
    expect(detectLocale({ languages: ['en'] }).locale).toBe('en_US');
    // A time zone of another language does not decide the region of this one
    expect(detectLocale({ languages: ['en'], timeZone: 'America/Santiago' }).locale).toBe('en_US');
    expect(detectLocale({ languages: ['en'], timeZone: 'Europe/London' }).locale).toBe('en_GB');
    expect(detectLocale({ languages: ['es'] }).locale).toBe('es_CL');
    expect(isLocale('es_CL')).toBe(true);
    expect(isLocale('es-CL')).toBe(false);
    expect(isLocale('es_ES')).toBe(false);
    expect(isLocale(42)).toBe(false);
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

describe('loading a language', () => {
  it('loads each language on demand, and American English for a code it does not know', async () => {
    const pt = await loadLocale('pt_BR');
    expect(pt.locale).toBe('pt_BR');
    expect(pt.m.tabs.main).toBeTruthy();
    const unknown = await loadLocale('xx_XX' as never);
    expect(unknown.locale).toBe(FALLBACK_LOCALE);
    expect(LOCALE_LIST.map((l) => l.code)).toEqual(['es_CL', 'en_GB', 'en_US', 'fr_CA', 'pt_BR']);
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
