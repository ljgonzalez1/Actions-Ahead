import { LOCALES } from '@plan/config';
import { assistantSuggestions } from '@plan/i18n';
import { describe, expect, it } from 'vitest';
import { ASSISTANT_SUGGESTIONS, selectAssistantSuggestion } from '../src/views/dialogs/assistantSuggestions.ts';

/** AP2_DOC_SUGERENCIAS: suggestions are labels, not edits or the generated Word's source. */
describe('assistant request examples', () => {
  it.each(LOCALES.map((l) => l.code))('%s has 20 creation and 20 modification placeholders', (locale) => {
    for (const mode of ['create', 'update'] as const) {
      const list = ASSISTANT_SUGGESTIONS[locale][mode];
      expect(list).toHaveLength(20);
      expect(new Set(list).size).toBe(20);
      expect(list.every((value) => value.trim().length > 12)).toBe(true);
      expect(selectAssistantSuggestion(locale, mode, () => 0)).toBe(list[0]);
      expect(selectAssistantSuggestion(locale, mode, () => 0.999999)).toBe(list[19]);
    }
    expect(creation.some((example) => update.includes(example))).toBe(false);
  });
  it('returns only the displayed placeholder and never a request value', () => {
    const placeholder = selectAssistantSuggestion('es_CL', 'create', () => 0.1);
    expect(ASSISTANT_SUGGESTIONS.es_CL.create).toContain(placeholder);
    expect(placeholder.length).toBeGreaterThan(0);
  });
});
