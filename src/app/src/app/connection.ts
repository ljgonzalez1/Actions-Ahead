import { CONNECTION } from '@plan/config';
import { t } from '../i18n/index.ts';
import { findApiAgain } from './endpoint.ts';
import { apiFetch, setContactHandler } from './http.ts';
import { reconcileOps } from './ops.ts';
import { getState, update } from './store.ts';
import { showSnack } from './ui.ts';

/**
 * Connection with the server (APP_PING_CONEXION, APP_AVISO_CONEXION). Every answer of the API counts
 * as contact; when nothing else was heard for a while, a very light request (GET /api/ping: 204,
 * no session, no database) asks. Without any contact for 30 s (CONNECTION.lostAfterMs) a small
 * notice says the connection was lost; the first contact after that says it was recovered, and the
 * app brings itself up to date: the changes whose answer was lost are settled (reconcileOps) and the
 * changes made elsewhere are fetched, so what the screen shows stays true.
 *
 * v0.8.3: the ping is only a reason to check (a portal or a proxy may answer instead of the API): the
 * reconnection handler confirms the session with the API before anything is sent, and a lost
 * connection starts the offline episode (the anchor of the six-hour rule is frozen). With several
 * addresses of the API (AP2_API_CADENA), a ping without answer walks the chain again: another
 * address that answers as the same API keeps the connection.
 */

let lastContact = Date.now();
/** A hidden tab barely asks (its timers are throttled): the 30 s count again from when it shows */
let visibleSince = Date.now();
let lost = false;
let started = false;
let pinging = false;
let timer: number | null = null;
let hideTimer: number | null = null;

const lostAfter = (): number => getState().config?.connection?.lostAfterMs ?? CONNECTION.lostAfterMs;
const every = (): number => (document.visibilityState === 'hidden' ? CONNECTION.hiddenPingMs : (getState().config?.connection?.pingMs ?? CONNECTION.pingMs));

/** v0.8.3: what the app does once the server is reached again (session.ts: refreshAfterReconnect) */
let onReconnect: () => void = () => undefined;
export const setReconnectHandler = (h: () => void): void => {
  onReconnect = h;
};
/** v0.8.3: what the app does when the connection is lost (the offline episode starts) */
let onLost: () => void = () => undefined;
export const setLostHandler = (h: () => void): void => {
  onLost = h;
};

function contact(): void {
  lastContact = Date.now();
  // Lost for a while, or offline (a copy kept on the device on the screen): the app brings itself up to date
  if (lost || getState().conn === 'offline') recovered();
}

function recovered(): void {
  const wasLost = lost;
  lost = false;
  if (hideTimer !== null) clearTimeout(hideTimer);
  // The notice «recovered» only follows a notice «lost» (a short gap says nothing)
  update({ ...(wasLost ? { connNotice: 'recovered' as const } : {}), ...(getState().conn === 'offline' ? { conn: 'checking' as const } : {}) });
  if (wasLost)
    hideTimer = window.setTimeout(() => {
      if (getState().connNotice === 'recovered') update({ connNotice: null });
    }, CONNECTION.recoveredShowMs);
  void reconcileOps().then((made) => {
    if (made) showSnack(t().connection.madeAfterAll({ n: made }));
  });
  // v0.8.3: the recent version of the page and its data, then the changes saved offline
  onReconnect();
}

function check(): void {
  if (lost || Date.now() - Math.max(lastContact, visibleSince) < lostAfter()) return;
  lost = true;
  if (hideTimer !== null) clearTimeout(hideTimer);
  update({ connNotice: 'lost', conn: 'offline' });
  onLost();
}

async function ping(): Promise<void> {
  if (pinging) return;
  pinging = true;
  const ctrl = new AbortController();
  const stop = window.setTimeout(() => ctrl.abort(), CONNECTION.pingTimeoutMs);
  try {
    const r = await apiFetch('/api/ping', { cache: 'no-store', credentials: 'omit', headers: { 'X-Requested-With': 'plan' }, signal: ctrl.signal }, { session: false });
    // Only the API's own answer counts (a network portal answers 200 with its page, or redirects)
    if (r.status === 204 && !r.redirected) contact();
    else if (await findApiAgain()) contact();
  } catch {
    // No answer: another address of PUBLIC_API_URL may answer (AP2_API_CADENA); otherwise counted by check()
    if (await findApiAgain()) contact();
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

export function startConnectionMonitor(): void {
  if (started) return;
  started = true;
  setContactHandler(contact);
  lastContact = Date.now();
  schedule();
  window.addEventListener('online', () => void ping().finally(check));
  window.addEventListener('offline', () => void ping().finally(check));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    visibleSince = Date.now();
    void ping().finally(check);
    schedule();
  });
}

/** For the tests of the screen: the state as the notice sees it */
export const connectionLost = (): boolean => lost;
