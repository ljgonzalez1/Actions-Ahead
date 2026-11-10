import { MINUTE_MS } from '@plan/config';
import { dueNotifications } from '@plan/core';
import { formatReminderWhen } from '@plan/i18n';
import { fmt, t } from '../i18n/index.ts';
import { detectPlatform } from '../lib/platform.ts';
import { api, ApiError } from './api.ts';
import { deviceId } from './offline.ts';
import { evaluationOf, planOf } from './plan.ts';
import { getState, update } from './store.ts';
import { openDialog, showError, showSnack } from './ui.ts';

export const pushSupported = (): boolean => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export function pushInstallRequired(): boolean {
  const platform = detectPlatform();
  return platform.ios && !platform.standalone;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const BLOCK = 4;
  const pad = '='.repeat((BLOCK - (base64url.length % BLOCK)) % BLOCK);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function endpointHash(sub: PushSubscription | null | undefined): Promise<string | undefined> {
  if (!sub) return undefined;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(new URL(sub.endpoint).href));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const account = (): string | undefined => {
  const user = getState().session;
  return user?.role === 'user' ? user.uid : undefined;
};
let generation = 0;
let refreshing: Promise<void> | undefined;

function publishScope(reg: ServiceWorkerRegistration | undefined, accountUid: string | null, previousAccountUid?: string): void {
  const worker = navigator.serviceWorker.controller ?? reg?.active;
  worker?.postMessage({ type: 'AP_PUSH_ACCOUNT', accountUid, deviceId: deviceId(), previousAccountUid });
}

async function saveSubscription(sub: PushSubscription): Promise<void> {
  const keys = sub.toJSON().keys;
  const p256dh = keys?.['p256dh'];
  const auth = keys?.['auth'];
  if (!p256dh || !auth) throw new Error('Incomplete push subscription');
  await api.pushSubscribe({ endpoint: sub.endpoint, expirationTime: sub.expirationTime, keys: { p256dh, auth } });
}

async function createSubscription(reg: ServiceWorkerRegistration, current: () => boolean): Promise<PushSubscription | undefined> {
  const key = await api.pushKey();
  if (!current()) return undefined;
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key.publicKey) });
}

/** Clear notification scope on session changes. A different tab may already own the subscription. */
export async function clearPushAccount(accountUid?: string, unsubscribe = true): Promise<void> {
  const id = ++generation;
  refreshing = undefined;
  if (!('serviceWorker' in navigator) || !accountUid) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (id !== generation || (!unsubscribe && account() === accountUid)) return;
    publishScope(reg, null, accountUid);
    if (!reg) return;
    const visible = await reg.getNotifications();
    for (const notification of visible) if (notification.data?.accountUid === accountUid) notification.close();
    if (!unsubscribe || id !== generation || (account() && account() !== accountUid)) return;
    const sub = await reg.pushManager?.getSubscription();
    if (id === generation && (!account() || account() === accountUid)) await sub?.unsubscribe();
  } catch {
    // Account matching also takes place on notification click.
  }
}

async function refresh(): Promise<void> {
  const uid = account();
  const id = generation;
  const current = () => account() === uid && id === generation;
  if (!uid || !pushSupported() || pushInstallRequired()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!current()) return;
  if (Notification.permission !== 'granted') {
    publishScope(reg, null, uid);
    update({ pushEnabled: false });
    if (Notification.permission === 'denied' && getState().conn === 'live') {
      const denied = await reg?.pushManager.getSubscription();
      const hash = await endpointHash(denied);
      if (!current()) return;
      await api.pushUnsubscribe(hash);
      if (current()) await denied?.unsubscribe();
    }
    return;
  }
  if (!reg || getState().conn !== 'live') return;
  let sub = await reg.pushManager.getSubscription();
  const hash = await endpointHash(sub);
  if (!current()) return;
  const status = await api.pushStatus(hash);
  if (!current()) return;
  if (!status.endpointHash) {
    publishScope(reg, null, uid);
    update({ pushEnabled: false });
    return;
  }
  if (sub && status.needsRenewal && status.endpointHash === hash) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await createSubscription(reg, current) ?? null;
  if (!sub || !current()) return;
  if (status.needsBinding || status.needsRenewal || status.endpointHash !== hash) await saveSubscription(sub);
  if (!current()) return;
  publishScope(reg, uid);
  update({ pushEnabled: true });
}

export function refreshPushState(): Promise<void> {
  if (getState().pushUpdating) return Promise.resolve();
  if (refreshing) return refreshing;
  const work = refresh().catch(() => undefined);
  refreshing = work;
  return work.finally(() => { if (refreshing === work) refreshing = undefined; });
}

