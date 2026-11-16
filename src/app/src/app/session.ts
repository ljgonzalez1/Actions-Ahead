import { DAY_MS, OFFLINE_SYNC, UI_TIMING } from '@plan/config';
import { isUidLike, type PublicConfig, type SessionUser } from '@plan/core';
import { DEVICE_VIEWS } from '@plan/core/offline';
import { i18n, setLocale, t } from '../i18n/index.ts';
import { asksLanguageFirst, continueSetup } from './setup.ts';
import { adoptAccountPrefs } from './account.ts';
import { loadAdmin } from './admin.ts';
import { api, ApiError, setAckTimes, setUnauthorizedHandler } from './api.ts';
import { forgetApiSession } from './endpoint.ts';
import { setLostHandler, setReconnectHandler, startConnectionMonitor } from './connection.ts';
import { activateDevice, activateDevicePrefs, currentDevice, deactivateDevice, ensureInstallation, flushDevicePrefs, registerDevice, setDevicePrefsOnline, setKnownEpoch, syncDevicePrefs } from './device.ts';
import { installLeaveGuard } from './leave.ts';
import { setOpTimes } from './http.ts';
import { freezeEpisode } from './offline/anchor.ts';
import { activeScope, closeQueue, openQueue, pendingCount } from './offline/queue.ts';
import { reconcileQueue, startAnchorRefresh, stopReplay } from './offline/replay.ts';
import { flushSnapshot, markDom, markSignedOut, readLocalStart, restoreNotes, setQuotaHandler, startPersisting, stopPersisting, type LocalStart } from './offline/snapshot.ts';
import { checkServer, orchestrateStart, within } from './offline/start.ts';
import { vault } from './offline/vault.ts';
import { setAppliedHandler } from './ops.ts';
import { warnStorage } from './files.ts';
import { applySnapshot, forgetPlan, planOf } from './plan.ts';
import { applyTextSize, applyTheme, watchSystemTheme, watchTextSize } from './prefs.ts';
import { refreshPushState, startLocalReminders } from './push.ts';
import { checkSiteVersion, freeOfflineSpace, initPwa, keepStoragePersistent, purgeUserCaches } from './pwa.ts';
import { getState, initialOffline, initialState, update } from './store.ts';
import { checkNow, reloadSnapshot, startSync, stopSync } from './sync.ts';
import type { View } from './types.ts';
import { openDialog, showOnDiagram, showSnack } from './ui.ts';

/**
 * Start-up and session (REQ_OFFLINE_OPEN, REQ_OFFLINE_CONNECTION, REQ_LOAD_RENDER).
 *
 * While the loading animation plays, two things run in parallel: the copy kept on this device is
 * read (IndexedDB) and the server is checked with bounded waits (offline/start.ts). The splash
 * leaves as soon as there is a usable view — the server's plan or the authorized local copy — or
 * an error the person can act on. A late network answer, the end of the animation or the watchdog
 * never replace a local copy on the screen by the «try again» screen; only a definitive answer of
 * the API (sign in again, access denied, another account) hides it.
 *
 * Connected: the server's settings, the session, the plan; the device is registered, its view
 * Preferences and its queue are opened, the copy is kept from then on, and the queue is sent;
 * Offline with a copy: the copy of the last account of this installation, its last view and its
 * Pending changes, with the notice «Offline», the age of the data and what is pending;
 * Offline without a copy (first visit, evicted, unreadable): the cause and «try again».
 * When the server is reached again the page brings itself up to date (refreshAfterReconnect).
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

/** Applies the server's settings (from the start check or /api/config) */
function adoptConfig(config: PublicConfig): void {
  setAckTimes(config.ackMinorMs, config.ackMajorMs);
  if (config.ops) setOpTimes(config.ops.pollMs, config.ops.pollWindowMs);
  update({ config });
}

const LOGOUT_PENDING = 'ap:logout-pending';

