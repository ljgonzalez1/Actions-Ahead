import { runAuthChange } from './authChanges.ts';
import { clearAssistantDrafts, syncAssistantDrafts } from './assistantDrafts.ts';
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
import { clearNotes } from './notes.ts';
import { authRequestGeneration, bindRequestAccount, invalidateAuthRequests, setOpTimes } from './http.ts';
import { setAppliedHandler } from './ops.ts';
import { authorizeOfflineAccount, clearOfflineCommands, clearOfflineSnapshot, offlineAccount, onOfflineAccountChanged, readOfflineSnapshot, signedOutLocally, type OfflineCacheProblem } from './offline.ts';
import { warnStorage } from './files.ts';
import { applySnapshot, planOf, rememberPlan } from './plan.ts';
import { hidePrivateSession } from './privateSession.ts';
import { applyTextSize, applyTheme, loadDevice, watchSystemTheme, watchTextSize } from './prefs.ts';
import { clearPushAccount, refreshPushState, startLocalReminders } from './push.ts';
import { checkSiteVersion, purgeUserCaches } from './pwa.ts';
import { getState, initialState, update } from './store.ts';
import { checkNow, reloadSnapshot, startSync, stopSync } from './sync.ts';
import { openDialog, setTab, showOnDiagram, showSnack } from './ui.ts';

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

async function startSession(user: SessionUser, newLogin = false): Promise<void> {
  const before = getState().session?.uid ?? offlineAccount();
  if (before !== user.uid) {
    if (before && !signedOutLocally()) {
      clearAssistantDrafts(before, false);
      void clearOfflineSnapshot(before);
      void clearPushAccount(before, false);
    }
    clearNotes();
    update({ ...initialState(), boot: getState().boot, config: getState().config });
  }
  authorizeOfflineAccount(user.uid);
  bindRequestAccount(user.uid);
  const generation = authRequestGeneration();
  const device = loadDevice(user.uid);
  update({ session: user, device });
  adoptAccountPrefs(user);
  if (user.locale) await setLocale(user.locale).catch(() => undefined);
  if (generation !== authRequestGeneration()) return;
  if (user.role === 'admin') {
    await loadAdmin();
    return;
  }
  const snapshot = await api.plan();
  if (generation !== authRequestGeneration() || getState().session?.uid !== user.uid) return;
  if (!applySnapshot(snapshot)) throw new Error('The server returned an unreadable plan');
  update({ conn: 'live', choosingTab: newLogin, offlineCacheProblem: null });
  rememberPlan();
  void loadPendingProgress();
  replayPendingProgress(snapshot);
  syncAssistantDrafts();
  startSync();
  if (!newLogin) finishUserStart(user);
  warnStorage();
}

function finishUserStart(user: SessionUser): void {
  if (!user.locale) openDialog({ kind: 'language', first: true });
  else continueSetup();
  if (user.profileIncomplete) nudgeProfile(user.uid);
}

export function chooseStartingTab(uid: string | null): void {
  const { session, choosingTab, tabs } = getState();
  if (!choosingTab || session?.role !== 'user' || (uid && !tabs.some((tab) => tab.uid === uid))) return;
  setTab(uid);
  update({ choosingTab: false });
  finishUserStart(session);
  openFromUrl();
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
    hidePrivateSession(true);
  });
  installLeaveGuard();
  // A change made whose answer was lost: what the screen shows is brought up to date
  setAppliedHandler(() => {
    if (getState().session?.role !== 'user') return;
    void checkNow().then(() => (getState().meta ? undefined : reloadSnapshot())).catch(() => undefined);
  });
  startLocalReminders();
  setUnauthorizedHandler(() => {
    if (getState().session || (!signedOutLocally() && offlineAccount())) {
      stopSync();
      hidePrivateSession();
      showSnack(t().session.expired, undefined, 'error');
    }
  });
  try {
    void loadConfig();
    if (signedOutLocally()) update({ session: null, conn: 'live' });
    else await restoreSession();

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
async function restoreSession(): Promise<void> {
  const generation = authRequestGeneration();
  let verifiedUser: SessionUser | undefined;
  let cacheAllowed = true;
  const cached = readOfflineSnapshot().then(async (result): Promise<OfflineCacheProblem | null> => {
    if ('problem' in result) return result.problem;
    const saved = result.snapshot;
    const canOpen = () => cacheAllowed && generation === authRequestGeneration() &&
      getState().conn !== 'live' && offlineAccount() === saved.user.uid &&
      (!verifiedUser || (verifiedUser.uid === saved.user.uid && verifiedUser.role === 'user'));
    if (!canOpen()) return 'missing';
    if (saved.user.locale) await setLocale(saved.user.locale).catch(() => undefined);
    if (!canOpen()) return 'missing';
    if (!applySnapshot(saved.plan)) return 'unreadable';
    bindRequestAccount(saved.user.uid);
    const device = loadDevice(saved.user.uid, saved.plan.document.plan.uid);
    if (device.tab && !saved.plan.tabs.some((tab) => tab.uid === device.tab)) device.tab = null;
    update({ session: saved.user, prefs: { ...saved.prefs, tab: device.tab }, device, boot: 'ready', conn: 'offline', offlineSavedAt: saved.savedAt, connNotice: 'lost' });
    applyTheme(saved.prefs.theme);
    applyTextSize(saved.prefs);
    await loadPendingProgress();
    return null;
  }).catch((): OfflineCacheProblem => 'unreadable');
  try {
    const { user } = await api.me(true);
    if (generation !== authRequestGeneration()) return;
    verifiedUser = user;
    await startSession(user);
    cacheAllowed = false;
  } catch (error) {
    if (generation !== authRequestGeneration()) return;
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      cacheAllowed = false;
      startFailed(error);
    } else {
      const problem = await cached;
      if (generation !== authRequestGeneration()) return;
      if (problem === null) startSync();
      else startFailed(error, problem);
    }
  }
}

