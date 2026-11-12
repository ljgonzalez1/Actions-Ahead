import { OFFLINE_SYNC } from '@plan/config';
import {
  checkDevicePref,
  DEVICE_PREFS_DEFAULT,
  devicePrefsFit,
  isDeviceUuid,
  MAIN_TAB_KEY,
  sanitizeDevicePrefs,
  type DevicePrefKey,
  type DevicePrefs,
  type DevicePrefsRecord,
  type DevicePrefsResponse,
  type DeviceRegisterResponse,
} from '@plan/core/offline';
import { useSyncExternalStore } from 'react';
import { ApiError } from './http.ts';
import { requestJson } from './offline/transport.ts';
import { prefsKey, vault, type DevicePrefsLocal, type Installation } from './offline/vault.ts';
import { saveDevice } from './prefs.ts';
import { getState, update } from './store.ts';

/**
 * This device (AP2_DISPOSITIVO_UUID, AP2_DISPOSITIVO_AUTH) and its own view of each plan
 * (AP2_VISTA_DISPOSITIVO, AP2_TABLERO_MOVIL_MEMORIA).
 *
 * Scope of the identity: one installation of the PWA or one browser profile (each has its own
 * storage, so two profiles of the same computer, or the installed iOS app and Safari, are two
 * devices). The installation gets a random UUID once; each account that signs in on it gets a
 * device UUID of its own (crypto.randomUUID, distinct from the 64-character uids of the plan and
 * from any session token), kept in IndexedDB (and mirrored in localStorage) and registered with the
 * server, which links it to that account only. Renewing the session keeps it. Clearing the site's
 * data or reinstalling makes a new installation: it registers as a new device (the old one can be
 * removed from the list of devices).
 *
 * View preferences: per account + plan + device, in their own versioned record (never in the plan,
 * never broadcast as navigation to the other devices). Other parts of the app use:
 *
 *     getDevicePref('board')                 → the current value (typed)
 *     setDevicePref('view', 'calendar')      → saved here at once, then on the server
 *     useDevicePref('calendar')              → the same, as a React hook
 *     setDevicePrefEntry('board', tabKey, { filter: 'done' })   → one entry of a per-tab map
 *
 * See docs/v0.8.1/contracts/offline.md.
 */

const INSTALLATION_META = 'installation';
const DEVICES_META = 'devices';
const LS_INSTALLATION = 'ap:installation';
const LS_DEVICES = 'ap:devices';

interface DeviceIds {
  [accountUid: string]: { uuid: string; registered: boolean };
}

