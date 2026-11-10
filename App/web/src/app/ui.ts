import { UI_TIMING } from '@plan/config';
import { t } from '../i18n/index.ts';
import { announce } from '../lib/announce.ts';
import { ApiError } from './api.ts';
import { DEFAULT_DIAGRAM_PREFERENCES, unfoldAncestors, type DiagramPreferences } from './diagramPreferences.ts';
import { locateNode } from './nodeIndex.ts';
import { saveDevice } from './prefs.ts';
import { getState, update } from './store.ts';
import type { Dialog, EditorTarget, ErrorInfo, Section, Snack, View } from './types.ts';

/** Interface actions: side bar, sheets, dialogs, notices */

let snackSeq = 0;
let snackTimer: number | null = null;

export function showSnack(message: string, action?: Snack['action'], tone: Snack['tone'] = 'neutral'): void {
  const id = ++snackSeq;
  update({ snack: { id, message, action, tone } });
  announce(message);
  if (snackTimer !== null) clearTimeout(snackTimer);
  snackTimer = window.setTimeout(
    () => {
      if (getState().snack?.id === id) update({ snack: null });
    },
    tone === 'neutral' ? UI_TIMING.snackMs : UI_TIMING.snackErrorMs,
  );
}

export const hideSnack = (): void => update({ snack: null });

/** Any error → an explanation in layers (localized by its code) */
export function errorInfo(e: unknown): ErrorInfo {
  if (e instanceof ApiError) return { code: e.code, params: e.extra.params ?? {}, message: e.message, detail: e.extra.detail, llm: e.extra.llm, issues: e.extra.issues };
  return { code: 'unknown', params: {}, message: e instanceof Error ? e.message : String(e) };
}

/** The sentence of an error in the user's language */
export function errorText(e: unknown): string {
  const info = errorInfo(e);
  if (info.code === 'unknown') return t().common.unknownError;
  return t().errors[info.code](info.params);
}

export function showError(e: unknown, title: string): void {
  openDialog({ kind: 'error', title, error: errorInfo(e) });
}

/**
 * A change that failed. Conflicts with another device open the dialog that reloads; a change
 * not confirmed in time (or without connection) is a short notice: it was not made.
 */
export function changeFailed(e: unknown, title: string): void {
  if (e instanceof ApiError && (e.code === 'state-conflict' || e.code === 'plan-conflict')) {
    openDialog({ kind: 'conflict' });
    return;
  }
  if (e instanceof ApiError && (e.network || e.status === 429 || e.status === 413 || e.status === 415)) showSnack(errorText(e), undefined, 'error');
  else showError(e, title);
}

export function openDialog(dialog: Dialog): void {
  update({ dialog });
}

export const closeDialog = (): void => update({ dialog: null });

export function confirmAction(opts: Omit<Extract<Dialog, { kind: 'confirm' }>, 'kind'>): void {
  openDialog({ kind: 'confirm', ...opts });
}

export function setKanban(kanban: boolean): void {
  const device = { ...getState().device, view: 'board' as const, kanban };
  update({ device });
  saveDevice(device, getState().session?.uid, getState().meta?.planUid);
}

export function setView(view: View): void {
  const device = { ...getState().device, view };
  update({ device });
  saveDevice(device, getState().session?.uid, getState().meta?.planUid);
}

export function setAdvancedEditor(advancedEditor: boolean): void {
  const state = getState();
  const device = { ...state.device, advancedEditor };
  update({ device });
  saveDevice(device, state.session?.uid, state.meta?.planUid);
}

export function changeDiagramPreferences(change: (current: DiagramPreferences) => DiagramPreferences): void {
  const state = getState();
  const current = state.device.diagram ?? DEFAULT_DIAGRAM_PREFERENCES;
  const diagram = change(current);
  if (diagram === current) return;
  const device = { ...state.device, diagram };
  update({ device });
  if (!state.share) saveDevice(device, state.session?.uid, state.meta?.planUid);
}

export function toggleDiagramGroup(uid: string): void {
  const plan = getState().data?.plan;
  const id = plan?.uidToId[uid];
  if (!id || !plan?.groups?.children[id]?.length) return;
  changeDiagramPreferences((current) => ({
    ...current,
    foldedGroups: current.foldedGroups.includes(uid)
      ? current.foldedGroups.filter((group) => group !== uid)
      : [...current.foldedGroups, uid],
  }));
}

