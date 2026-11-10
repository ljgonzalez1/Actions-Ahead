import { LOCALES } from '@plan/config';
import { assistantSuggestions } from '@plan/i18n';
import { describe, expect, it } from 'vitest';

describe('assistant request examples', () => {
  it.each(LOCALES)('ships twenty distinct examples per operation in $bcp47', ({ code }) => {
    const creation = assistantSuggestions(code, 'create');
    const update = assistantSuggestions(code, 'update');
    for (const collection of [creation, update]) {
      expect(collection).toHaveLength(20);
      expect(collection.every((example) => example.trim().length > 10)).toBe(true);
      expect(new Set(collection).size).toBe(collection.length);
    }
    expect(creation.some((example) => update.includes(example))).toBe(false);
  });

  it('falls back to British English for a missing catalogue', () => {
    expect(assistantSuggestions('fr-CA', 'update')).toEqual(assistantSuggestions('en_GB', 'update'));
  });
});
