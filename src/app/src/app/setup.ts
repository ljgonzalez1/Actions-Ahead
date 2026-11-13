import { firstStepFor } from '../lib/firstSteps.ts';
import { getState } from './store.ts';
import { setPrefs } from './account.ts';
import { openDialog } from './ui.ts';

/**
 * The first steps of a new account (SETUP_STEPS), after its language: the sizes of the text and of
 * the interface with previews (REQ_SIGNUP_TEXT, REQ_SIGNUP_UI), then the tutorial (REQ_TUTORIAL). The
 * step still to do is kept in the account, so closing the app halfway brings it back next time.
 * REQ_ADMIN_NO_TUTORIAL: the administrator never gets any of them (lib/firstSteps.ts).
 */

/** Opens the next first step, if one is left and nothing else is on the screen */
export function continueSetup(): void {
  const s = getState();
  if (!s.session || s.dialog) return;
  const step = firstStepFor(s.session, s.prefs.setup, !!s.data);
  if (step === 'sizes') openDialog({ kind: 'sizes', first: true });
  else if (step === 'tutorial') openDialog({ kind: 'tutorial', first: true });
}

/** The sizes are chosen (or left as they are): on to the tutorial, which only plans have */
export function finishSizes(): void {
  const user = getState().session;
  setPrefs({ setup: user?.role === 'user' ? 'tutorial' : 'done' });
}

/** The tutorial was seen to the end, or left: it does not open by itself again */
export function finishTutorial(): void {
  setPrefs({ setup: 'done' });
}

export { asksLanguageFirst, firstStepFor } from '../lib/firstSteps.ts';
