import { SETUP_STEPS, type SetupStep } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { asksLanguageFirst, firstStepFor } from '../src/lib/firstSteps.ts';

/**
 * AP2_ADMIN_SIN_TUTORIAL: the administrator never gets the welcome steps (language, sizes,
 * tutorial), whatever its preferences say (first access, reload, a browser used before by a
 * person), while a person keeps their path.
 */

const admin = { role: 'admin' as const, locale: null };
const user = { role: 'user' as const, locale: null };

describe('first steps of a session', () => {
  it.each(SETUP_STEPS.map((s) => [s] as [SetupStep]))('the administrator gets nothing with «%s» kept, with or without a plan', (setup) => {
    expect(firstStepFor(admin, setup, false)).toBeNull();
    expect(firstStepFor(admin, setup, true)).toBeNull();
  });

  it('a person goes through sizes, then the tutorial once the plan is on the screen', () => {
    expect(firstStepFor(user, 'sizes', false)).toBe('sizes');
    expect(firstStepFor(user, 'sizes', true)).toBe('sizes');
    expect(firstStepFor(user, 'tutorial', false)).toBeNull();
    expect(firstStepFor(user, 'tutorial', true)).toBe('tutorial');
    expect(firstStepFor(user, 'done', true)).toBeNull();
    expect(firstStepFor(user, null, true)).toBeNull();
  });

  it('nothing opens without a session', () => {
    expect(firstStepFor(null, 'sizes', true)).toBeNull();
    expect(firstStepFor(undefined, 'tutorial', true)).toBeNull();
  });

  it('only a person without a language is asked for one first', () => {
    expect(asksLanguageFirst(user)).toBe(true);
    expect(asksLanguageFirst({ role: 'user', locale: 'es_CL' })).toBe(false);
    expect(asksLanguageFirst(admin)).toBe(false);
    expect(asksLanguageFirst({ role: 'admin', locale: 'pt_BR' })).toBe(false);
  });
});
