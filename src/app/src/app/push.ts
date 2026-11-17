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

export const pushSupported = (): boolean => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/**
 * REQ_PUSH_SUBSCRIPTION: what the notifications control shows.
 *  unsupported · this browser cannot receive notifications with the app closed
 *  needs-install · iPhone/iPad: only the app added to the Home Screen can (iOS 16.4+)
 *  denied · the permission was refused: it is changed in the settings of the system or the browser
 *  off · allowed or not asked yet, and this device is not subscribed
 *  on · this device is subscribed (and the permission is granted)
 */
export type PushStatus = 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on';

export function readPushStatus(env: { supported: boolean; ios: boolean; standalone: boolean; permission: NotificationPermission | 'unknown'; subscribed: boolean }): PushStatus {
  if (env.ios && !env.standalone) return 'needs-install';
  if (!env.supported) return 'unsupported';
  if (env.permission === 'denied') return 'denied';
  if (env.subscribed && env.permission === 'granted') return 'on';
  return 'off';
}

/** Where the permission is changed, for the browser and system of this device */
export type PushHelpPlace = 'ios' | 'android' | 'chrome' | 'edge' | 'firefox' | 'safari-mac' | 'other';

export function pushHelpPlace(ua: string, maxTouchPoints = 0): PushHelpPlace {
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Edg\//.test(ua)) return 'edge';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\/|Chromium\//.test(ua)) return 'chrome';
  if (/Macintosh/.test(ua) && /Safari\//.test(ua)) return 'safari-mac';
  return 'other';
}

/** The status of this device now (the permission is read again each time: it can change in the system) */
export function currentPushStatus(): PushStatus {
  const p = detectPlatform();
  const supported = pushSupported();
  const permission = supported ? Notification.permission : 'unknown';
  return readPushStatus({ supported, ios: p.ios, standalone: p.standalone, permission, subscribed: getState().pushEnabled });
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const BLOCK = 4;
  const pad = '='.repeat((BLOCK - (base64url.length % BLOCK)) % BLOCK);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Reconciles the subscription of this device when the app opens: a subscription revoked or rotated by
 * the browser (or a permission removed in the system) is noticed, and a live one is registered again
 * (idempotent on the server), so the account keeps the destination of this device up to date.
 */
export async function refreshPushState(): Promise<void> {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    const on = !!sub && Notification.permission === 'granted';
    update({ pushEnabled: on });
    if (on && sub && getState().session) await api.pushSubscribe(sub.toJSON()).catch(() => undefined);
  } catch {
    update({ pushEnabled: false });
  }
}

/** The explicit button (the permission is asked only from it, never by itself) */
export async function enablePush(): Promise<void> {
  const m = t();
  const status = currentPushStatus();
  if (status === 'needs-install') {
    showSnack(m.settings.pushInstall);
    openDialog({ kind: 'install' });
    return;
  }
  if (status === 'unsupported') return showSnack(m.settings.pushUnsupported);
  if (status === 'denied') return showSnack(m.areas.flows.push.deniedHint, undefined, 'warn');
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      update({ pushEnabled: false });
      return showSnack(perm === 'denied' ? m.areas.flows.push.deniedHint : m.settings.pushDenied, undefined, 'warn');
    }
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

/** Turning them off: the browser's subscription goes, and its destination is removed from the server */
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
