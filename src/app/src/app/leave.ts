import { useEffect } from 'react';
import { t } from '../i18n/index.ts';
import { unresolvedOps } from './ops.ts';
import { getState } from './store.ts';
import { closeDialog, closeEditor } from './ui.ts';

/**
 * Not losing changes by leaving (APP_CIERRE). While an edit with unsaved changes or a confirmation
 * is open, or a change waits for the server's confirmation:
 *  · closing or reloading the page asks first (the browser's own warning, where it allows it);
 *  · «back» (the button of the phone or of the browser) asks before discarding the dialog, instead
 *    of leaving the app — the navigation inside the app.
 * The warning goes away as soon as the edit is saved or discarded, the confirmation answered, or
 * the change confirmed.
 */

/**
 * edit: an editor or dialog with changes · confirm: an open confirmation · draft: text kept in memory
 * that is not saved yet (a note): moving around the app keeps it, only closing the page loses it
 */
export type HoldKind = 'edit' | 'confirm' | 'draft';

const holds = new Map<number, HoldKind>();
let seq = 0;
/** A step of the history added while something holds («back» comes back to it) */
let pushed = false;
let ignorePops = 0;

/** Holds that «back» asks about (a draft stays in memory: going back inside the app keeps it) */
const navHolds = (): number => [...holds.values()].filter((k) => k !== 'draft').length;

function sync(): void {
  if (navHolds() && !pushed) {
    history.pushState({ apHold: true }, '');
    pushed = true;
  } else if (!navHolds() && pushed) {
    pushed = false;
    // The step added is taken back quietly (the dialog closed by itself)
    if ((history.state as { apHold?: boolean } | null)?.apHold) {
      ignorePops++;
      history.back();
    }
  }
}

/** Something that would be lost by leaving; returns how to release it */
export function holdLeave(kind: HoldKind): () => void {
  const id = ++seq;
  holds.set(id, kind);
  sync();
  return () => {
    holds.delete(id);
    sync();
  };
}

/** Holds while `active` (an edit with changes, an open confirmation…) */
export function useHoldLeave(active: boolean, kind: HoldKind = 'edit'): void {
  useEffect(() => (active ? holdLeave(kind) : undefined), [active, kind]);
}

/** What leaving now would lose: an unsaved edit, an open confirmation, or a change not confirmed yet */
export function leaveRisk(): 'edit' | 'confirm' | 'wait' | null {
  const kinds = [...holds.values()];
  if (kinds.includes('edit') || kinds.includes('draft')) return 'edit';
  if (kinds.includes('confirm')) return 'confirm';
  const s = getState();
  // v0.8.3: changes saved offline survive a reload, except when this browser keeps nothing (memory only)
  if (s.offline.storage === 'memory' && s.offline.pending > 0) return 'edit';
  if (Object.keys(s.busy).length > 0 || s.working || unresolvedOps() > 0) return 'wait';
  return null;
}

/**
 * Dialogs that ask their own question when «back» is pressed (AP2_SUBIDA_SALIR: the create/update
 * flows of a plan ask inside the dialog, with the same question as their close button). The newest
 * one answers first; true means it took the gesture (the page stays, the dialog asks).
 */
const backHandlers: Array<() => boolean> = [];

export function registerBackHandler(handler: () => boolean): () => void {
  backHandlers.push(handler);
  return () => {
    const i = backHandlers.lastIndexOf(handler);
    if (i >= 0) backHandlers.splice(i, 1);
  };
}

let installed = false;

export function installLeaveGuard(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('beforeunload', (e) => {
    if (!leaveRisk()) return;
    e.preventDefault();
    // Older browsers show their warning only with a value (the text itself is not shown)
    e.returnValue = '';
  });
  window.addEventListener('popstate', () => {
    if (ignorePops > 0) {
      ignorePops--;
      return;
    }
    if (!pushed) return;
    pushed = false;
    const own = backHandlers[backHandlers.length - 1];
    if (own?.()) {
      history.pushState({ apHold: true }, '');
      pushed = true;
      return;
    }
    const risk = navHolds() ? leaveRisk() : null;
    if (!risk) return;
    const m = t();
    // Back while a dialog holds: discard it (asked first), or stay where it was
    if (window.confirm(risk === 'wait' ? m.leave.waiting : risk === 'confirm' ? m.leave.confirming : m.leave.unsaved)) {
      for (const [id, kind] of holds) if (kind !== 'draft') holds.delete(id);
      closeEditor();
      closeDialog();
    } else {
      history.pushState({ apHold: true }, '');
      pushed = true;
    }
  });
}
