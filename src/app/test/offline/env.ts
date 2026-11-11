import 'fake-indexeddb/auto';

/**
 * A browser for the tests of the offline layer (node + fake-indexeddb): window, document,
 * navigator, localStorage and matchMedia, enough for the modules of app/src/app/offline. Import it
 * first in a test file (before any module of the app).
 */

const g = globalThis as unknown as Record<string, unknown>;

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? (this.map.get(k) as string) : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  get length(): number {
    return this.map.size;
  }
}

const listeners = new Map<string, Array<() => void>>();
export const fakeDocument = {
  visibilityState: 'visible' as 'visible' | 'hidden',
  addEventListener: (type: string, fn: () => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
  removeEventListener: () => undefined,
  documentElement: {
    lang: 'en',
    dir: 'ltr',
    style: { setProperty: () => undefined, getPropertyValue: () => '' },
    dataset: {},
    setAttribute: () => undefined,
    getAttribute: () => null,
    classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined },
  },
  querySelectorAll: () => [],
  getElementById: () => null,
};

export const fakeNavigator: { onLine: boolean; locks?: unknown; userAgent: string } = { onLine: true, userAgent: 'node' };

g['window'] = globalThis;
g['document'] = fakeDocument;
Object.defineProperty(globalThis, 'navigator', { value: fakeNavigator, configurable: true, writable: true });
g['localStorage'] = new MemoryStorage();
g['sessionStorage'] = new MemoryStorage();
g['addEventListener'] = () => undefined;
g['removeEventListener'] = () => undefined;
g['matchMedia'] = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
g['requestAnimationFrame'] = (fn: () => void) => setTimeout(fn, 0);