async function changePush(action: (uid: string, current: () => boolean) => Promise<void>): Promise<void> {
  const uid = account();
  if (!uid || getState().pushUpdating) return;
  const id = ++generation;
  const current = () => account() === uid && id === generation;
  update({ pushUpdating: true });
  try {
    await action(uid, current);
  } catch (error) {
    if (!current()) return;
    if (error instanceof ApiError) showError(error, t().settings.notifications);
    else showSnack(t().push.failed, undefined, 'error');
  } finally {
    if (current()) update({ pushUpdating: false });
  }
}

export function enablePush(): Promise<void> {
  if (pushInstallRequired()) {
    showSnack(t().settings.pushInstall);
    openDialog({ kind: 'install' });
    return Promise.resolve();
  }
  if (!pushSupported()) {
    showSnack(t().settings.pushUnsupported);
    return Promise.resolve();
  }
  return changePush(async (uid, current) => {
    // Start the permission request in the original click before waiting for the network.
    const permission = await Notification.requestPermission();
    if (!current()) return;
    if (permission !== 'granted') {
      if (permission === 'denied') showSnack(t().settings.pushDenied);
      return;
    }
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg?.active || !current()) throw new Error('Push service worker unavailable');
    let sub = await reg.pushManager.getSubscription();
    const hash = await endpointHash(sub);
    if (!current()) return;
    if (sub) {
      const status = await api.pushStatus(hash);
      if (!current()) return;
      if (status.endpointHash !== hash || status.needsRenewal) {
        await sub.unsubscribe();
        sub = null;
      }
    }
    if (!sub) sub = await createSubscription(reg, current) ?? null;
    if (!sub || !current()) return;
    await saveSubscription(sub);
    if (!current()) return;
    publishScope(reg, uid);
    update({ pushEnabled: true });
    showSnack(t().push.enabled);
  });
}

export function disablePush(): Promise<void> {
  return changePush(async (uid, current) => {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    const hash = await endpointHash(sub);
    if (!current()) return;
    await api.pushUnsubscribe(hash);
    if (!current()) return;
    publishScope(reg, null, uid);
    update({ pushEnabled: false });
    await sub?.unsubscribe();
    if (current()) showSnack(t().push.disabled);
  });
}

export async function sendPushTest(): Promise<void> {
  try {
    const result = await api.pushTest();
    showSnack(result.sent ? t().push.enabledTest : t().push.failed, undefined, result.sent ? 'info' : 'error');
    if (!result.sent) void refreshPushState();
  } catch (error) { showError(error, t().settings.notifications); }
}

let remindersStarted = false;

/** Local reminders while the app is open. */
export function startLocalReminders(): void {
  if (remindersStarted) return;
  remindersStarted = true;
  if (pushSupported()) {
    const checkPush = () => { void refreshPushState(); };
    window.addEventListener('online', checkPush);
    window.addEventListener('focus', checkPush);
    navigator.serviceWorker.addEventListener('controllerchange', checkPush);
    void navigator.permissions?.query({ name: 'notifications' }).then((permission) => permission.addEventListener('change', checkPush)).catch(() => undefined);
  }
  let last = new Date();
  const seen = new Set<string>();
  window.setInterval(() => {
    const now = new Date();
    const from = last;
    last = now;
    const s = getState();
    const accountUid = s.session?.role === 'user' ? s.session.uid : null;
    if (!accountUid || s.pushEnabled || !s.prefs.localReminders || !('Notification' in window) || Notification.permission !== 'granted') return;
    const plan = planOf(s);
    const ev = evaluationOf(s);
    if (!plan || !ev) return;
    const m = t();
    const f = fmt();
    for (const n of dueNotifications(plan, ev, from, now)) {
      const key = `${accountUid}|${plan.uid}|${n.key}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const lead = m.notify.lead({ offsetH: n.offsetH, dateOnly: n.dateOnly });
      const when = formatReminderWhen(f, n);
      const title = m.notify.title({ lead, step: n.step });
      const body = m.notify.body({ field: m.notify.field[n.field], when, line: n.line });
      const url = `/?step=${n.nodeUid}&plan=${plan.uid}&account=${accountUid}`;
      void navigator.serviceWorker?.getRegistration().then((reg) => {
        if (account() !== accountUid) return undefined;
        if (reg) return reg.showNotification(title, { body, tag: key, data: { url, accountUid, deviceId: deviceId() }, icon: '/icons/light/icon-192.png', badge: '/icons/monochrome-96.png' });
        new Notification(title, { body });
        return undefined;
      }).catch(() => undefined);
    }
  }, MINUTE_MS);
}
