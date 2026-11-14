import { describe, expect, it } from 'vitest';
import type { LocaleCode } from '@plan/config';
import { activityLabel } from '../src/lib/activity.ts';
import { ASSISTANT_SUGGESTIONS, selectAssistantSuggestion } from '../src/views/dialogs/assistantSuggestions.ts';
import type { Messages } from '@plan/i18n';

describe('Assistant placeholder suggestions must never disappear or escape their locale', () => {
  const locales = Object.keys(ASSISTANT_SUGGESTIONS) as LocaleCode[];
  for (const locale of locales) {
    for (const mode of ['create', 'update'] as const) {
      it(`${locale}/${mode}: every position, including the final one, is reachable`, () => {
        const entries = ASSISTANT_SUGGESTIONS[locale][mode];
        expect(entries.length).toBeGreaterThan(0);
        for (let i = 0; i < entries.length; i++) {
          const chosen = selectAssistantSuggestion(locale, mode, () => (i + 0.5) / entries.length);
          expect(chosen).toBe(entries[i]);
          expect(chosen.trim()).toBeTruthy();
        }
      });
      it(`${locale}/${mode}: clamps malformed random values`, () => {
        const entries = ASSISTANT_SUGGESTIONS[locale][mode];
        for (const value of [-1, -0.01, Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]) {
          expect(selectAssistantSuggestion(locale, mode, () => value)).toBe(entries[0]);
        }
        expect(selectAssistantSuggestion(locale, mode, () => 1)).toBe(entries.at(-1));
        expect(selectAssistantSuggestion(locale, mode, () => 2)).toBe(entries.at(-1));
      });
    }
  }
});

describe('Audit event labels provide future-compatible fallbacks', () => {
  const messages = { activity: { actions: { login: 'Signed in' }, step: 'Step activity' } } as unknown as Messages;
  it('renders translated known audit events', () => expect(activityLabel(messages, 'login')).toBe('Signed in'));
  it('maps future step events to localized generic step text', () => expect(activityLabel(messages, 'step-new-operation')).toBe('Step activity'));
  it('keeps unknown events verbatim so admins can still diagnose them', () => expect(activityLabel(messages, 'custom-future-action')).toBe('custom-future-action'));
});
