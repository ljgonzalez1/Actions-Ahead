import { NAVIGATION, UI_TIMING } from '@plan/config';
import type { CompiledPlan, TabInfo } from '@plan/core';
import { useSyncExternalStore } from 'react';
import { t } from '../i18n/index.ts';
import { inOpenTab, outsideTab, planOf } from './plan.ts';
import { getState, update } from './store.ts';
import type { AppState, Section, View } from './types.ts';

/**
 * REQ_NAVIGATE_ON_CREATE (and REQ_GRAPH_NEIGHBORS, REQ_CALENDAR_NODE, the search): one way to take the
 * person to a step by its uid, from anywhere (the calendar, the search, the editor, a menu, a node
 * just created). It opens the tab that shows its line (the main tab when none does), expands what
 * hides it (its collapsed line, and its groups through the registered expanders), shows the
 * diagram, centres and focuses the step and optionally opens its sheet; and it keeps where the person
 * was, so «back» returns there (tab, view, selection, open section and camera).
 *
 * A step that does not exist any more (deleted, renamed away, outside a shared link) is never a
 * blank screen: the call says why, and the person is told.
 */

export interface NavigateOptions {
  /** Open the sheet of the step (default true) */
  sheet?: boolean;
  /** Zoom close (default true) */
  zoom?: boolean;
  /** The list it was chosen in (the sheet offers to go back to it) */
  from?: Section;
  /** Stay in the current view (calendar, board) instead of the diagram */
  keepView?: boolean;
  /** Do not remember the place left (a navigation that is itself a «back») */
  noHistory?: boolean;
}

export type NavigateResult = { ok: true; id: string; tab: string | null; expanded: string[] } | { ok: false; reason: 'no-plan' | 'missing' | 'archived' | 'not-shared' };

/** What the controller needs from the rest of the app (the defaults call the real controllers) */
export interface NavigateEffects {
  openTab: (tab: string | null) => void;
  expandLine: (lineUid: string) => void | Promise<void>;
  setView: (view: View) => void;
  openNode: (id: string, opts: { sheet: boolean; zoom: boolean; from?: Section }) => void;
  openArchive: () => void;
  notify: (message: string) => void;
  /** Runs `fn` once the views had the time to show the new tab or view */
  later: (fn: () => void, ms: number) => void;
}

/** Expands the containers of a step (groups, sub-boxes) before it is focused; returns the uids it opened */
export type AncestorExpander = (stepUid: string, plan: CompiledPlan) => string[] | void;
const expanders: AncestorExpander[] = [];

/** For the groups of steps (REQ_SUBGOAL_*): open what contains a step before showing it */
export function registerAncestorExpander(fn: AncestorExpander): () => void {
  expanders.push(fn);
  return () => {
    const i = expanders.indexOf(fn);
    if (i >= 0) expanders.splice(i, 1);
  };
}

/** The camera of the diagram, to come back to the same view (the diagram registers it while mounted) */
export interface CameraBridge {
  get(): { x: number; y: number; k: number };
  set(v: { x: number; y: number; k: number }): void;
}
let camera: CameraBridge | null = null;
export const registerCamera = (c: CameraBridge | null): void => {
  camera = c;
};

/** The step the diagram must also give the keyboard focus to (the next time it centres it) */
let focusRequest: string | null = null;
export const takeFocusRequest = (id: string): boolean => {
  if (focusRequest !== id) return false;
  focusRequest = null;
  return true;
};

interface Place {
  view: View;
  tab: string | null;
  selected: string | null;
  sheetOpen: boolean;
  section: Section | null;
  camera: { x: number; y: number; k: number } | null;
  label: string;
}

let back: Place[] = [];
const listeners = new Set<() => void>();
let backSnapshot: { depth: number; label: string | null } = { depth: 0, label: null };
const emit = () => {
  backSnapshot = { depth: back.length, label: back[back.length - 1]?.label ?? null };
  for (const l of listeners) l();
};

/** The first tab (in their order) that shows a line; null: only the main tab does */
export function tabShowingLine(lineUid: string, tabs: readonly TabInfo[], lineTabs: Readonly<Record<string, readonly string[]>>): string | null {
  const own = lineTabs[lineUid] ?? [];
  return tabs.find((tab) => own.includes(tab.uid))?.uid ?? null;
}

