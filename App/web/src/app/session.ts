import { loadPendingProgress, replayPendingProgress } from './offlineProgress.ts';
import { DAY_MS, UI_TIMING } from '@plan/config';
import { isUidLike, type SessionUser } from '@plan/core';
import { setLocale, t } from '../i18n/index.ts';
import { continueSetup } from './setup.ts';
import { adoptAccountPrefs } from './account.ts';
import { loadAdmin } from './admin.ts';
import { api, ApiError, setAckTimes, setUnauthorizedHandler } from './api.ts';
import { startConnectionMonitor } from './connection.ts';
import { installLeaveGuard } from './leave.ts';
import { setOpTimes } from './http.ts';
import { setAppliedHandler } from './ops.ts';
import { authorizeOfflineAccount, clearExpiredOfflineSnapshots, clearOfflineSnapshots, offlineAccount, onOfflineAccountChanged, readOfflineSnapshot, signedOutLocally } from './offline.ts';
import { warnStorage } from './files.ts';
import { applySnapshot, planOf, rememberPlan } from './plan.ts';
import { applyTextSize, applyTheme, loadDevice, watchSystemTheme, watchTextSize } from './prefs.ts';
import { refreshPushState, startLocalReminders } from './push.ts';
import { checkSiteVersion, purgeUserCaches } from './pwa.ts';
import { getState, initialState, update } from './store.ts';
import { checkNow, reloadSnapshot, startSync, stopSync } from './sync.ts';
import { errorText, openDialog, showOnDiagram, showSnack } from './ui.ts';

/**
 * Start-up and session.
 *  1. The server's settings (confirmation times, synchronization, limits).
 *  2. The session: without one → the sign-in screen (with the request for an account).
 *  3. The administrator gets the administration; a person gets their plan, and the client starts
 *     asking for changes.
 *  4. The language and the preferences of the account win over the ones of this browser.
 */

/** Small delay after the minute changes (so «now» is already the new minute) */
const TICK_SLACK_MS = 50;

export function startClock(): void {
  const tick = () => update({ nowMs: Date.now() });
  const schedule = () => {
    window.setTimeout(
      () => {
        tick();
        schedule();
      },
      60_000 - (Date.now() % 60_000) + TICK_SLACK_MS,
    );
  };
  schedule();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tick();
  });
}

export async function loadConfig(): Promise<void> {
  try {
    const config = await api.config();
    setAckTimes(config.ackMinorMs, config.ackMajorMs);
    if (config.ops) setOpTimes(config.ops.pollMs, config.ops.pollWindowMs);
    update({ config });
  } catch {
    /* defaults from shared/config */
  }
}

/** How often a device reminds a person that their personal data is incomplete (it may stay so) */
const PROFILE_NUDGE_EVERY_MS = 30 * DAY_MS;
const PROFILE_NUDGE_KEY = 'ap:profile-nudge:';

/**
 * Personal data is optional (the administrator may create accounts with only a username and a
 * password): a quiet reminder now and then, never a form that blocks the app.
 */
function nudgeProfile(uid: string): void {
  try {
    const last = Number(localStorage.getItem(PROFILE_NUDGE_KEY + uid) ?? 0);
    if (Date.now() - last < PROFILE_NUDGE_EVERY_MS) return;
    localStorage.setItem(PROFILE_NUDGE_KEY + uid, String(Date.now()));
  } catch {
    // Without storage the reminder simply shows (it never blocks anything)
  }
  showSnack(t().profile.incomplete, { label: t().profile.completeAction, run: () => openDialog({ kind: 'profile', required: false }) });
}

// Expiry cleanup runs asynchronously from the HTTP callback. Await it before a new
// login writes a fresh snapshot, so an old cleanup cannot erase the new account's cache.
let expiredCacheCleanup: Promise<void> = Promise.resolve();

// A late logout response clears the session cookie. Never begin another login before
// that response (and account-local cleanup) has settled.
let logoutInFlight: Promise<void> | null = null;

function clearExpiredCache(): void {
  expiredCacheCleanup = expiredCacheCleanup.then(clearExpiredOfflineSnapshots);
}

async function startSession(user: SessionUser): Promise<void> {
  await expiredCacheCleanup;
  if (offlineAccount() !== user.uid) {
    authorizeOfflineAccount(user.uid);
    update({ ...initialState(), boot: getState().boot, config: getState().config });
  }
  update({ session: user, device: loadDevice(user.uid) });
  adoptAccountPrefs(user);
  if (user.locale) await setLocale(user.locale);
  else openDialog({ kind: 'language', first: true });
  // A first step left halfway (sizes, tutorial) comes back
  continueSetup();
  if (user.role === 'admin') {
    await loadAdmin();
    return;
  }
  const snapshot = await api.plan();
  if (getState().session?.uid !== user.uid || !applySnapshot(snapshot)) throw new Error("The server returned an unreadable plan");
  update({ conn: 'live' });
  rememberPlan();
  replayPendingProgress(snapshot);
  startSync();
  // The tutorial waits for the plan to be on the screen (it points at its parts)
  continueSetup();
  if (user.profileIncomplete) nudgeProfile(user.uid);
  warnStorage();
}

