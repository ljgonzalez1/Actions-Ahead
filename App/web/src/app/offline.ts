import { FORMAT_VERSION } from '@plan/config';
import { DEVICE_ID, type EditRequest, type Head, type IntentRequest, type OfflineAnchor, type PlanResponse, type SessionUser, type VersionedRecord } from '@plan/core';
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

export type OfflineCacheProblem = 'missing' | 'unreadable' | 'storage';
type SnapshotRead = { snapshot: OfflineSnapshot } | { problem: OfflineCacheProblem };

let opening: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  return (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      if (!request.result.objectStoreNames.contains(QUEUE)) request.result.createObjectStore(QUEUE);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = undefined; };
      resolve(db);
    };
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

export async function readOfflineSnapshot(): Promise<SnapshotRead> {
  const uid = offlineAccount();
  if (!uid || uid === LOGGED_OUT) return { problem: 'missing' };
  try {
    const db = await openDatabase();
    const value = await new Promise<OfflineSnapshot | undefined>((resolve, reject) => {
      const request = db.transaction(STORE).objectStore(STORE).get(uid);
      request.onsuccess = () => resolve(request.result as OfflineSnapshot | undefined);
      request.onerror = () => reject(request.error);
    });
    if (!value || uid !== offlineAccount()) return { problem: 'missing' };
    if (value.user?.uid !== uid || value.user.role !== 'user' || value.plan?.document?.format !== FORMAT_VERSION ||
        !Array.isArray(value.plan.tabs) || !value.prefs || !Number.isFinite(value.savedAt)) return { problem: 'unreadable' };
    return { snapshot: value };
  } catch {
    return { problem: 'storage' };
  }
}

export async function writeOfflineSnapshot(value: OfflineSnapshot): Promise<boolean> {
  const uid = value.user.uid;
  if (uid !== offlineAccount()) return false;
  const db = await openDatabase();
  if (uid !== offlineAccount()) return false;
  return new Promise<boolean>((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    const records = transaction.objectStore(STORE);
    const request = records.get(uid);
    let written = false;
    request.onsuccess = () => {
      if (uid !== offlineAccount()) return;
      const current = request.result as OfflineSnapshot | undefined;
      if (isNewSnapshot(value, current)) {
        records.put(value, uid);
        written = true;
      }
    };
    transaction.oncomplete = () => resolve(written && uid === offlineAccount());
    transaction.onabort = () => reject(transaction.error);
  });
}

async function deletePrivateRecord(store: typeof STORE | typeof QUEUE, uid: string): Promise<void> {
  try {
    const db = await openDatabase();
    const transaction = db.transaction(store, 'readwrite');
    transaction.objectStore(store).delete(uid);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {
    // The authorization marker is already gone.
  }
}

export const clearOfflineSnapshot = (uid: string): Promise<void> => deletePrivateRecord(STORE, uid);
/** Explicit sign-out removes only this account's commands. Automatic expiry retains them. */
export const clearOfflineCommands = (uid: string): Promise<void> => deletePrivateRecord(QUEUE, uid);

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

export type PendingOfflineCommand = (
  | { kind?: 'progress'; request: IntentRequest; projection: Record<string, VersionedRecord> }
  | { kind: 'edit'; request: EditRequest }
) & { id: string; original?: unknown };

export type OfflineReviewReason = 'conflict' | 'expired' | 'incompatible' | 'unconfirmed';

export interface OfflineQueue {
  anchor: OfflineAnchor;
  base: Head;
  entries: PendingOfflineCommand[];
  rev?: number;
  review?: boolean;
  reason?: OfflineReviewReason;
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
      if (uid !== offlineAccount()) return;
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

function isNewSnapshot(value: OfflineSnapshot, current?: OfflineSnapshot): boolean {
  if (current?.plan?.document?.format !== FORMAT_VERSION || !Number.isSafeInteger(current.plan.seq)) return true;
  const epoch = value.plan.offlineAnchor?.epoch ?? 0;
  const previousEpoch = current.plan.offlineAnchor?.epoch ?? 0;
  const confirmedAt = value.plan.offlineAnchor?.at ?? 0;
  const previousAt = current.plan.offlineAnchor?.at ?? 0;
  return epoch > previousEpoch || (epoch === previousEpoch &&
    (value.plan.seq > current.plan.seq || (value.plan.seq === current.plan.seq &&
      (confirmedAt > previousAt || (confirmedAt === previousAt && value.savedAt >= current.savedAt)))));
}

/** Retire an acknowledged command and commit its replacement snapshot in the same transaction. */
export async function settleOfflineCommand(
  value: OfflineSnapshot,
  id: string,
  base: Head,
  rev: number,
): Promise<OfflineQueue | null> {
  const uid = value.user.uid;
  if (uid !== offlineAccount()) return null;
  const db = await openDatabase();
  if (uid !== offlineAccount()) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, QUEUE], 'readwrite');
    const snapshots = tx.objectStore(STORE);
    const queue = tx.objectStore(QUEUE);
    const read = queue.get(uid);
    let result: OfflineQueue | null = null;
    read.onsuccess = () => {
      if (uid !== offlineAccount()) return;
      result = (read.result as OfflineQueue | undefined) ?? null;
      if (result?.entries[0]?.id !== id) return;
      const acknowledged = result;
      const current = snapshots.get(uid);
      current.onsuccess = () => {
        const cached = current.result as OfflineSnapshot | undefined;
        const newest = isNewSnapshot(value, cached);
        if (newest) snapshots.put(value, uid);
        const entries = acknowledged.entries.slice(1);
        // The receipt proves this command only. Preserve any newer head already seen by another tab.
        const intervening = value.plan.seq > base.seq || (!newest && !!cached && cached.plan.seq > base.seq);
        result = entries.length ? { ...acknowledged, entries, rev, base, ...(intervening ? { review: true, reason: 'conflict' as const } : {}) } : null;
        if (result) queue.put(result, uid);
        else queue.delete(uid);
      };
    };
    tx.oncomplete = () => resolve(uid === offlineAccount() ? result : null);
    tx.onabort = () => reject(tx.error);
  });
}
