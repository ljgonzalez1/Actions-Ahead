import { LOCALES } from '@plan/config';
import { expect, it } from 'vitest';
import { v8Messages } from '../src/index.ts';

it.each(LOCALES)('localizes v8 recovery, offline notices and event statuses for $bcp47', ({ code, language }) => {
  const words = v8Messages(code);
  expect(Object.values(words.reset).every((value) => value.trim().length > 0)).toBe(true);
  const { cache, reasons, ...offline } = words.offline;
  const copy = [...Object.values(offline), ...Object.values(cache), ...Object.values(reasons)];
  expect(copy.every((value) => value.trim().length > 0)).toBe(true);
  expect(Object.keys(cache).sort()).toEqual(['missing', 'storage', 'unreadable']);
  expect(Object.keys(reasons).sort()).toEqual(['conflict', 'expired', 'incompatible', 'unconfirmed']);
  expect(Object.keys(words.events)).toHaveLength(8);
  if (language !== 'en') {
    const english = v8Messages('en_GB');
    expect(words.reset.title).not.toBe(english.reset.title);
    expect(words.offline.review).not.toBe(english.offline.review);
    expect(words.events.waiting).not.toBe(english.events.waiting);
  }
});
