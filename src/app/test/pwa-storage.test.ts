// @vitest-environment jsdom
import { OFFLINE } from '@plan/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepStoragePersistent, purgeUserCaches, resetStoragePersistenceForTests } from '../src/app/pwa.ts';
import { serviceWorkerSource, siteFiles } from '../vite/sw-source.ts';
import { createElement } from 'react';
import { act } from 'react';
import { loadLanguage, mount } from './flows/dom.ts';

/**
 * The room of the PWA goes to the site, the copy of the plan and the thumbnails, never to the
 * original files: the whole site of a version is installed (viewers and administration included),
 * thumbnails are kept with limits and erased on sign-out, the original files always come from the
 * network, and the browser is asked to keep this storage.
 */

const ORIGIN = 'https://plan.example.com';
const UID = 'a'.repeat(64);

/** A Cache Storage in memory (insertion order = least recently used first, as the worker expects) */
class MemoryCache {
  readonly entries = new Map<string, Response>();
  private key(r: RequestInfo | URL): string {
    return new URL(typeof r === 'string' ? r : r instanceof URL ? r.href : r.url, ORIGIN).href;
  }
  async match(r: RequestInfo | URL): Promise<Response | undefined> {
    return this.entries.get(this.key(r))?.clone();
  }
  async put(r: RequestInfo | URL, res: Response): Promise<void> {
    const k = this.key(r);
    this.entries.delete(k);
    this.entries.set(k, res);
  }
  async delete(r: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(this.key(r));
  }
  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((u) => new Request(u));
  }
  async addAll(list: string[]): Promise<void> {
    for (const u of list) this.entries.set(this.key(u), new Response(`file ${u}`));
  }
}

function memoryCaches() {
  const stores = new Map<string, MemoryCache>();
  return {
    stores,
    async open(name: string) {
      let c = stores.get(name);
      if (!c) {
        c = new MemoryCache();
        stores.set(name, c);
      }
      return c;
    },
    async delete(name: string) {
      return stores.delete(name);
    },
    async keys() {
      return [...stores.keys()];
    },
    async match(r: RequestInfo | URL) {
      for (const c of stores.values()) {
        const hit = await c.match(r);
        if (hit) return hit;
      }
      return undefined;
    },
  };
}

type Handler = (event: Record<string, unknown>) => void;

/** Runs the generated worker against an in-memory Cache Storage and a fake network */
function startWorker(precache: string[]) {
  const handlers = new Map<string, Handler>();
  const caches = memoryCaches();
  const network = vi.fn(async (r: RequestInfo | URL) => new Response(`network ${typeof r === 'string' ? r : r instanceof URL ? r.href : r.url}`, { status: 200 }));
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, h: Handler) => handlers.set(type, h),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => []), openWindow: vi.fn() },
    registration: { showNotification: vi.fn() },
  };
  new Function('self', 'caches', 'fetch', serviceWorkerSource('build-2', precache))(self, caches, network);
  /** Dispatches an event; resolves with what it answered and after everything it waits for */
  const dispatch = async (type: string, extra: Record<string, unknown> = {}) => {
    const waits: Array<Promise<unknown>> = [];
    const answered: { value: Promise<Response> | null } = { value: null };
    const event = { ...extra, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<Response>) => (answered.value = p) };
    handlers.get(type)?.(event);
    const res: Response | null = answered.value ? await answered.value : null;
    // waitUntil may be called while answering: wait until nothing new is pending
    for (let done = 0; done < waits.length; ) {
      const batch = waits.slice(done);
      done = waits.length;
      await Promise.all(batch);
    }
    return res;
  };
  const get = (path: string) => dispatch('fetch', { request: new Request(new URL(path, ORIGIN).href) });
  return { caches, network, dispatch, get };
}