function placeOf(s: AppState, plan: CompiledPlan | null): Place {
  const tabName = s.prefs.tab ? (s.tabs.find((x) => x.uid === s.prefs.tab)?.name ?? '') : '';
  const node = s.selected ? plan?.nodes[s.selected] : undefined;
  return { view: s.device.view, tab: s.prefs.tab, selected: s.selected, sheetOpen: s.sheetOpen, section: s.section, camera: camera?.get() ?? null, label: node?.title ?? tabName };
}

/** Where a step is and what must open to show it, without changing anything */
export function locateStep(s: Pick<AppState, 'data' | 'prefs' | 'lineTabs' | 'tabs' | 'lines' | 'share'>, uid: string): NavigateResult {
  const plan = planOf(s);
  if (!plan) return { ok: false, reason: 'no-plan' };
  const id = plan.uidToId[uid];
  const node = id ? plan.nodes[id] : undefined;
  if (!id || !node) return { ok: false, reason: 'missing' };
  const lane = plan.lanes.find((l) => l.id === node.lane);
  if (s.share && lane && lane.id === s.share.hiddenLine) return { ok: false, reason: 'not-shared' };
  if (lane?.archived) return { ok: false, reason: 'archived' };
  const tab = inOpenTab(node, outsideTab(s)) ? s.prefs.tab : lane ? tabShowingLine(lane.uid, s.tabs, s.lineTabs) : null;
  const expanded = lane && !lane.synthetic && s.lines[lane.uid]?.collapsed ? [lane.uid] : [];
  return { ok: true, id, tab, expanded };
}

let effects: NavigateEffects | null = null;
/** The controllers that open tabs, lines and views (set once by the shell; tests set fakes) */
export const setNavigateEffects = (e: NavigateEffects | null): void => {
  effects = e;
};

/** Takes the person to step `uid` (see the top of this file) */
export function navigateToUid(uid: string, opts: NavigateOptions = {}): NavigateResult {
  const s = getState();
  const fx = effects;
  const r = locateStep(s, uid);
  const m = t();
  if (!r.ok) {
    if (r.reason === 'archived') fx?.openArchive();
    if (r.reason !== 'no-plan') fx?.notify(m.areas.diagram.navigate[r.reason]);
    return r;
  }
  if (!fx) return r;
  const plan = planOf(s);
  if (!opts.noHistory) {
    back.push(placeOf(s, plan));
    if (back.length > NAVIGATION.backDepth) back = back.slice(-NAVIGATION.backDepth);
    emit();
  }
  const changesTab = r.tab !== s.prefs.tab;
  if (changesTab) fx.openTab(r.tab);
  for (const line of r.expanded) void fx.expandLine(line);
  const opened: string[] = [...r.expanded];
  if (plan) for (const ex of expanders) opened.push(...(ex(uid, plan) ?? []));
  const changesView = !opts.keepView && s.device.view !== 'diagram';
  if (changesView) fx.setView('diagram');
  focusRequest = r.id;
  const go = () => fx.openNode(r.id, { sheet: opts.sheet ?? true, zoom: opts.zoom ?? true, from: opts.from });
  // A new tab or view mounts its layout first; the diagram also follows the step while it moves
  if (changesTab || changesView || opened.length) fx.later(go, UI_TIMING.focusDelayMs);
  else go();
  return { ...r, expanded: opened };
}

/** By step key (what the diagram and the engine use) */
export function navigateToKey(id: string, opts: NavigateOptions = {}): NavigateResult {
  const uid = planOf(getState())?.nodes[id]?.uid;
  if (!uid) {
    effects?.notify(t().areas.diagram.navigate.missing);
    return { ok: false, reason: 'missing' };
  }
  return navigateToUid(uid, opts);
}

/** Back to where the person was before the last navigation; false when there is nowhere to go */
export function navigateBack(): boolean {
  const p = back.pop();
  emit();
  const fx = effects;
  if (!p || !fx) return false;
  const s = getState();
  if (p.tab !== s.prefs.tab) fx.openTab(p.tab);
  if (p.view !== s.device.view) fx.setView(p.view);
  const plan = planOf(s);
  const selected = p.selected && plan?.nodes[p.selected] ? p.selected : null;
  update({ selected, sheetOpen: p.sheetOpen && !!selected, section: p.section });
  const cam = p.camera;
  if (cam) fx.later(() => camera?.set(cam), UI_TIMING.focusDelayMs);
  return true;
}

export function clearNavigationHistory(): void {
  back = [];
  emit();
}

export function useNavigationBack(): { depth: number; label: string | null } {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => backSnapshot,
    () => backSnapshot,
  );
}
