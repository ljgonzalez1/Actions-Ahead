import type { SessionUser } from '@plan/core';

/**
 * AP2_TABS_INICIO: telling a NEW sign-in from a reload. The store's session goes through three
 * values: `undefined` (not known yet, at start), `null` (signed out: the sign-in screen) and a user.
 *
 *   · a reload with a valid session, or opening the cached copy offline: undefined → user (never null):
 *     the device's last view is restored, no chooser;
 *   · a sign-in: null → user (the person saw the sign-in screen first, also after an expired session or
 *     after signing out): the tab chooser opens once.
 *
 * Pure (a tiny state machine); the shell feeds it every change of the session.
 */
export class FreshLoginWatcher {
  private signedOutSeen = false;
  private pending = false;
  private last: SessionUser | null | undefined = undefined;

  observe(session: SessionUser | null | undefined): void {
    if (session === this.last) return;
    const before = this.last;
    this.last = session;
    if (session === null) {
      this.signedOutSeen = true;
      this.pending = false;
      return;
    }
    if (session === undefined) return;
    // Another account signing in after this one (or the same one again): the same rule
    if (this.signedOutSeen && session.role === 'user' && before !== session) {
      this.pending = true;
      this.signedOutSeen = false;
    }
  }

  /** A new sign-in is waiting for its chooser */
  get waiting(): boolean {
    return this.pending;
  }

  /** The chooser was shown (or is not needed): it does not open again until the next sign-in */
  done(): void {
    this.pending = false;
  }
}