describe('the whole site of a version is installed', () => {
  it('every file of the build and of public/, without compressed copies, maps or the generated files', () => {
    const files = siteFiles(
      ['assets/index-1.js', 'assets/index-1.css', 'assets/pdf-2.js', 'assets/AdminApp-3.js', 'assets/ShareApp-4.js', 'assets/dotlottie-5.wasm', 'assets/webp_enc-6.js', 'assets/index-1.js.map', 'sw.js', 'version.json', 'seo.json'],
      ['login/hero.webp', 'screens/diagram.webp', 'og-image.jpg', 'icons/dark/icon-192.png', 'icons/glass/icon-512.png', 'manifest.webmanifest', 'assets/index-1.js.gz', 'assets/index-1.js.br'],
    );
    expect(files).toEqual([
      '/assets/AdminApp-3.js',
      '/assets/ShareApp-4.js',
      '/assets/dotlottie-5.wasm',
      '/assets/index-1.css',
      '/assets/index-1.js',
      '/assets/pdf-2.js',
      '/assets/webp_enc-6.js',
      '/icons/dark/icon-192.png',
      '/icons/glass/icon-512.png',
      '/index.html',
      '/login/hero.webp',
      '/manifest.webmanifest',
      '/og-image.jpg',
      '/screens/diagram.webp',
      '/theme-init.js',
    ]);
  });

  it('installs them all at once, and the files of the user earlier versions kept are erased on activation', async () => {
    const w = startWorker(['/index.html', '/assets/pdf-2.js', '/screens/diagram.webp']);
    const legacy = await w.caches.open(`${OFFLINE.cachePrefix}-files`);
    await legacy.put(`${ORIGIN}/api/attachments/${UID}`, new Response('original'));
    // The previous version (build-1) keeps its files; an older one (build-0) goes
    const meta = await w.caches.open(`${OFFLINE.cachePrefix}-meta`);
    await meta.put('/__versions', new Response(JSON.stringify(['build-1'])));
    await w.caches.open(`${OFFLINE.cachePrefix}-app-build-1`);
    await w.caches.open(`${OFFLINE.cachePrefix}-app-build-0`);
    await w.dispatch('install');
    expect([...(w.caches.stores.get(`${OFFLINE.cachePrefix}-app-build-2`)?.entries.keys() ?? [])]).toEqual([`${ORIGIN}/index.html`, `${ORIGIN}/assets/pdf-2.js`, `${ORIGIN}/screens/diagram.webp`]);
    await w.dispatch('activate');
    const names = [...w.caches.stores.keys()];
    expect(names).toContain(`${OFFLINE.cachePrefix}-app-build-2`);
    expect(names).not.toContain(`${OFFLINE.cachePrefix}-files`);
    expect(names).toContain(`${OFFLINE.cachePrefix}-app-build-1`);
    expect(names).not.toContain(`${OFFLINE.cachePrefix}-app-build-0`);
    expect(names).toContain(`${OFFLINE.cachePrefix}-meta`);
  });
});

describe('files of the steps', () => {
  it('the original always comes from the network and is never kept', async () => {
    const w = startWorker(['/index.html']);
    expect(await w.get(`/api/attachments/${UID}`)).toBeNull();
    expect(await w.get(`/api/v2/attachments/${UID}?media=key`)).toBeNull();
    expect(w.network).not.toHaveBeenCalled();
    expect([...w.caches.stores.keys()].some((k) => k.includes('-files'))).toBe(false);
  });

  it('the thumbnail is kept under one key whatever the address of the API, and served from the device afterwards', async () => {
    const w = startWorker(['/index.html']);
    const first = await w.get(`/api/v2/attachments/${UID}/thumb?media=key`);
    expect(await first?.text()).toContain('/api/v2/attachments/');
    expect(w.network).toHaveBeenCalledTimes(1);
    const thumbs = w.caches.stores.get(`${OFFLINE.cachePrefix}-thumbs`);
    expect([...(thumbs?.entries.keys() ?? [])]).toEqual([`${ORIGIN}/api/attachments/${UID}/thumb`]);
    const again = await w.get(`/api/attachments/${UID}/thumb`);
    expect(await again?.text()).toContain('/api/v2/attachments/');
    expect(w.network).toHaveBeenCalledTimes(1);
    // Signing out erases them
    await w.dispatch('message', { data: 'PURGE_USER' });
    expect(w.caches.stores.has(`${OFFLINE.cachePrefix}-thumbs`)).toBe(false);
  });

  it('keeps at most the configured number of thumbnails (the least recently used go first)', async () => {
    const w = startWorker(['/index.html']);
    const thumbs = await w.caches.open(`${OFFLINE.cachePrefix}-thumbs`);
    for (let i = 0; i < OFFLINE.thumbCacheMaxEntries; i++) await thumbs.put(`${ORIGIN}/api/attachments/${String(i).padStart(64, '0')}/thumb`, new Response('t'));
    await w.get(`/api/attachments/${UID}/thumb`);
    const keys = [...thumbs.entries.keys()];
    expect(keys).toHaveLength(OFFLINE.thumbCacheMaxEntries);
    expect(keys[0]).toBe(`${ORIGIN}/api/attachments/${String(1).padStart(64, '0')}/thumb`);
    expect(keys.at(-1)).toBe(`${ORIGIN}/api/attachments/${UID}/thumb`);
  });
});