/** A UUID v4 (crypto.randomUUID needs a secure context: this works in any) */
export function newDeviceUuid(): string {
  if (typeof crypto.randomUUID === 'function') {
    try {
      return crypto.randomUUID();
    } catch {
      /* not a secure context */
    }
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function lsRead<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

function lsWrite(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode or full: IndexedDB keeps it */
  }
}

let installation: Promise<Installation> | null = null;

/** The installation of this browser profile (made once, the first time) */
export function ensureInstallation(): Promise<Installation> {
  installation ??= (async (): Promise<Installation> => {
    const v = await vault();
    let stored: Installation | null = null;
    try {
      stored = await v.getMeta<Installation>(INSTALLATION_META);
    } catch {
      stored = null;
    }
    const mirror = lsRead<Installation>(LS_INSTALLATION);
    const found = stored ?? mirror;
    if (found && isDeviceUuid(found.id)) {
      if (!stored) await v.setMeta(INSTALLATION_META, found).catch(() => undefined);
      if (!mirror) lsWrite(LS_INSTALLATION, found);
      return { ...found, persistent: v.kind === 'indexeddb' };
    }
    const fresh: Installation = { id: newDeviceUuid(), createdAt: new Date().toISOString(), persistent: v.kind === 'indexeddb' };
    let saved = true;
    await v.setMeta(INSTALLATION_META, fresh).catch(() => {
      saved = false;
    });
    lsWrite(LS_INSTALLATION, fresh);
    return { ...fresh, persistent: saved && v.kind === 'indexeddb' };
  })();
  return installation;
}

async function readIds(): Promise<DeviceIds> {
  const v = await vault();
  const stored = await v.getMeta<DeviceIds>(DEVICES_META).catch(() => null);
  return stored ?? lsRead<DeviceIds>(LS_DEVICES) ?? {};
}

async function writeIds(ids: DeviceIds): Promise<void> {
  const v = await vault();
  await v.setMeta(DEVICES_META, ids).catch(() => undefined);
  lsWrite(LS_DEVICES, ids);
}

/** Device UUIDs being read or made, per account (callers at the same time share one) */
const resolving = new Map<string, Promise<string>>();

/**
 * The device UUID of an account on this installation (made the first time the account signs in here).
 * The start asks for it twice at once (the registration and the queue): both get the same UUID, else
 * the queue would keep one the server never registered and every hello would answer 409.
 */
export function deviceUuidFor(accountUid: string): Promise<string> {
  let pending = resolving.get(accountUid);
  if (!pending) {
    pending = readOrMakeUuid(accountUid).finally(() => resolving.delete(accountUid));
    resolving.set(accountUid, pending);
  }
  return pending;
}

async function readOrMakeUuid(accountUid: string): Promise<string> {
  await ensureInstallation();
  const ids = await readIds();
  const hit = ids[accountUid];
  if (hit && isDeviceUuid(hit.uuid)) return hit.uuid;
  const uuid = newDeviceUuid();
  ids[accountUid] = { uuid, registered: false };
  await writeIds(ids);
  return uuid;
}

let current: { accountUid: string; uuid: string; registered: boolean; epoch: string | null } | null = null;

/** The device of the signed-in account (null before the session or for the administrator) */
export const currentDevice = (): Readonly<{ accountUid: string; uuid: string; registered: boolean; epoch: string | null }> | null => current;

/** Starts the device of an account (without the network: offline it is known from the storage) */
export async function activateDevice(accountUid: string): Promise<string> {
  const uuid = await deviceUuidFor(accountUid);
  const ids = await readIds();
  current = { accountUid, uuid, registered: ids[accountUid]?.registered ?? false, epoch: current?.accountUid === accountUid ? current.epoch : null };
  return uuid;
}

export function deactivateDevice(): void {
  current = null;
  prefs = null;
  notify();
}

const platformOf = (): string => (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 'phone' : 'desktop');

/**
 * Registers the device with the server (idempotent: a retry or two tabs make one row). A UUID that
 * the server says belongs to another account (copied storage) is replaced by a new one, once.
 * Returns the synchronization epoch of the instance.
 */
export async function registerDevice(accountUid: string, label: string | null = null): Promise<{ uuid: string; epoch: string }> {
  let uuid = await activateDevice(accountUid);
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await requestJson<DeviceRegisterResponse>('POST', '/api/devices', { uuid, label, platform: platformOf() });
      const ids = await readIds();
      ids[accountUid] = { uuid, registered: true };
      await writeIds(ids);
      current = { accountUid, uuid, registered: true, epoch: r.epoch };
      return { uuid, epoch: r.epoch };
    } catch (e) {
      if (attempt === 0 && e instanceof ApiError && e.code === 'device-forbidden') {
        uuid = newDeviceUuid();
        const ids = await readIds();
        ids[accountUid] = { uuid, registered: false };
        await writeIds(ids);
        current = { accountUid, uuid, registered: false, epoch: null };
        continue;
      }
      throw e;
    }
  }
}

/** The epoch learned from the server (registration or hello) */
export function setKnownEpoch(epoch: string): void {
  if (current) current = { ...current, epoch };
}

/* ───────────── View preferences of this device ───────────── */

interface ActivePrefs {
  accountUid: string;
  planUid: string;
  deviceUuid: string;
  record: DevicePrefsLocal;
  /** Keys changed here since the server last confirmed the record */
  changed: Set<DevicePrefKey>;
}

let prefs: ActivePrefs | null = null;
const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pushing: Promise<void> | null = null;
/** The server can be asked (false while offline: the record stays «dirty» until then) */
let online = false;