/** Everything of the account on the screen goes away (another account, sign in again, signing out) */
function clearAccountView(conn: 'live' | 'offline' | 'checking' = getState().conn): void {
  stopSync();
  stopReplay();
  stopPersisting();
  closeQueue();
  deactivateDevice();
  forgetPlan();
  const s = getState();
  update({ ...initialState(), boot: 'ready', session: null, config: s.config, prefs: s.prefs, conn });
}

/** The offline layer of an account and plan: its device, its queue, its view and its copy */
async function openOfflineLayer(user: SessionUser, planUid: string, opts: { online: boolean; epoch: string | null }): Promise<void> {
  const installation = await ensureInstallation();
  const deviceUuid = await activateDevice(user.uid);
  await activateDevicePrefs(user.uid, planUid, deviceUuid, { online: opts.online });
  startPersisting({ installation, session: user, config: getState().config, epoch: opts.epoch ?? currentDevice()?.epoch ?? null });
  const v = await vault();
  update((s) => ({ offline: { ...s.offline, storage: v.kind === 'memory' ? 'memory' : s.offline.storage } }));
}

async function startSession(user: SessionUser): Promise<void> {
  // Another account than the copy on the screen: the copy goes away before anything of this one shows
  const shown = getState().session;
  if (shown && shown.uid !== user.uid) clearAccountView();
  update({ session: user });
  adoptAccountPrefs(user);
  if (user.locale) await setLocale(user.locale);
  else if (asksLanguageFirst(user)) openDialog({ kind: 'language', first: true });
  // REQ_ADMIN_NO_TUTORIAL: the administrator gets no welcome step; the language shown is kept quietly
  else void api.setLocale(i18n().locale).catch(() => undefined);
  // A first step left halfway (sizes, tutorial) comes back
  continueSetup();
  if (user.role === 'admin') {
    await loadAdmin();
    return;
  }
  // The device registers while the plan downloads (it never delays the plan)
  const registering = registerDevice(user.uid).catch((e: unknown) => {
    console.warn('[plan] The device was not registered (it tries again later)', e);
    return null;
  });
  const deviceUuid = await activateDevice(user.uid);
  const plan = await api.plan();
  const planUid = plan.document.plan.uid;
  // The queue first, so its pending changes are drawn with the first paint of the server's plan
  await openQueue({ accountUid: user.uid, planUid, deviceUuid });
  update((s) => ({ offline: { ...s.offline, source: 'server', copyAt: new Date().toISOString(), problem: null } }));
  markDom('offlineSource', 'server');
  applySnapshot(plan);
  const reg = await registering;
  await openOfflineLayer(user, planUid, { online: true, epoch: reg?.epoch ?? null });
  void flushSnapshot();
  update({ conn: 'live' });
  startSync();
  startAnchorRefresh();
  void reconcileQueue();
  // The tutorial waits for the plan to be on the screen (it points at its parts)
  continueSetup();
  if (user.profileIncomplete) nudgeProfile(user.uid);
  warnStorage();
}

/** The copy kept on this device on the screen (offline): its account, plan, view and pending changes */
async function restoreLocal(local: Extract<LocalStart, { kind: 'copy' }>): Promise<void> {
  const rec = local.record;
  update((s) => ({ session: rec.session, offline: { ...s.offline, source: 'local', copyAt: rec.confirmedAt, problem: null } }));
  markDom('offlineSource', 'local');
  if (rec.config && !getState().config) adoptConfig(rec.config);
  adoptAccountPrefs(rec.session);
  if (rec.session.locale) await setLocale(rec.session.locale).catch(() => undefined);
  const deviceUuid = await activateDevice(rec.accountUid);
  if (rec.epoch) setKnownEpoch(rec.epoch);
  await openQueue({ accountUid: rec.accountUid, planUid: rec.planUid, deviceUuid });
  applySnapshot(rec.plan);
  restoreNotes(rec.notes);
  await openOfflineLayer(rec.session, rec.planUid, { online: false, epoch: rec.epoch });
  restoreNotes(rec.notes);
}

let flow: Promise<void> | null = null;

/**
 * The start: the local copy and the server in parallel, the first usable view on the screen, and a
 * watchdog that only ever replaces «nothing» by an actionable error (never a view): see
 * offline/start.ts (orchestrateStart), which the tests drive with fake effects.
 */
