import { OFFLINE } from '@plan/config';

/**
 * Preferences of THIS device used by the diagram area (shortcut bindings, order of the lines):
 * they never travel to the account (AP2_VISTA_DISPOSITIVO: another device keeps its own).
 *
 * Integration point: the offline area builds the per-device preferences of v0.8.1 (a stable device
 * UUID, stored with the account). Until then this adapter keeps them in localStorage; swapping the
 * backend is one call to `setDevicePrefsBackend` and nothing else changes for the callers.
 */

export interface DevicePrefsBackend {
  read(key: string): string | null;
  write(key: string, value: string): void;
  remove(key: string): void;
}

const PREFIX = `${OFFLINE.settingsKey}:device:`;

/** localStorage, failing softly (private mode, full storage, blocked cookies: kept in memory) */
export function localStorageBackend(): DevicePrefsBackend {
  const memory = new Map<string, string>();
  const storage = (): Storage | null => {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  };
  return {
    read: (key) => {
      try {
        return storage()?.getItem(PREFIX + key) ?? memory.get(key) ?? null;
      } catch {
        return memory.get(key) ?? null;
      }
    },
    write: (key, value) => {
      memory.set(key, value);
      try {
        storage()?.setItem(PREFIX + key, value);
      } catch {
        /* kept in memory only */
      }
    },
    remove: (key) => {
      memory.delete(key);
      try {
        storage()?.removeItem(PREFIX + key);
      } catch {
        /* nothing stored */
      }
    },
  };
}

let backend: DevicePrefsBackend = localStorageBackend();

/** Replaces where the preferences of this device are kept (the offline area, tests) */
export function setDevicePrefsBackend(next: DevicePrefsBackend): void {
  backend = next;
}

/** A preference of this device, checked by `parse` (anything unreadable gives the fallback) */
export function readDevicePref<T>(key: string, parse: (raw: unknown) => T | null, fallback: T): T {
  const raw = backend.read(key);
  if (raw === null) return fallback;
  try {
    return parse(JSON.parse(raw) as unknown) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeDevicePref(key: string, value: unknown): void {
  try {
    backend.write(key, JSON.stringify(value));
  } catch {
    /* a value that cannot be written is kept by the caller only */
  }
}

export const removeDevicePref = (key: string): void => backend.remove(key);
