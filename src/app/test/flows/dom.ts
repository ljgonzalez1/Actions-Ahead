import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';

/**
 * Helpers of the component tests of the flows area (jsdom, opted in per file with
 * `// @vitest-environment jsdom`): a language loaded, matchMedia, and rendering with act().
 */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** matchMedia answering `matches` for the queries listed (the rest: false); listeners kept to fire changes */
export function installMatchMedia(matching: Set<string> = new Set()) {
  const listeners = new Map<string, Set<(e: MediaQueryListEvent) => void>>();
  const mm = (query: string): MediaQueryList => {
    const set = listeners.get(query) ?? new Set();
    listeners.set(query, set);
    return {
      get matches() {
        return matching.has(query);
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => set.add(l),
      removeEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => set.delete(l),
      addListener: (l: (e: MediaQueryListEvent) => void) => set.add(l),
      removeListener: (l: (e: MediaQueryListEvent) => void) => set.delete(l),
      dispatchEvent: () => true,
    } as unknown as MediaQueryList;
  };
  vi.stubGlobal('matchMedia', mm);
  Object.defineProperty(window, 'matchMedia', { value: mm, configurable: true, writable: true });
  return {
    set(query: string, on: boolean) {
      if (on) matching.add(query);
      else matching.delete(query);
      for (const l of listeners.get(query) ?? []) l({ matches: on, media: query } as MediaQueryListEvent);
    },
  };
}

/** Loads a language (the locale hint is not asked: fetch answers 404 unless a test replaces it) */
export async function loadLanguage(code: 'en_US' | 'es_CL' = 'en_US') {
  try {
    localStorage.setItem('ap:locale', code);
  } catch {
    /* no storage */
  }
  const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetchMock);
  const i18n = await import('../../src/i18n/index.ts');
  await i18n.initLocale();
  await i18n.setLocale(code);
  return i18n;
}

export interface Mounted {
  root: Root;
  container: HTMLElement;
  unmount: () => Promise<void>;
}

export async function mount(el: ReactElement): Promise<Mounted> {
  let host = document.getElementById('root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'root';
    document.body.appendChild(host);
  }
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(el));
  return {
    root,
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

export async function click(el: Element | null | undefined) {
  if (!el) throw new Error('Nothing to click');
  await act(async () => {
    (el as HTMLElement).click();
  });
}

export async function key(el: Element | null | undefined, k: string, init: KeyboardEventInit = {}) {
  if (!el) throw new Error('Nothing to press keys on');
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
  });
}

/** Sets the value of a text field the way React notices it */
export async function type(el: Element | null | undefined, value: string) {
  if (!el) throw new Error('Nothing to type in');
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

export const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

/** Every button whose text (or accessible name) contains `text` */
export function buttonByText(text: string, scope: ParentNode = document): HTMLButtonElement | null {
  return [...scope.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(text) || b.getAttribute('aria-label') === text) ?? null;
}

export const dialogs = () => [...document.querySelectorAll('[role="dialog"]')] as HTMLElement[];
