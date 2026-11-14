import { LOCALES } from '@plan/config';
import { localeSync } from '@plan/i18n/all';
import { DOC_SUGGESTIONS_PER_FLOW, pickSuggestion } from '@plan/i18n/messages/areas/docx';
import { describe, expect, it } from 'vitest';

/**
 * AP2_DOC_SUGERENCIAS: per language, 20 suggestions to create a plan and 20 to modify one; a pure random
 * picker with an injectable source. The suggestion is only a placeholder of the empty field (the UI shows
 * it): it never enters the draft, the Word (test/docs.test.ts) or the YAML.
 */

describe('suggestions of the request field (AP2_DOC_SUGERENCIAS)', () => {
  it.each(LOCALES.map((l) => l.code))('%s has 20 different suggestions for each flow', (code) => {
    const s = localeSync(code).m.areas.docx.suggestions;
    for (const flow of [s.create, s.update]) {
      expect(flow).toHaveLength(DOC_SUGGESTIONS_PER_FLOW);
      expect(new Set(flow).size).toBe(DOC_SUGGESTIONS_PER_FLOW);
      for (const text of flow) {
        expect(text.trim().length).toBeGreaterThan(20);
        expect(text.length).toBeLessThan(200);
      }
    }
    expect(s.create.filter((x) => s.update.includes(x))).toEqual([]);
  });

  it('en-GB has its own suggestions, not the American ones', () => {
    const gb = localeSync('en_GB').m.areas.docx.suggestions;
    const us = localeSync('en_US').m.areas.docx.suggestions;
    expect(gb.create.filter((x, i) => x !== us.create[i]).length).toBeGreaterThan(5);
    expect(gb.update.filter((x, i) => x !== us.update[i]).length).toBeGreaterThan(5);
  });

  it('the picker is pure: the injected source decides, every value of [0, 1) maps inside the list, edges included', () => {
    const list = ['a', 'b', 'c', 'd'];
    expect(pickSuggestion(list, () => 0)).toBe('a');
    expect(pickSuggestion(list, () => 0.2499)).toBe('a');
    expect(pickSuggestion(list, () => 0.25)).toBe('b');
    expect(pickSuggestion(list, () => 0.999999)).toBe('d');
    // A source out of its range never gives undefined
    expect(pickSuggestion(list, () => 1)).toBe('d');
    expect(pickSuggestion(list, () => -0.5)).toBe('a');
    expect(pickSuggestion(list, () => Number.NaN)).toBe('a');
    expect(pickSuggestion([], () => 0.5)).toBe('');
    // Every suggestion can be chosen, and the default source is random
    const seen = new Set(Array.from({ length: 20 }, (_, i) => pickSuggestion(localeSync('es_CL').m.areas.docx.suggestions.create, () => i / 20)));
    expect(seen.size).toBe(20);
    const random = localeSync('pt_BR').m.areas.docx.suggestions.update;
    expect(random).toContain(pickSuggestion(random));
  });
});
