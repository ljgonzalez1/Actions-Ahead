import type { Change, Head } from '@plan/core';
import { planEdit } from '@plan/core/edit';
import { api, ApiError } from './api.ts';
import { ensureDeviceTab } from './device.ts';
import { applyDocument, applySnapshot, confirmedPlan, mergeLines, mergeRecords, setFiles, setTabs } from './plan.ts';
import { applyTextSize, applyTheme, mergePrefs, savePrefsLocally } from './prefs.ts';
import { getState, update } from './store.ts';

/**
 * Synchronization with the other tabs, devices and apps of the same person. The client asks
 * only for what changed since the last change it applied (the head of the account's change log:
 * a number and a hash that chains every change). It asks at least once a minute (the server's
 * setting), when the page comes back to the front, when the connection returns, and after a
 * change of its own that was not the only one in between. When the head is unknown (too old,
 * another history), it downloads everything again.
 *
 * An answer read for one account is never applied after another account was opened on this device
 * meanwhile (signing out and in, a session that ended): it is dropped, and the new account reads its own.
 */

const MIN_GAP_MS = 1500;

let timer: number | null = null;
let running: Promise<void> | null = null;
let lastRun = 0;
let started = false;

function schedule(): void {
  if (timer !== null) clearTimeout(timer);
  const every = getState().config?.syncIntervalMs ?? 60_000;
  timer = window.setTimeout(() => void checkNow(), every);
}

export function startSync(): void {
  if (started) return;
  started = true;
  schedule();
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
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

/** The account on the screen now (null: none yet, as during the start) */
const accountOnScreen = (): string | null => getState().session?.uid ?? null;

/** Everything again (another history, or after a change that collided) */
export async function reloadSnapshot(): Promise<void> {
  const account = accountOnScreen();
  const plan = await api.plan();
  // Another account was opened while it was read: that plan is not the one on the screen
  if (account !== null && accountOnScreen() !== account) return;
  applySnapshot(plan);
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
    const account = s.session.uid;
    const r = await api.sync(s.head.seq, s.head.hash);
    // Read for an account that is not the one on the screen any more: dropped
    if (accountOnScreen() !== account) return;
    // The server confirmed the state of this copy now (the age shown offline counts from here)
    update((st) => ({ conn: 'live', offline: { ...st.offline, copyAt: new Date().toISOString() } }));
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
    update({ head: { seq: r.seq, hash: r.hash } });
  } catch (e) {
    if (e instanceof ApiError && e.network) update({ conn: 'offline' });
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
      setTabs(c.tabs, c.lineTabs);
      // The open tab of this device was deleted elsewhere: this device falls back (REQ_VIEW_DEVICE)
      ensureDeviceTab();
      return true;
    case 'files': {
      const removed = new Set(c.removed);
      const known = new Set(s.attachments.map((a) => a.uid));
      setFiles([...s.attachments.filter((a) => !removed.has(a.uid)), ...c.added.filter((a) => !known.has(a.uid))], c.storage);
      return true;
    }
    case 'account': {
      const prefs = mergePrefs(s.prefs, c.user.prefs);
      savePrefsLocally(prefs);
      if (prefs.theme !== s.prefs.theme) applyTheme(prefs.theme);
      if (prefs.textPhone !== s.prefs.textPhone || prefs.textDesktop !== s.prefs.textDesktop) applyTextSize(prefs);
      update({ session: c.user, prefs });
      return true;
    }
    case 'plan': {
      const meta = s.meta;
      // The confirmed document (changes waiting on this device are drawn on top of it, never mixed in)
      const confirmed = confirmedPlan();
      const doc = confirmed?.response.document;
      if (!meta || !doc) return false;
      // Already applied here (a change of this client)
      if (c.rev <= meta.rev) return true;
      if (c.rev !== meta.rev + 1 || !c.ops) return false;
      // The same function the server applied, on the same document: the same result
      const r = planEdit(doc, c.ops, { previous: confirmed?.data?.definition ?? null, maxSteps: Number.POSITIVE_INFINITY });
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
  if (s.head && h.seq === s.head.seq + 1) update({ head: { seq: h.seq, hash: h.hash } });
  else if (!s.head || h.seq > s.head.seq) void checkNow();
}
