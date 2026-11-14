import { LOCALES } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { localeSync } from '../src/all.ts';
import { LOADERS } from '../src/index.ts';
import { makeFmt, formatReminderWhen } from '../src/format.ts';
import { fillMissingMessages, polish } from '../src/build.ts';

/** Every path of a messages object with what is found there (arrays keep their length) */
function shape(value: unknown, path = '', out = new Map<string, string>()): Map<string, string> {
  if (Array.isArray(value)) {
    out.set(path, `array:${value.length}`);
    value.forEach((v, i) => shape(v, `${path}[${i}]`, out));
  } else if (typeof value === 'function') out.set(path, 'function');
  else if (value !== null && typeof value === 'object') {
    out.set(path, 'object');
    for (const [k, v] of Object.entries(value)) shape(v, `${path}.${k}`, out);
  } else out.set(path, typeof value);
  return out;
}

/** Plausible values for every placeholder a sentence may use */
const NUMBERS = new Set(['n', 'd', 'm', 'days', 'minutes', 'count', 'max', 'min', 'total', 'done', 'pct', 'bytes', 'used', 'quota', 'w', 'h', 'line', 'col', 'lines', 'steps', 'more', 'skipped', 'attempt', 'offsetH', 'retryMs', 'depth', 'part', 'parts', 'files', 'active', 'archived']);
const DATES = new Set(['date', 'from', 'to', 'until', 'earliest', 'limit', 'deadline', 'notBefore', 'due', 'ready', 'refDate']);
/** Sentences whose «from» and «to» are counts, not dates */
const COUNTED = new Set(['.changes.series-changed']);
const sample = (path: string): Record<string, string | number> =>
  new Proxy<Record<string, string | number>>(
    {},
    {
      get: (_t, key) => {
        const k = String(key);
        if (NUMBERS.has(k) || (COUNTED.has(path) && (k === 'from' || k === 'to'))) return 3;
        if (DATES.has(k)) return '2026-03-15T10:30';
        return `«${k}»`;
      },
    },
  );

/** Calls every sentence function and returns what went wrong */
function callAll(value: unknown, path: string, problems: string[]): void {
  if (typeof value === 'function') {
    if (path.endsWith('.fieldName')) return;
    try {
      const out: unknown = (value as (p: unknown) => unknown)(sample(path));
      if (typeof out !== 'string' || out.trim() === '' || /undefined|\[object |NaN/.test(out)) problems.push(`${path} → ${String(out)}`);
    } catch (e) {
      problems.push(`${path} threw ${(e as Error).message}`);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) callAll(v, `${path}.${k}`, problems);
  }
}

const base = shape(localeSync('en_GB').m);

describe('messages files', () => {
  it.each(LOCALES.map((l) => l.code))('%s has exactly the keys of en_GB', (code) => {
    const s = shape(localeSync(code).m);
    const missing = [...base].filter(([k, v]) => s.get(k) !== v).map(([k]) => k);
    const extra = [...s.keys()].filter((k) => !base.has(k));
    expect(missing).toEqual([]);
    expect(extra).toEqual([]);
  });

  it.each(LOCALES.map((l) => l.code))('%s builds every sentence', (code) => {
    const problems: string[] = [];
    callAll(localeSync(code).m, '', problems);
    expect(problems).toEqual([]);
  });

  it.each(LOCALES.map((l) => l.code))('%s names fields in its own words', (code) => {
    const { m } = localeSync(code);
    expect(m.fieldName('deadline')).not.toBe('');
    expect(m.fieldName('not-a-field')).toBe('not-a-field');
  });

  it('removes the doubled period left by times that end in «a.m.»', () => {
    expect(polish('It ends at 10:00 a.m..')).toBe('It ends at 10:00 a.m.');
    expect(polish('Wait…')).toBe('Wait…');
    expect(polish('More...')).toBe('More...');
    expect(localeSync('en_GB').m.sheet.doneAt({ date: '2026-03-15T10:30' }).endsWith('..')).toBe(false);
  });

  it.each(LOCALES.filter((locale) => locale.language !== 'en').map((locale) => locale.code))('%s localizes authentication and access errors', (code) => {
    const keys = ['unauthorized', 'forbidden', 'login-failed', 'share-gone'] as const;
    const english = localeSync('en_GB').m.errors;
    const localized = localeSync(code).m.errors;
    for (const key of keys) {
      expect(localized[key]({}).trim()).not.toBe('');
      expect(localized[key]({})).not.toBe(english[key]({}));
    }
  });
});

/** APP_IDIOMAS: the entries of the selector, and APP_RELOJ: 12 or 24 hours whatever the language */
describe('languages and clock', () => {
  it('offers the primary languages without region and keeps all additional translations accessible', async () => {
    const { LANGUAGE_CHOICES, FALLBACK_LOCALE, LOCALES: supported, localeLabel } = await import('@plan/config');
    expect(LANGUAGE_CHOICES.map((choice) => [choice.name, choice.flag, choice.code])).toEqual([
      ['Español', 'ES', 'es_CL'],
      ['English', 'GB-ENG', 'en_GB'],
      ['Português', 'BR', 'pt_BR'],
      ['Français', 'FR', 'fr_CA'],
    ]);
    expect(FALLBACK_LOCALE).toBe('en_GB');
    expect(supported).toHaveLength(14);
    expect(supported.some(({ code }) => code === 'fr_CA')).toBe(true);
    expect(localeLabel('es_CL')).toEqual({ name: 'Español', flag: 'ES' });
    expect(localeLabel('pt_BR')).toEqual({ name: 'Português', flag: 'BR' });
  });

  it('formats times in 12 or 24 hours as the person wants, in any language', () => {
    const seven = new Date(2026, 0, 1, 19, 30);
    expect(localeSync('es_CL', 'h23').fmt.time(seven)).toBe('19:30');
    expect(localeSync('es_CL', 'h12').fmt.time(seven)).toMatch(/^0?7:30\s?p/);
    expect(localeSync('en_GB').fmt.time(seven)).toBe('19:30');
    expect(localeSync('en_GB', 'h12').fmt.time(seven)).toMatch(/^0?7:30\s?pm$/i);
    expect(localeSync('pt_BR', 'h12').fmt.dateTime(seven)).toMatch(/7:30/);
    // A rebuild keeps the language and changes only the hours
    const es = localeSync('es_CL');
    const es24 = es.rebuild({ hourCycle: 'h23' });
    expect(es24.locale).toBe('es_CL');
    expect(es24.m.sizes.title).toBe(es.m.sizes.title);
    expect(es24.fmt.hourCycle).toBe('h23');
  });

  it('uses regional grouping, plural selection and every interpolated value', () => {
    const indian = localeSync('en_IN');
    expect(indian.fmt.number(1_234_567)).toBe('12,34,567');
    expect(indian.fmt.plural(0, { zero: 'None', one: '# item', other: '# items' })).toBe('None');
    expect(indian.fmt.plural(1, { one: '# item', other: '# items' })).toBe('1 item');
    expect(indian.fmt.plural(100_000, { other: '# items' })).toBe('1,00,000 items');
    const locale = localeSync('es_CL');
    const error = locale.m.errors['invalid-body']({ field: 'estructura' });
    expect(error).toContain('estructura');
    expect(locale.m.errors['invalid-body']({})).not.toContain('estructura');
  });
});
