import { MINUTE_MS } from '@plan/config';
import { dueNotifications } from '@plan/core';
import { fmt, t } from '../i18n/index.ts';
import { detectPlatform } from '../lib/platform.ts';
import { api, ApiError } from './api.ts';
import { evaluationOf, planOf } from './plan.ts';
import { getState, update } from './store.ts';
import { openDialog, showError, showSnack } from './ui.ts';

/**
 * Notifications 48, 24, 12, 6 and 3 hours before every important date.
 *  · Push (Web Push): they arrive even with the app closed. Android, desktop, and iPhone/iPad
 *    with the app on the home screen (iOS 16.4 or later). Worded by the server in the user's
 *    language.
 *  · Local reminders: without push, while the app is open.
 */

export const pushSupported = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const BLOCK = 4;
  const pad = '='.repeat((BLOCK - (base64url.length % BLOCK)) % BLOCK);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function refreshPushState(): Promise<void> {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    update({ pushEnabled: !!sub && Notification.permission === 'granted' });
  } catch {
    update({ pushEnabled: false });
  }
}

export async function enablePush(): Promise<void> {
  const m = t();
  const p = detectPlatform();
  if (p.ios && !p.standalone) {
    showSnack(m.settings.pushInstall);
    openDialog({ kind: 'install' });
    return;
  }
  if (!pushSupported()) return showSnack(m.settings.pushUnsupported);
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return showSnack(m.settings.pushDenied);
    const key = await api.pushKey();
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key.publicKey) }));
    await api.pushSubscribe(sub.toJSON());
    update({ pushEnabled: true });
    const r = await api.pushTest();
    showSnack(r.sent ? m.push.enabledTest : m.push.enabled);
  } catch (e) {
    if (e instanceof ApiError) showError(e, m.settings.notifications);
    else showSnack(m.push.failed, undefined, 'error');
  }
}

export async function disablePush(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await api.pushUnsubscribe(sub.endpoint).catch(() => undefined);
      await sub.unsubscribe();
    }
  } finally {
    update({ pushEnabled: false });
    showSnack(t().push.disabled);
  }
}

let remindersStarted = false;

/** Local reminders (without push): checked every minute while the app is open */
export function startLocalReminders(): void {
  if (remindersStarted) return;
  remindersStarted = true;
  let last = new Date();
  const seen = new Set<string>();
  window.setInterval(() => {
    const now = new Date();
    const from = last;
    last = now;
    const s = getState();
    if (s.pushEnabled || !s.prefs.localReminders || !('Notification' in window) || Notification.permission !== 'granted') return;
    const plan = planOf(s);
    const ev = evaluationOf(s);
    if (!plan || !ev) return;
    const m = t();
    const f = fmt();
    for (const n of dueNotifications(plan, ev, from, now)) {
      if (seen.has(n.key)) continue;
      seen.add(n.key);
      const lead = m.notify.lead({ offsetH: n.offsetH, dateOnly: n.dateOnly });
      const when = n.dateOnly ? f.day(n.target) : `${f.day(n.target)}, ${f.time(n.target)}`;
      const title = m.notify.title({ lead, step: n.step });
      const body = m.notify.body({ field: m.notify.field[n.field], when, line: n.line });
      void navigator.serviceWorker
        ?.getRegistration()
        .then((reg) => {
          if (reg) return reg.showNotification(title, { body, tag: `${n.nodeUid}-${n.field}`, data: { url: `/?step=${n.nodeUid}` }, icon: '/icons/light/icon-192.png', badge: '/icons/monochrome-96.png' });
          new Notification(title, { body });
          return undefined;
        })
        .catch(() => undefined);
    }
  }, MINUTE_MS);
}
