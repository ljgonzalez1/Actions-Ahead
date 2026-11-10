import { bindRequestAccount, invalidateAuthRequests } from './http.ts';
import { clearAssistantDrafts } from './assistantDrafts.ts';
import { clearNotes } from './notes.ts';
import { authorizeOfflineAccount, clearOfflineSnapshot, offlineAccount, signedOutLocally } from './offline.ts';
import { clearPushAccount } from './push.ts';
import { getState, initialState, update } from './store.ts';

/** Expiry removes readable data and leaves the account's pending commands sealed. */
export function hidePrivateSession(keepAuthorizationMarker = false): void {
  const state = getState();
  const uid = state.session?.uid ?? (signedOutLocally() ? null : offlineAccount());
  invalidateAuthRequests();
  bindRequestAccount(null);
  if (!keepAuthorizationMarker) authorizeOfflineAccount(null);
  if (uid) {
    clearAssistantDrafts(uid, false);
    void clearOfflineSnapshot(uid);
    void clearPushAccount(uid, false);
  }
  clearNotes();
  update({ ...initialState(), boot: 'ready', session: null, conn: 'live', config: state.config, prefs: state.prefs });
}