export async function boot(): Promise<void> {
  applyTheme(getState().prefs.theme);
  watchSystemTheme(() => getState().prefs.theme);
  applyTextSize(getState().prefs);
  watchTextSize(() => getState().prefs);
  startClock();
  startConnectionMonitor(() => {
    if (getState().session === null && getState().conn === 'offline' && !signedOutLocally()) void retryStart();
  });
  onOfflineAccountChanged(() => {
    const uid = getState().session?.uid;
    if (!uid || offlineAccount() === uid) return;
    stopSync();
    update({ ...initialState(), boot: 'ready', session: null, conn: 'live', config: getState().config });
  });
  installLeaveGuard();
  // A change made whose answer was lost: what the screen shows is brought up to date
  setAppliedHandler(() => {
    if (getState().session?.role !== 'user') return;
    void checkNow().then(() => (getState().meta ? undefined : reloadSnapshot())).catch(() => undefined);
  });
  startLocalReminders();
  setUnauthorizedHandler(() => {
    if (getState().session) {
      stopSync();
      authorizeOfflineAccount(null);
      clearExpiredCache();
      update({ ...initialState(), boot: 'ready', session: null, config: getState().config, prefs: getState().prefs });
      showSnack(t().session.expired, undefined, 'error');
    }
  });
  try {
    const local = readOfflineSnapshot();
    void loadConfig();
    if (signedOutLocally()) update({ session: null, conn: 'live' });
    else {
      try {
        const me = await api.me(true);
        await startSession(me.user);
      } catch (error) {
        if (!(await startFromCache(local, error))) startFailed(error);
      }
    }
  } catch (e) {
    startFailed(e);
  } finally {
    update({ boot: 'ready' });
  }
  try {
    openFromUrl();
  } catch {
    /* a broken link: ignored */
  }
  void refreshPushState().catch(() => undefined);
  void checkSiteVersion();
}

/**
 * The session could not start. Not signed in (401): the sign-in screen. Anything else (no
 * connection, a server that answers something unexpected, an older version of the site kept by
 * the browser): the screen to try again, and the site checks whether it is out of date.
 */
async function startFromCache(local: ReturnType<typeof readOfflineSnapshot>, error: unknown): Promise<boolean> {
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return false;
  const saved = await local;
  if (!saved || offlineAccount() !== saved.user.uid || !applySnapshot(saved.plan)) return false;
  if (saved.user.locale) await setLocale(saved.user.locale).catch(() => undefined);
  update({ session: saved.user, prefs: saved.prefs, device: saved.device, conn: 'offline', offlineSavedAt: saved.savedAt, connNotice: 'lost' });
  applyTheme(saved.prefs.theme);
  applyTextSize(saved.prefs);
  await loadPendingProgress();
  startSync();
  return true;
}

function startFailed(e: unknown): void {
  stopSync();
  if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
    authorizeOfflineAccount(null);
    clearExpiredCache();
    update({ ...initialState(), boot: getState().boot, config: getState().config, session: null, conn: 'live' });
    return;
  }
  console.warn('[plan] The session could not start', e);
  update({ session: null, conn: 'offline' });
  if (e instanceof ApiError && e.status === 404) void checkSiteVersion();
}

/** «/?step=<uid>» (from a notification) or «/?view=calendar» (shortcut of the app) */
function openFromUrl(): void {
  const params = new URLSearchParams(location.search);
  const step = params.get('step');
  const view = params.get('view');
  if (view === 'calendar' || view === 'board') update((s) => ({ device: { ...s.device, view } }));
  if (step && isUidLike(step)) {
    const key = planOf(getState())?.uidToId[step];
    if (key) setTimeout(() => showOnDiagram(key), UI_TIMING.focusDelayMs);
  }
  if (location.search) history.replaceState(null, '', '/');
}

export async function login(username: string, password: string): Promise<void> {
  if (logoutInFlight) await logoutInFlight;
  const r = await api.login(username, password);
  update({ snack: null });
  await startSession(r.user);
  void refreshPushState();
}

/** A request for an account: the administrator approves it from the administration */
export async function register(fields: Record<string, string>): Promise<void> {
  await api.register(fields);
}

export function logout(): Promise<void> {
  if (logoutInFlight) return logoutInFlight;
  const finish = async (): Promise<void> => {
    try {
      // The HttpOnly cookie can only be removed by the server's Clear-Cookie response.
      // Do not claim success, erase offline data, or show the sign-in screen if that
      // request was rejected (e.g. by the origin/CSRF guard or by a reverse proxy).
      await api.logout();
    } catch (error) {
      // An explicitly expired session is already signed out; other errors are not.
      if (!(error instanceof ApiError && error.status === 401)) {
        showSnack(errorText(error), undefined, 'error');
        return;
      }
    }
    const uid = getState().session?.uid;
    stopSync();
    authorizeOfflineAccount(null);
    update({ ...initialState(), boot: 'ready', session: null, config: getState().config, conn: 'live' });
    await Promise.allSettled([purgeUserCaches(), clearOfflineSnapshots(uid)]);
    showSnack(t().session.loggedOut);
  };
  logoutInFlight = finish().finally(() => { logoutInFlight = null; });
  return logoutInFlight;
}

/** Without connection at start: try again */
export async function retryStart(): Promise<void> {
  update({ conn: 'checking' });
  try {
    await loadConfig();
    const me = await api.me();
    await startSession(me.user);
  } catch (e) {
    startFailed(e);
  }
}