function startFlow(): Promise<void> {
  flow ??= runStartFlow().finally(() => {
    flow = null;
  });
  return flow;
}

async function runStartFlow(): Promise<void> {
  // Signing out offline could not end the session on the server: it ends now
  try {
    if (localStorage.getItem(LOGOUT_PENDING)) {
      await within(
        api.logout().then(() => localStorage.removeItem(LOGOUT_PENDING)),
        OFFLINE_SYNC.bootPingTimeoutMs,
        undefined,
      );
    }
  } catch {
    /* storage blocked */
  }
  await orchestrateStart({
    readLocal: () =>
      within(
        ensureInstallation().then((i) => readLocalStart(i)),
        OFFLINE_SYNC.localReadTimeoutMs,
        { kind: 'unavailable' } as LocalStart,
      ),
    checkServer: () => checkServer(),
    restoreLocal,
    startOnline: async (check) => {
      if (check.config) adoptConfig(check.config);
      else await loadConfig();
      try {
        await startSession(check.user);
        return 'ok';
      } catch (e) {
        stopSync();
        console.warn('[plan] The session could not start', e);
        if (e instanceof ApiError && e.status === 404) void checkSiteVersion();
        return e instanceof ApiError && e.status === 401 ? 'auth' : 'network';
      }
    },
    clearView: () => clearAccountView('live'),
    signedOut: (kind, pending) => {
      update((s) => ({ session: null, conn: 'live', offline: { ...initialOffline(), problem: kind === 'denied' ? 'denied' : null, storage: s.offline.storage } }));
      if (kind === 'auth' && pending) showSnack(t().areas.offline.pendingSignIn({ n: pending }), undefined, 'warn');
      if (!getState().config) void loadConfig();
    },
    showProblem: (problem) => update((s) => ({ session: s.offline.source === 'local' ? s.session : null, conn: 'offline', offline: { ...s.offline, problem: s.offline.source === 'local' ? null : problem } })),
    markOffline: () => update((s) => ({ conn: 'offline', offline: { ...s.offline, problem: null } })),
    ready: () => update({ boot: 'ready' }),
    shownAccount: () => (getState().offline.source === 'local' ? (getState().session?.uid ?? null) : null),
    pending: () => getState().offline.pending,
    watchdogMs: OFFLINE_SYNC.bootWatchdogMs,
    setTimer: (fn, ms) => {
      const id = window.setTimeout(fn, ms);
      return () => window.clearTimeout(id);
    },
  });
}

export async function boot(): Promise<void> {
  applyTheme(getState().prefs.theme);
  watchSystemTheme(() => getState().prefs.theme);
  applyTextSize(getState().prefs);
  watchTextSize(() => getState().prefs);
  startClock();
  startConnectionMonitor();
  setReconnectHandler(() => void refreshAfterReconnect());
  setLostHandler(() => {
    setDevicePrefsOnline(false);
    const sc = activeScope();
    if (sc) void freezeEpisode(sc);
  });
  installLeaveGuard();
  // A change made whose answer was lost: what the screen shows is brought up to date
  setAppliedHandler(() => {
    if (getState().session?.role !== 'user') return;
    void checkNow()
      .then(() => (getState().meta ? undefined : reloadSnapshot()))
      .catch(() => undefined);
  });
  initPwa();
  startLocalReminders();
  setUnauthorizedHandler(() => {
    // A definitive answer of the API: the account's view goes away (its pending changes stay private)
    if (getState().session) {
      clearAccountView('live');
      showSnack(t().session.expired, undefined, 'error');
    }
  });
  // The device is full: the previous copy stays; a way to free space
  setQuotaHandler(() => showSnack(t().areas.offline.storageFull, { label: t().areas.offline.freeSpace, run: () => void freeOfflineSpace() }, 'warn'));
  await startFlow();
  try {
    openFromUrl();
  } catch {
    /* a broken link: ignored */
  }
  void refreshPushState().catch(() => undefined);
  void checkSiteVersion();
  // The site, the copy of the plan and the thumbnails are worth keeping for a signed-in person
  if (getState().session) void keepStoragePersistent();
}

