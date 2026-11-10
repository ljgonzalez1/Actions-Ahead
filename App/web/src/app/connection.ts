import { apiUrl } from './apiOrigin.ts';
import { loadPendingProgress } from './offlineProgress.ts';
import { CONNECTION } from '@plan/config';
import { t } from '../i18n/index.ts';
import { setContactHandler } from './http.ts';
import { reconcileOps } from './ops.ts';
import { getState, update } from './store.ts';
import { checkNow } from './sync.ts';
import { showSnack } from './ui.ts';

/**
 * Connection with the server (APP_PING_CONEXION, APP_AVISO_CONEXION). Every answer of the API counts
 * as contact; when nothing else was heard for a while, a very light request (GET /api/ping: 204,
 * no session, no database) asks. Without any contact for 30 s (CONNECTION.lostAfterMs) a small
 * notice says the connection was lost; the first contact after that says it was recovered, and the
 * app brings itself up to date: the changes whose answer was lost are settled (reconcileOps) and the
 * changes made elsewhere are fetched, so what the screen shows stays true.
 */

let lastContact = Date.now();
/** A hidden tab barely asks (its timers are throttled): the 30 s count again from when it shows */
let visibleSince = Date.now();
let lost = false;
let started = false;
let pinging = false;
let timer: number | null = null;
let hideTimer: number | null = null;
let onReachable: (() => void) | undefined;

const lostAfter = (): number => getState().config?.connection?.lostAfterMs ?? CONNECTION.lostAfterMs;
const every = (): number => (document.visibilityState === 'hidden' ? CONNECTION.hiddenPingMs : (getState().config?.connection?.pingMs ?? CONNECTION.pingMs));

function contact(): void {
  lastContact = Date.now();
  if (lost) recovered();
}

function recovered(): void {
  lost = false;
  if (hideTimer !== null) clearTimeout(hideTimer);
  update({ connNotice: 'recovered', ...(getState().conn === 'offline' ? { conn: 'checking' as const } : {}) });
  hideTimer = window.setTimeout(() => {
    if (getState().connNotice === 'recovered') update({ connNotice: null });
  }, CONNECTION.recoveredShowMs);
  void reconcileOps().then((made) => {
    if (made) showSnack(t().connection.madeAfterAll({ n: made }));
  });
  if (getState().session?.role === 'user') void checkNow();
}

function check(): void {
  if (lost || Date.now() - Math.max(lastContact, visibleSince) < lostAfter()) return;
  lost = true;
  if (hideTimer !== null) clearTimeout(hideTimer);
  update({ connNotice: 'lost', conn: 'offline' });
  void loadPendingProgress();
}

async function ping(): Promise<void> {
  if (pinging) return;
  pinging = true;
  const ctrl = new AbortController();
  const stop = window.setTimeout(() => ctrl.abort(), CONNECTION.pingTimeoutMs);
  try {
    const r = await fetch(apiUrl('/api/ping'), { cache: 'no-store', credentials: 'omit', headers: { 'X-Requested-With': 'plan' }, signal: ctrl.signal });
    if (r.status === 204) {
      contact();
      onReachable?.();
    }
  } catch {
    // No answer: counted by check()
  } finally {
    clearTimeout(stop);
    pinging = false;
  }
}

function schedule(): void {
  if (timer !== null) clearTimeout(timer);
  timer = window.setTimeout(tick, every());
}

function tick(): void {
  timer = null;
  // Other requests count: a ping only when nothing was heard for a while
  if (Date.now() - lastContact >= every() - 100) void ping().finally(check);
  else check();
  schedule();
}

export function startConnectionMonitor(reachable?: () => void): void {
  onReachable = reachable;
  if (started) return;
  started = true;
  setContactHandler(contact);
  lastContact = Date.now();
  schedule();
  window.addEventListener('online', () => void ping().finally(check));
  window.addEventListener('offline', () => {
    lost = true;
    update({ conn: 'offline', connNotice: 'lost' });
    void loadPendingProgress();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    visibleSince = Date.now();
    void ping().finally(check);
    schedule();
  });
}

/** For the tests of the screen: the state as the notice sees it */
export const connectionLost = (): boolean => lost;