function notify(): void {
  for (const l of listeners) l();
}

/** Mirrors the values the existing views read from the store (the tab, the view, the side bar) */
function mirror(data: DevicePrefs): void {
  const s = getState();
  const tab = data.tab && s.tabs.some((t) => t.uid === data.tab) ? data.tab : data.tab && !s.tabs.length ? data.tab : null;
  const device = { ...s.device, view: data.view, ...(data.sidebarOpen === null ? {} : { sidebarOpen: data.sidebarOpen }) };
  update({ prefs: s.prefs.tab === tab ? s.prefs : { ...s.prefs, tab }, device });
  saveDevice(device);
}

/** The value of a preference of this device for the open plan (the default before a plan is open) */
export function getDevicePref<K extends DevicePrefKey>(key: K): DevicePrefs[K] {
  return (prefs?.record.data ?? DEVICE_PREFS_DEFAULT)[key];
}

/** Every preference of this device for the open plan */
export const getDevicePrefs = (): Readonly<DevicePrefs> => prefs?.record.data ?? DEVICE_PREFS_DEFAULT;

/** Changes a preference of this device (checked; saved here at once and on the server soon) */
export function setDevicePref<K extends DevicePrefKey>(key: K, value: DevicePrefs[K]): boolean {
  const ok = checkDevicePref(key, value);
  if (ok === undefined) return false;
  if (!prefs) {
    // No plan open yet: only the mirror (the view, the side bar) changes
    if (key === 'view' || key === 'tab' || key === 'sidebarOpen') mirror({ ...DEVICE_PREFS_DEFAULT, [key]: ok });
    return true;
  }
  const data = { ...prefs.record.data, [key]: ok } as DevicePrefs;
  if (!devicePrefsFit(data)) return false;
  prefs = { ...prefs, record: { ...prefs.record, data, dirty: true, updatedAt: new Date().toISOString() }, changed: new Set([...prefs.changed, key]) };
  if (key === 'view' || key === 'tab' || key === 'sidebarOpen') mirror(data);
  notify();
  scheduleSave();
  return true;
}

/** One entry of a per-tab map (camera, board): undefined removes it */
export function setDevicePrefEntry<K extends 'camera' | 'board'>(key: K, tabKey: string | null, value: DevicePrefs[K][string] | undefined): boolean {
  const map = { ...(getDevicePref(key) as Record<string, unknown>) };
  const k = tabKey ?? MAIN_TAB_KEY;
  if (value === undefined) delete map[k];
  else map[k] = value;
  return setDevicePref(key, map as DevicePrefs[K]);
}

/** The key of a plan tab in the per-tab maps (the main tab: «main») */
export const tabKeyOf = (tabUid: string | null): string => tabUid ?? MAIN_TAB_KEY;

/** A preference of this device as a React hook */
export function useDevicePref<K extends DevicePrefKey>(key: K): DevicePrefs[K] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => getDevicePref(key),
    () => getDevicePref(key),
  );
}

function scheduleSave(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushDevicePrefs();
  }, OFFLINE_SYNC.devicePrefsDebounceMs);
}

/** Saves now: on the device always, on the server when it can be reached */
export async function flushDevicePrefs(): Promise<void> {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const p = prefs;
  if (!p) return;
  try {
    await (await vault()).writePrefs(p.record);
  } catch {
    /* the device is full: the view stays in memory and on the server */
  }
  if (online && p.record.dirty) await pushPrefs();
}

async function pushPrefs(): Promise<void> {
  pushing ??= (async () => {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const p = prefs;
        if (!p || !p.record.dirty) return;
        const url = `/api/devices/${encodeURIComponent(p.deviceUuid)}/prefs/${encodeURIComponent(p.planUid)}`;
        try {
          const r = await requestJson<DevicePrefsResponse>('PUT', url, { version: p.record.version, data: p.record.data });
          adoptConfirmed(p, r.prefs, false);
          return;
        } catch (e) {
          if (e instanceof ApiError && e.code === 'device-prefs-conflict') {
            // Another tab of this device saved meanwhile: its record plus the keys changed here
            const fresh = await requestJson<DevicePrefsResponse>('GET', url);
            adoptConfirmed(p, fresh.prefs, true);
            continue;
          }
          return;
        }
      }
    } finally {
      pushing = null;
    }
  })();
  return pushing;
}

