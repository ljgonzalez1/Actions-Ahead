import { useRef, useSyncExternalStore } from 'react';
import { loadDevice, loadPrefs } from './prefs.ts';
import type { AppState, OfflineState } from './types.ts';

/**
 * Single state store (observable). Controllers call `update`; views subscribe to a part with
 * `useStore(selector)` and render again only when that part changes (by reference).
 */

type Listener = () => void;

class Store<S> {
  private listeners = new Set<Listener>();

  constructor(private state: S) {}

  get = (): S => this.state;

  update = (patch: Partial<S> | ((s: S) => Partial<S>)): void => {
    const p = typeof patch === 'function' ? patch(this.state) : patch;
    let changed = false;
    for (const k of Object.keys(p) as Array<keyof S>) if (!Object.is(p[k], this.state[k])) changed = true;
    if (!changed) return;
    this.state = { ...this.state, ...p };
    for (const l of this.listeners) l();
  };

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
}

export const initialOffline = (): OfflineState => ({ source: null, copyAt: null, pending: 0, queue: 'idle', review: null, reviewElapsedMs: null, problem: null, localUids: {}, storage: 'ok', refreshing: false });

export const initialState = (): AppState => ({
  offline: initialOffline(),
  boot: 'starting',
  config: null,
  session: undefined,
  conn: 'checking',
  offlineSavedAt: null,
  offlineAnchor: null,
  offlineCount: 0,
  offlineReview: false,
  offlineProjection: {},
  connNotice: null,
  meta: null,
  data: null,
  nodes: {},
  lines: {},
  tabs: [],
  lineTabs: {},
  attachments: [],
  storage: null,
  head: null,
  busy: {},
  working: null,
  prefs: loadPrefs(),
  device: loadDevice(),
  section: null,
  selected: null,
  multiSelection: [],
  sheetOpen: false,
  sheetFrom: null,
  focus: null,
  dialog: null,
  editor: null,
  snack: null,
  nowMs: Date.now(),
  fitSeq: 0,
  pushEnabled: false,
  installPrompt: false,
  updateReady: false,
  celebrate: null,
  admin: null,
  share: null,
  practice: null,
});

export const store = new Store<AppState>(initialState());

/** Same value for a view: same reference, or arrays / plain objects with the same items */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b) || Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

/**
 * A part of the state for a view. A selector that builds a new array or object on every call
 * («?? []», «.filter(…)») would make React render forever: a result equal to the previous one
 * (same items) keeps the previous reference, so the view only renders when something changed.
 */
export function useStore<T>(selector: (s: AppState) => T): T {
  const last = useRef<{ value: T } | null>(null);
  const read = (): T => {
    const next = selector(store.get());
    const prev = last.current;
    if (prev && shallowEqual(prev.value, next)) return prev.value;
    last.current = { value: next };
    return next;
  };
  return useSyncExternalStore(store.subscribe, read, read);
}

const EMPTY: readonly unknown[] = Object.freeze([]);
/** The same empty list every time (for selectors: «s.list ?? none<string>()») */
export function none<T>(): readonly T[] {
  return EMPTY as readonly T[];
}

export const getState = store.get;
export const update = store.update;
