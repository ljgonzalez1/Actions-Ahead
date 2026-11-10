import { FORMAT_VERSION } from '@plan/config';
import { DEVICE_ID, type Head, type IntentRequest, type OfflineAnchor, type PlanResponse, type SessionUser, type VersionedRecord } from '@plan/core';
import type { DeviceState, Prefs } from './types.ts';

const DATABASE = 'action-plan-private-v8';
const STORE = 'snapshots';
const QUEUE = 'queue';
const DEVICE = 'ap:device-id-v8';
let temporaryDevice: string | undefined;
const ACCOUNT = 'ap:authorized-offline-account';
const LOGGED_OUT = 'signed-out';

export interface OfflineSnapshot {
  user: SessionUser;
  plan: PlanResponse;
  device: DeviceState;
  prefs: Prefs;
  savedAt: number;
}

let opening: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  return (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      if (!request.result.objectStoreNames.contains(QUEUE)) request.result.createObjectStore(QUEUE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    opening = undefined;
    throw error;
  }));
}

export function offlineAccount(): string | null {
  try {
    return localStorage.getItem(ACCOUNT);
  } catch {
    return null;
  }
}

export function signedOutLocally(): boolean {
  return offlineAccount() === LOGGED_OUT;
}

export function authorizeOfflineAccount(uid: string | null): void {
  try {
    localStorage.setItem(ACCOUNT, uid ?? LOGGED_OUT);
  } catch {
    // A profile that blocks storage can still use the connected app.
  }
}

export function onOfflineAccountChanged(callback: () => void): void {
  window.addEventListener('storage', (event) => {
    if (event.key === ACCOUNT || event.key === null) callback();
  });
}

export async function readOfflineSnapshot(): Promise<OfflineSnapshot | null> {
  const uid = offlineAccount();
  if (!uid || uid === LOGGED_OUT) return null;
  try {
    const db = await openDatabase();
    const value = await new Promise<OfflineSnapshot | undefined>((resolve, reject) => {
      const request = db.transaction(STORE).objectStore(STORE).get(uid);
      request.onsuccess = () => resolve(request.result as OfflineSnapshot | undefined);
      request.onerror = () => reject(request.error);
    });
    if (uid !== offlineAccount() || value?.user?.uid !== uid || value.user.role !== 'user' || value.plan?.document?.format !== FORMAT_VERSION) return null;
    return value;
  } catch {
    return null;
  }
}

export async function writeOfflineSnapshot(value: OfflineSnapshot): Promise<void> {
  const uid = value.user.uid;
  if (uid !== offlineAccount()) return;
  const db = await openDatabase();
  if (uid !== offlineAccount()) return;
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    const records = transaction.objectStore(STORE);
    const request = records.get(uid);
    request.onsuccess = () => {
      const current = request.result as OfflineSnapshot | undefined;
      if (!current || value.plan.seq >= current.plan.seq || value.plan.document.plan.uid !== current.plan.document.plan.uid) records.put(value, uid);
    };
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

/** Expired authentication must not delete unsent work. Only explicit sign-out clears the queue. */
async function clearOfflineData(includePending: boolean, queueAccount?: string): Promise<void> {
  try {
    const db = await openDatabase();
    const transaction = db.transaction(includePending ? [STORE, QUEUE] : [STORE], 'readwrite');
    transaction.objectStore(STORE).clear();
    if (includePending) {
      const pending = transaction.objectStore(QUEUE);
      if (queueAccount) pending.delete(queueAccount);
      else pending.clear();
    }
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {
    // The authorization marker is already gone; stored data remains inaccessible.
  }
}

/** Remove readable plan/user snapshots after a 401; keep account-keyed pending actions. */
export function clearExpiredOfflineSnapshots(): Promise<void> {
  return clearOfflineData(false);
}

/** Explicit logout removes cached snapshots and the signed-out account's queued actions. */
export function clearOfflineSnapshots(uid?: string): Promise<void> {
  return clearOfflineData(true, uid);
}

export function deviceId(): string {
  try {
    const saved = localStorage.getItem(DEVICE);
    if (saved && DEVICE_ID.test(saved)) return saved;
    const id = crypto.randomUUID();
    localStorage.setItem(DEVICE, id);
    return id;
  } catch {
    return temporaryDevice ??= typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '';
  }
}

export interface PendingIntent {
  id: string;
  request: IntentRequest;
  projection: Record<string, VersionedRecord>;
  /** Server time when this operation was first observed running (survives reloads). */
  runningSince?: number;
  /** Server time when a committed operation was first observed without its saved answer. */
  appliedSince?: number;
}

export interface OfflineQueue {
  anchor: OfflineAnchor;
  base: Head;
  entries: PendingIntent[];
  review?: boolean;
}

export async function accessOfflineQueue(uid: string, edit?: (before: OfflineQueue | null) => OfflineQueue | null): Promise<OfflineQueue | null> {
  if (uid !== offlineAccount()) return null;
  const db = await openDatabase();
  if (uid !== offlineAccount()) return null;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(QUEUE, edit ? 'readwrite' : 'readonly');
    const records = transaction.objectStore(QUEUE);
    const request = records.get(uid);
    let result: OfflineQueue | null = null;
    request.onsuccess = () => {
      try {
        const before = (request.result as OfflineQueue | undefined) ?? null;
        result = edit ? edit(before) : before;
        if (edit && result) records.put(result, uid);
        else if (edit) records.delete(uid);
      } catch (error) {
        reject(error);
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(uid === offlineAccount() ? result : null);
    transaction.onabort = () => reject(transaction.error);
  });
}