function startFailed(e: unknown, problem = getState().offlineCacheProblem): void {
  stopSync();
  if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
    hidePrivateSession();
    return;
  }
  console.warn('[plan] The session could not start', e);
  update({ session: null, conn: 'offline', offlineCacheProblem: problem });
  if (e instanceof ApiError && e.status === 404) void checkSiteVersion();
}

/** «/?step=<uid>» (from a notification) or «/?view=calendar» (shortcut of the app) */
function openFromUrl(): void {
  const params = new URLSearchParams(location.search);
  const { session, choosingTab } = getState();
  const step = params.get('step');
  const account = params.get('account');
  const planUid = params.get('plan');
  const view = params.get('view');
  if (choosingTab || (!session && step)) return;
  const plan = planOf(getState());
  const authorized = (!account || account === session?.uid) && (!planUid || planUid === plan?.uid);
  if (authorized && (view === 'calendar' || view === 'board')) update((s) => ({ device: { ...s.device, view } }));
  if (authorized && step && isUidLike(step)) {
    const key = plan?.uidToId[step];
    const generation = authRequestGeneration();
    if (key) setTimeout(() => {
      if (generation === authRequestGeneration() && planOf(getState())?.uid === plan?.uid) showOnDiagram(key);
    }, UI_TIMING.focusDelayMs);
  }
  if (location.search) history.replaceState(null, '', '/' + location.hash);
}

export function login(username: string, password: string): Promise<void> {
  return runAuthChange(async () => {
    invalidateAuthRequests();
    const r = await api.login(username, password);
    update({ snack: null });
    await startSession(r.user, true);
    void refreshPushState();
  });
}

/** A request for an account: the administrator approves it from the administration */
export async function register(fields: Record<string, string>): Promise<void> {
  await api.register(fields);
}

let signingOut: Promise<void> | undefined;
export function logout(): Promise<void> {
  if (signingOut) return signingOut;
  const uid = getState().session?.uid;
  invalidateAuthRequests();
  stopSync();
  bindRequestAccount(null);
  authorizeOfflineAccount(null);
  if (uid) clearAssistantDrafts(uid, true);
  clearNotes();
  update({ ...initialState(), boot: 'ready', signingOut: true, session: null, config: getState().config, conn: 'live' });
  signingOut = runAuthChange(async () => {
    authorizeOfflineAccount(null);
    await Promise.allSettled([api.logout(), purgeUserCaches(), ...(uid ? [clearOfflineSnapshot(uid), clearOfflineCommands(uid), clearPushAccount(uid)] : [])]);
  }).finally(() => {
    signingOut = undefined;
    update({ signingOut: false });
    showSnack(t().session.loggedOut);
  });
  return signingOut;
}

/** Without connection at start: try again */
export async function retryStart(): Promise<void> {
  if (getState().signingOut || signedOutLocally()) return;
  const generation = authRequestGeneration();
  update({ conn: 'checking' });
  try {
    await loadConfig();
    const me = await api.me();
    if (generation === authRequestGeneration()) await startSession(me.user);
  } catch (e) {
    if (generation === authRequestGeneration()) startFailed(e);
  }
}