/** The server's record becomes the base; keys changed here in the meantime stay on top (`keepChanges`) */
function adoptConfirmed(p: ActivePrefs, server: DevicePrefsRecord, keepChanges: boolean): void {
  if (!prefs || prefs.deviceUuid !== p.deviceUuid || prefs.planUid !== p.planUid) return;
  const base = sanitizeDevicePrefs(server.data);
  const mine = prefs.record.data;
  const data = { ...base } as DevicePrefs;
  const changed = keepChanges ? prefs.changed : new Set<DevicePrefKey>([...prefs.changed].filter((k) => JSON.stringify(mine[k]) !== JSON.stringify(p.record.data[k])));
  for (const k of changed) (data as unknown as Record<string, unknown>)[k] = mine[k];
  const dirty = keepChanges || changed.size > 0;
  prefs = { ...prefs, record: { ...prefs.record, version: server.version, data, dirty, updatedAt: server.updatedAt ?? prefs.record.updatedAt }, changed };
  mirror(data);
  notify();
  void vault()
    .then((v) => v.writePrefs(prefs?.record ?? p.record))
    .catch(() => undefined);
}

/**
 * Opens the preferences of this device for a plan: the local record at once (offline too), then the
 * server's when it can be reached (the newer version wins; changes made offline are sent).
 */
export async function activateDevicePrefs(accountUid: string, planUid: string, deviceUuid: string, opts: { online: boolean }): Promise<void> {
  const key = prefsKey(accountUid, planUid, deviceUuid);
  online = opts.online;
  if (!prefs || prefs.record.key !== key) {
    const local = await (await vault()).readPrefs(key).catch(() => null);
    const record: DevicePrefsLocal = local ? { ...local, data: sanitizeDevicePrefs(local.data) } : { key, version: 0, data: { ...DEVICE_PREFS_DEFAULT, view: getState().device.view }, dirty: false, updatedAt: new Date().toISOString() };
    prefs = { accountUid, planUid, deviceUuid, record, changed: new Set(local?.dirty ? (Object.keys(local.data) as DevicePrefKey[]) : []) };
    mirror(record.data);
    notify();
  }
  if (!opts.online) return;
  await syncDevicePrefs();
}

/** Brings the record of this device up to date with the server (on reconnection too) */
export async function syncDevicePrefs(): Promise<void> {
  online = true;
  const p = prefs;
  if (!p) return;
  const url = `/api/devices/${encodeURIComponent(p.deviceUuid)}/prefs/${encodeURIComponent(p.planUid)}`;
  try {
    const r = await requestJson<DevicePrefsResponse>('GET', url);
    if (p.record.dirty) {
      adoptConfirmed(p, r.prefs, true);
      await pushPrefs();
    } else if (r.prefs.version >= p.record.version) adoptConfirmed(p, r.prefs, false);
  } catch {
    /* offline or not registered yet: the local record goes on */
  }
}

export function setDevicePrefsOnline(value: boolean): void {
  online = value;
  if (value && prefs?.record.dirty) void pushPrefs();
}

/**
 * The open tab disappeared or is no longer accessible: this device falls back to the main tab
 * (only here; the other devices keep theirs).
 */
export function ensureDeviceTab(): void {
  const s = getState();
  const tab = getDevicePref('tab');
  if (tab && !s.tabs.some((t) => t.uid === tab)) setDevicePref('tab', null);
  else if (s.prefs.tab && !s.tabs.some((t) => t.uid === s.prefs.tab)) update({ prefs: { ...s.prefs, tab: null } });
}

/** Tests: forget everything kept in memory */
export function resetDeviceForTests(): void {
  installation = null;
  resolving.clear();
  current = null;
  prefs = null;
  online = false;
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = null;
  pushing = null;
  listeners.clear();
}
