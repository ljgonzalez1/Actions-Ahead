import { replayPendingProgress } from './offlineProgress.ts';
import { syncAssistantDrafts } from './assistantDrafts.ts';
import type { Change, Head } from '@plan/core';
import { planEdit } from '@plan/core/edit';
import { api, ApiError } from './api.ts';
import { applyDocument, applySnapshot, mergeLines, mergeRecords, rememberPlan } from './plan.ts';
import { hidePrivateSession } from './privateSession.ts';
import { applyTextSize, applyTheme, mergePrefs, savePrefsLocally } from './prefs.ts';
import { getState, update } from './store.ts';

/**
 * Synchronization with the other tabs, devices and apps of the same person. The client asks
 * only for what changed since the last change it applied (the head of the account's change log:
 * a number and a hash that chains every change). It asks at least once a minute (the server's
 * setting), when the page comes back to the front, when the connection returns, and after a
 * change of its own that was not the only one in between. When the head is unknown (too old,
 * another history), it downloads everything again.
 */

const MIN_GAP_MS = 1500;

let timer: number | null = null;
let running: Promise<void> | null = null;
let lastRun = 0;
let started = false;
let listenersInstalled = false;

function schedule(): void {
  if (!started) return;
  if (timer !== null) clearTimeout(timer);
  const every = getState().config?.syncIntervalMs ?? 60_000;
  timer = window.setTimeout(() => void checkNow(), every);
}

export function startSync(): void {
  if (started) return;
  started = true;
  schedule();
  if (listenersInstalled) return;
  listenersInstalled = true;
  const soon = () => {
    if (Date.now() - lastRun > MIN_GAP_MS) void checkNow();
  };
  window.addEventListener('focus', soon);
  window.addEventListener('online', () => {
    update({ conn: 'checking' });
    void checkNow();
  });
  window.addEventListener('offline', () => update({ conn: 'offline' }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') soon();
  });
}

export function stopSync(): void {
  started = false;
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

/** Everything again (another history, or after a change that collided) */
export async function reloadSnapshot(): Promise<void> {
  const uid = getState().session?.uid;
  const plan = await api.plan();
  if (uid !== getState().session?.uid) return;
  if (!applySnapshot(plan)) throw new Error('The server returned an unreadable plan');
  update({ conn: 'live', offlineProjection: {} });
  rememberPlan();
  replayPendingProgress(plan);
  syncAssistantDrafts();
}

/** Asks for the changes since the head this client applied */
export function checkNow(): Promise<void> {
  running ??= run().finally(() => {
    running = null;
  });
  return running;
}

async function run(): Promise<void> {
  lastRun = Date.now();
  const s = getState();
  try {
    if (!s.session || s.session.role !== 'user' || !s.head) return;
    if (s.conn !== 'live') {
      const me = await api.me();
      if (getState().session?.uid !== s.session.uid) return;
      if (me.user.uid !== s.session.uid) {
        stopSync();
        hidePrivateSession();
        return;
      }
      await reloadSnapshot();
      return;
    }
    const r = await api.sync(s.head.seq, s.head.hash);
    if (getState().session?.uid !== s.session.uid) return;
    if (r.reset) {
      await reloadSnapshot();
      return;
    }
    for (const c of r.changes) {
      if (!applyChange(c)) {
        await reloadSnapshot();
        return;
      }
    }
    update({ head: { seq: r.seq, hash: r.hash }, ...(r.offlineAnchor ? { offlineAnchor: r.offlineAnchor } : {}) });
    if (r.changes.length || r.offlineAnchor) rememberPlan();
    if (getState().offlineCount && !getState().offlineReview) await reloadSnapshot();
  } catch (e) {
    if (getState().session?.uid !== s.session?.uid) return;
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      stopSync();
      hidePrivateSession();
    } else if (e instanceof ApiError && (e.network || e.status >= 500)) update({ conn: 'offline', connNotice: 'lost' });
  } finally {
    schedule();
  }
}

/** Applies one change of the log; false when the plan must be downloaded again */
function applyChange(c: Change): boolean {
  const s = getState();
  switch (c.kind) {
    case 'state':
      mergeRecords(c.records);
      return true;
    case 'lines':
      mergeLines(c.records);
      return true;
    case 'tabs':
      update({ tabs: [...c.tabs].sort((a, b) => a.position - b.position), lineTabs: c.lineTabs });
      return true;
    case 'files': {
      const removed = new Set(c.removed);
      const known = new Set(s.attachments.map((a) => a.uid));
      update({ attachments: [...s.attachments.filter((a) => !removed.has(a.uid)), ...c.added.filter((a) => !known.has(a.uid))], storage: c.storage });
      return true;
    }
    case 'account': {
      const prefs = mergePrefs(s.prefs, { ...c.user.prefs, tab: s.prefs.tab });
      savePrefsLocally(prefs);
      if (prefs.theme !== s.prefs.theme) applyTheme(prefs.theme);
      if (prefs.textPhone !== s.prefs.textPhone || prefs.textDesktop !== s.prefs.textDesktop) applyTextSize(prefs);
      update({ session: c.user, prefs });
      return true;
    }
    case 'plan': {
      const meta = s.meta;
      const doc = s.data?.document;
      if (!meta || !doc) return false;
      // Already applied here (a change of this client)
      if (c.rev <= meta.rev) return true;
      if (c.rev !== meta.rev + 1 || !c.ops) return false;
      // The same function the server applied, on the same document: the same result
      const r = planEdit(doc, c.ops, { previous: s.data?.definition ?? null, maxSteps: Number.POSITIVE_INFINITY });
      if (!r.ok || !r.load?.document) return false;
      applyDocument(r.load.document, c.rev);
      return true;
    }
  }
}

/**
 * The head after a change of this client: when nothing else happened in between it is simply
 * the new head; otherwise the changes of the others are fetched (the own one is skipped).
 */
export function advanceHead(h: Head): void {
  const s = getState();
  if (s.head && h.seq === s.head.seq + 1) {
    update({ head: { seq: h.seq, hash: h.hash } });
    rememberPlan();
  }
  else if (!s.head || h.seq > s.head.seq) void checkNow();
}