/** Opens a section of the side bar (or closes it when it is the open one) */
export function toggleSection(section: Section): void {
  const s = getState();
  const next = s.section === section ? null : section;
  update({ section: next, sheetOpen: next ? false : s.sheetOpen });
}

export const closeSection = (): void => update({ section: null });

export function setTab(tab: string | null): void {
  const s = getState();
  const device = { ...s.device, tab };
  update({ device, prefs: { ...s.prefs, tab } });
  if (!s.share) saveDevice(device, s.session?.uid, s.meta?.planUid);
}

export function setSidebar(open: boolean): void {
  const device = { ...getState().device, sidebarOpen: open };
  update({ device });
  saveDevice(device, getState().session?.uid, getState().meta?.planUid);
}

let focusSeq = 0;

/** Selects a step: centres it in the diagram and (optionally) opens its sheet */
/** When the sheet of a step was last opened (its backdrop ignores the click of the same tap) */
export let sheetOpenedAt = 0;

/**
 * Selects a step (and opens its sheet). `from`: the list it was chosen in; the sheet then offers
 * to go back there, where the list is as it was (APP_VOLVER, APP_SCROLL).
 */
export function openNode(id: string, opts: { sheet?: boolean; zoom?: boolean; from?: Section; reveal?: boolean } = {}): void {
  const plan = getState().data?.plan;
  if (plan) changeDiagramPreferences((current) => {
    const foldedGroups = unfoldAncestors(plan, id, current.foldedGroups);
    return foldedGroups === current.foldedGroups ? current : { ...current, foldedGroups };
  });
  const sheet = opts.sheet ?? true;
  if (sheet) sheetOpenedAt = performance.now();
  update({ selected: id, sheetOpen: sheet, sheetFrom: sheet ? (opts.from ?? null) : null, focus: { id, zoom: opts.zoom ?? false, seq: ++focusSeq, reveal: opts.reveal }, section: sheet ? null : getState().section });
}

export function openNodeByUid(uid: string, { sheet = true, from }: { sheet?: boolean; from?: Section } = {}): boolean {
  const state = getState();
  const plan = state.data?.plan;
  const target = plan && !state.share ? locateNode(plan, uid, state.prefs.tab, state) : null;
  if (!plan || !target) {
    showSnack(t().errors['step-not-found']({}), undefined, 'error');
    return false;
  }
  if (target.tab !== state.prefs.tab) setTab(target.tab);
  if (state.device.view !== 'diagram') setView('diagram');
  if (!sheet) closeSection();
  openNode(target.id, { sheet, zoom: true, from, reveal: true });
  return true;
}

/** Back from the sheet to the list it was opened from (the step stays selected) */
export function backToList(): void {
  const from = getState().sheetFrom ?? 'next';
  update({ sheetOpen: false, sheetFrom: null, section: from });
}

/** Where each list of the side panel was scrolled (it is drawn again at the same place) */
const panelScroll = new Map<string, number>();
export const rememberScroll = (key: string, top: number): void => void panelScroll.set(key, top);
export const scrollOf = (key: string): number => panelScroll.get(key) ?? 0;

export function showOnDiagram(id: string): void {
  const s = getState();
  const node = s.data?.plan.nodes[id];
  if (!s.share && node && node.kind !== 'start') {
    openNodeByUid(node.uid, { sheet: false });
    return;
  }
  setView('diagram');
  update({ selected: id, sheetOpen: false, focus: { id, zoom: true, seq: ++focusSeq }, section: null });
}

export const closeSheet = (): void => update({ sheetOpen: false, sheetFrom: null });
export const clearSelection = (): void => update({ sheetOpen: false, sheetFrom: null, selected: null, multiSelection: [] });
export const requestFit = (): void => update((s) => ({ fitSeq: s.fitSeq + 1 }));

export function openEditor(target: EditorTarget): void {
  update({ editor: target, section: null });
}

export const closeEditor = (): void => update({ editor: null });

/** Marks something as waiting for the server (a spinner on the station, disabled buttons) */
export function setBusy(uid: string, what: 'check' | 'edit' | 'upload' | null): void {
  update((s) => {
    const busy = { ...s.busy };
    if (what) busy[uid] = what;
    else delete busy[uid];
    return { busy };
  });
}

/** A long change: the screen shows a loading veil until it ends */
export async function working<T>(label: string, fn: () => Promise<T>): Promise<T> {
  update({ working: label });
  try {
    return await fn();
  } finally {
    update({ working: null });
  }
}
