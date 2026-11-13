import { getState } from './store.ts';
import { setPrefs } from './account.ts';
import { openDialog } from './ui.ts';

/**
 * The first steps of a new account (SETUP_STEPS), after its language: the sizes of the text and of
 * the interface with previews (APP_ALTA_TEXTO, APP_ALTA_UI), then the tutorial (APP_TUTORIAL). The
 * step still to do is kept in the account, so closing the app halfway brings it back next time.
 */

/** Opens the next first step, if one is left and nothing else is on the screen */
export function continueSetup(): void {
  const s = getState();
  if (s.session?.role !== 'user' || s.choosingTab || s.dialog) return;
  if (s.prefs.setup === 'sizes') openDialog({ kind: 'sizes', first: true });
  // The tutorial shows the app of a plan: it waits until the plan is on the screen
  else if (s.prefs.setup === 'tutorial' && s.session.role === 'user' && s.data) openDialog({ kind: 'tutorial', first: true });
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
