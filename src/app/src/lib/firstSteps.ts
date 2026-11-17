import type { SetupStep } from '@plan/config';
import type { SessionUser } from '@plan/core';

/**
 * Which first step of an account opens now (REQ_SIGNUP_TEXT, REQ_SIGNUP_UI, REQ_TUTORIAL), decided
 * from the role of the session. REQ_ADMIN_NO_TUTORIAL: the administrator never gets any of them
 * (nor the first language dialog), whatever the preferences kept in the account or in this
 * browser say: on the first access, after a reload or when the role of the session changes.
 */

/** The first step to open now for this session, or null */
export function firstStepFor(session: Pick<SessionUser, 'role'> | null | undefined, setup: SetupStep | null, hasPlan: boolean): 'sizes' | 'tutorial' | null {
  if (!session || session.role !== 'user') return null;
  if (setup === 'sizes') return 'sizes';
  // The tutorial shows the app of a plan: it waits until the plan is on the screen
  if (setup === 'tutorial' && hasPlan) return 'tutorial';
  return null;
}

/** The language is asked first only to a person whose account has none (never to the administrator) */
export const asksLanguageFirst = (session: Pick<SessionUser, 'role' | 'locale'>): boolean => session.role === 'user' && !session.locale;