describe('the browser is asked to keep the storage', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'storage');
  beforeEach(() => resetStoragePersistenceForTests());
  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'storage', original);
    else Reflect.deleteProperty(navigator, 'storage');
  });
  const withStorage = (storage: unknown) => Object.defineProperty(navigator, 'storage', { value: storage, configurable: true });

  it('asks once a session, and not when it is already persistent', async () => {
    const persist = vi.fn(async () => true);
    withStorage({ persisted: vi.fn(async () => false), persist });
    expect(await keepStoragePersistent()).toBe(true);
    expect(await keepStoragePersistent()).toBeNull();
    expect(persist).toHaveBeenCalledTimes(1);
    resetStoragePersistenceForTests();
    const persist2 = vi.fn(async () => true);
    withStorage({ persisted: vi.fn(async () => true), persist: persist2 });
    expect(await keepStoragePersistent()).toBe(true);
    expect(persist2).not.toHaveBeenCalled();
  });

  it('a refusal, a browser without the API or a failure are answered without throwing', async () => {
    withStorage({ persisted: vi.fn(async () => false), persist: vi.fn(async () => false) });
    expect(await keepStoragePersistent()).toBe(false);
    resetStoragePersistenceForTests();
    withStorage({});
    expect(await keepStoragePersistent()).toBeNull();
    resetStoragePersistenceForTests();
    withStorage({ persist: vi.fn(async () => Promise.reject(new Error('denied'))) });
    expect(await keepStoragePersistent()).toBeNull();
  });
});

describe('signing out', () => {
  it('erases the thumbnails kept on the device and tells the worker', async () => {
    const caches = memoryCaches();
    await caches.open(`${OFFLINE.cachePrefix}-thumbs`);
    await caches.open(`${OFFLINE.cachePrefix}-app-x`);
    vi.stubGlobal('caches', caches);
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', { value: { controller: { postMessage } }, configurable: true });
    await purgeUserCaches();
    expect([...caches.stores.keys()]).toEqual([`${OFFLINE.cachePrefix}-app-x`]);
    expect(postMessage).toHaveBeenCalledWith('PURGE_USER');
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });
});

describe('a file of a step offline', () => {
  it('says it opens online (the original is not on the device); online it says nothing', async () => {
    const i18n = await loadLanguage('en_US');
    const store = await import('../src/app/store.ts');
    const { FileAvailability } = await import('../src/views/offline/FileAvailability.tsx');
    await act(async () => store.update({ conn: 'offline' }));
    const off = await mount(createElement(FileAvailability));
    expect(off.container.textContent).toBe(i18n.t().areas.offline.fileOnline);
    await off.unmount();
    await act(async () => store.update((st) => ({ conn: 'live', offline: { ...st.offline, source: 'server' as const } })));
    const on = await mount(createElement(FileAvailability));
    expect(on.container.textContent).toBe('');
    await on.unmount();
    vi.unstubAllGlobals();
  });
});