/** «/?step=<uid>» (from a notification) or «/?view=calendar» (shortcut of the app; any view: kanban, board…) */
function openFromUrl(): void {
  const params = new URLSearchParams(location.search);
  const step = params.get('step');
  const view = params.get('view');
  if (view && (DEVICE_VIEWS as readonly string[]).includes(view)) update((s) => ({ device: { ...s.device, view: view as View } }));
  if (step && isUidLike(step)) {
    const key = planOf(getState())?.uidToId[step];
    if (key) setTimeout(() => showOnDiagram(key), UI_TIMING.focusDelayMs);
  }
  if (location.search) history.replaceState(null, '', '/');
}

export async function login(username: string, password: string): Promise<void> {
  const r = await api.login(username, password);
  update({ snack: null });
  await startSession(r.user);
  void refreshPushState();
  void keepStoragePersistent();
}

/** A request for an account: the administrator approves it from the administration */
export async function register(fields: Record<string, string>): Promise<void> {
  await api.register(fields);
}

/**
 * Signing out: the copy of the plan and the view of this device for the account are erased; its
 * changes not sent yet stay on this device, private to the account (another account never sees
 * them), and are sent when the same account signs in again here. Offline, the session ends on the
 * server at the next start.
 */
export async function logout(): Promise<void> {
  const uid = getState().session?.uid ?? null;
  stopSync();
  stopReplay();
  await flushDevicePrefs().catch(() => undefined);
  let ended = true;
  await api.logout().catch(() => {
    ended = false;
  });
  // A session kept for an API on another origin is forgotten here (REQ_API_CHAIN)
  forgetApiSession();
  if (!ended) {
    try {
      localStorage.setItem(LOGOUT_PENDING, '1');
    } catch {
      /* storage blocked */
    }
  }
  if (uid) {
    await markSignedOut(uid);
    await (await vault()).wipeAccount(uid, true).catch(() => undefined);
  }
  await purgeUserCaches();
  clearAccountView('live');
  showSnack(t().session.loggedOut);
}

/** Without connection at start: try again */
export async function retryStart(): Promise<void> {
  update((s) => ({ conn: 'checking', offline: { ...s.offline, problem: null } }));
  await startFlow();
}

let refreshing: Promise<void> | null = null;

/**
 * The server is reached again (the request «Update the plan when the connection is back»): the
 * recent version of the page and its data are fetched; the view and the copy are updated when the
 * load completes; if it fails, the last usable copy stays on the screen. Then the queue is sent.
 */
export function refreshAfterReconnect(): Promise<void> {
  refreshing ??= (async () => {
    const s = getState();
    if (s.share || s.boot !== 'ready') return;
    if (s.offline.source === 'local' || (s.session === null && s.conn !== 'live')) {
      update((st) => ({ offline: { ...st.offline, refreshing: true } }));
      try {
        const server = await checkServer();
        if (server.kind === 'ok') {
          if (server.config) adoptConfig(server.config);
          await startSession(server.user);
        } else if (server.kind === 'auth') {
          const pending = pendingCount();
          if (getState().session) clearAccountView('live');
          if (pending) showSnack(t().areas.offline.pendingSignIn({ n: pending }), undefined, 'warn');
        } else update({ conn: 'offline' });
      } catch (e) {
        // The last usable copy stays
        console.warn('[plan] The plan could not be brought up to date', e);
        if (getState().offline.source === 'local') update({ conn: 'offline' });
      } finally {
        update((st) => ({ offline: { ...st.offline, refreshing: false } }));
      }
    } else if (s.session?.role === 'user' && s.offline.source === 'server') {
      setDevicePrefsOnline(true);
      await checkNow().catch(() => undefined);
      void syncDevicePrefs();
      void reconcileQueue();
    }
    // A newer version of the site is installed when nothing would be interrupted (pwa.ts)
    void checkSiteVersion();
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}
