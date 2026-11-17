import { describe, expect, it } from 'vitest';
import {
  COUNTRY_LANGUAGE_LOCALE,
  COUNTRY_LOCALE,
  FALLBACK_LOCALE,
  LANGUAGE_CHOICES,
  LANGUAGE_DEFAULTS,
  LOCALES,
  LOCALE_LAYOUT_DEFAULTS,
  MORE_LOCALES,
  OTHER_LANGUAGES,
  TIMEZONE_LOCALE,
  TIMEZONE_PREFIX_LOCALE,
  localeLabel,
  localeLayout,
} from '../src/index.ts';

const codes = new Set<string>(LOCALES.map((l) => l.code));

describe('locales', () => {
  it('describe each locale consistently', () => {
    for (const l of LOCALES) {
      expect(l.code).toBe(`${l.language}_${l.country}`);
      expect(l.bcp47).toBe(`${l.language}-${l.country}`);
      expect([0, 1]).toContain(l.weekStart);
    }
    expect(codes.has(FALLBACK_LOCALE)).toBe(true);
  });

  it('only point to locales that exist', () => {
    const targets = [
      ...LANGUAGE_CHOICES.map((c) => c.code),
      ...Object.values(LANGUAGE_DEFAULTS),
      ...Object.values(COUNTRY_LOCALE),
      ...Object.values(COUNTRY_LANGUAGE_LOCALE),
      ...Object.values(TIMEZONE_LOCALE),
      ...TIMEZONE_PREFIX_LOCALE.map(([, code]) => code),
      OTHER_LANGUAGES.code,
    ];
    for (const t of targets) expect(codes.has(t), t).toBe(true);
  });

  it('offer every locale either as a choice or as «Other languages»', () => {
    expect(MORE_LOCALES).toEqual([]);
    expect(LANGUAGE_CHOICES.some((c) => c.code === FALLBACK_LOCALE)).toBe(false);
  });

  it('label the choices with their own name and flag, and the fallback as «Other languages»', () => {
    expect(localeLabel('es_CL')).toEqual({ name: 'Español', flag: 'ES' });
    expect(localeLabel('en_GB')).toEqual({ name: 'English', flag: 'GB' });
    expect(localeLabel(FALLBACK_LOCALE)).toEqual({ name: OTHER_LANGUAGES.name, flag: '' });
    expect(localeLabel('xx_YY' as never)).toEqual({ name: 'xx_YY', flag: '' });
  });

  it('fill the presentation adjustments with the shared defaults', () => {
    expect(localeLayout('en_US')).toEqual(LOCALE_LAYOUT_DEFAULTS);
    expect(localeLayout('fr_CA').labelScale).toBeLessThan(1);
    expect(localeLayout('fr_CA').letterSpacing).toBe(LOCALE_LAYOUT_DEFAULTS.letterSpacing);
  });

  it('write country keys in the expected shapes', () => {
    for (const k of Object.keys(COUNTRY_LOCALE)) expect(k).toMatch(/^[A-Z]{2}$/);
    for (const k of Object.keys(COUNTRY_LANGUAGE_LOCALE)) expect(k).toMatch(/^[A-Z]{2}:[a-z]{2}$/);
    for (const k of Object.keys(TIMEZONE_LOCALE)) expect(k).toMatch(/^[A-Z][A-Za-z_]+\/[A-Za-z_/]+$/);
  });
});
