import { LOCALES } from '@plan/config';
import { expect, it } from 'vitest';
import { localeSync } from '../src/all.ts';
import { advancedEditorLabel, decisionMessages, groupMessages } from '../src/index.ts';

it.each(LOCALES)('provides the decision, group and editor controls in $bcp47', ({ code, language }) => {
  const decision = decisionMessages(code);
  const group = groupMessages(code);
  const { m } = localeSync(code);
  expect(m.intents['option-restored']({ option: 'A', title: 'B' })).toBe(decision.restoredMessage({ option: 'A', title: 'B' }));
  expect(m.issues['group-cycle']({ cycle: 'X → X' })).toContain('X → X');
  expect(group.parent.trim()).not.toBe('');
  expect(advancedEditorLabel(code).trim()).not.toBe('');
  if (language !== 'en') {
    expect(decision.confirm).not.toBe(decisionMessages('en_GB').confirm);
    expect(group.parent).not.toBe(groupMessages('en_GB').parent);
    expect(advancedEditorLabel(code)).not.toBe(advancedEditorLabel('en_GB'));
  }
});
