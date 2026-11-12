import { evaluatePlan, type AttachmentMeta, type CompiledPlan, type Evaluation, type LineState, type NodeRecord, type PlanNode, type PlanResponse, type StateMap, type StorageUsage, type TabInfo, type VersionedLineState, type VersionedRecord } from '@plan/core';
import { loadPlanDocument, type PlanDocument } from '@plan/core/file';
import { getState, update, useStore } from './store.ts';
import type { AppState, PlanData } from './types.ts';

/**
 * The plan in the client: the stored document (as the server sends it) compiled with the same
 * engine the server uses, plus the progress. Derived data (the plan by keys, its evaluation for
 * «now») is memoized by its inputs so views can ask for it freely.
 */

export function compile(document: PlanDocument, issues: PlanResponse['issues']): PlanData | null {
  // The stored plan is always read: limits apply to new changes (the server checks them too)
  const r = loadPlanDocument(document, { maxSteps: Number.POSITIVE_INFINITY });
  if (!r.definition || !r.plan || !r.document) return null;
  return { document: r.document, definition: r.definition, plan: r.plan, issues };
}

/*
 * The confirmed copy and what the screen shows (v0.8.1, AP2_OFFLINE_COLA). The server-confirmed state of
 * the plan is kept apart (`confirmed`); the store shows it plus the changes saved on this device and
 * not confirmed yet (the projection of the offline queue, see offline/queue.ts). With nothing
 * pending both are the same objects. Every confirmed change (a snapshot, an edit, progress, lines,
 * tabs, files) goes through these functions, so the copy kept for offline use never contains a
 * local change, and a local change is always drawn on top of the latest confirmed data.
 */

export interface ConfirmedPlan {
  response: PlanResponse;
  data: PlanData | null;
}

/** The projection of the pending changes (null: nothing pending) */
export type Projector = (confirmed: ConfirmedPlan, nowMs: number) => { data: PlanData | null; nodes: Record<string, VersionedRecord>; localUids: Readonly<Record<string, true>> } | null;

let confirmed: ConfirmedPlan | null = null;
let projector: Projector | null = null;
const confirmedListeners = new Set<(c: ConfirmedPlan) => void>();
const NO_LOCAL: Readonly<Record<string, true>> = Object.freeze({});

/** The confirmed copy (what the server acknowledged; never a local change) */
export const confirmedPlan = (): ConfirmedPlan | null => confirmed;

export function setProjector(p: Projector | null): void {
  projector = p;
}

/** Called after every confirmed change (the offline copy is saved from here) */
export function onConfirmedChange(l: (c: ConfirmedPlan) => void): () => void {
  confirmedListeners.add(l);
  return () => confirmedListeners.delete(l);
}

/** Draws the confirmed copy plus the pending changes */
export function reproject(): void {
  const c = confirmed;
  if (!c) return;
  const s = getState();
  const projected = projector?.(c, s.nowMs) ?? null;
  const localUids = projected?.localUids ?? NO_LOCAL;
  update({ data: projected?.data ?? c.data, nodes: projected?.nodes ?? c.response.nodes, offline: s.offline.localUids === localUids ? s.offline : { ...s.offline, localUids } });
}

function changed(): void {
  reproject();
  if (confirmed) for (const l of confirmedListeners) l(confirmed);
}

/** Everything the account has, as GET /api/plan sends it */
export function applySnapshot(r: PlanResponse): void {
  const data = compile(r.document, r.issues);
  confirmed = { response: r, data };
  update({
    meta: { rev: r.rev, hash: r.hash, updatedAt: r.updatedAt, planUid: r.document.plan.uid, backup: r.backup },
    lines: r.lines,
    tabs: [...r.tabs].sort((a, b) => a.position - b.position),
    lineTabs: r.lineTabs,
    attachments: r.attachments,
    storage: r.storage,
    head: { seq: r.seq, hash: r.seqHash },
  });
  changed();
  // A tab that no longer exists falls back to the main tab
  const tab = getState().prefs.tab;
  if (tab && !r.tabs.some((t) => t.uid === tab)) update((s) => ({ prefs: { ...s.prefs, tab: null } }));
}

/** A new confirmed document after an edit (this device's or another one's) */
export function applyDocument(document: PlanDocument, rev: number): void {
  const s = getState();
  if (!confirmed || !s.meta) return;
  const data = compile(document, confirmed.data?.issues ?? []);
  if (!data) return;
  const updatedAt = new Date().toISOString();
  confirmed = { response: { ...confirmed.response, document, rev, updatedAt }, data };
  update({ meta: { ...s.meta, rev, planUid: document.plan.uid, updatedAt } });
  changed();
}

export function mergeRecords(records: Record<string, VersionedRecord>): void {
  if (!confirmed) return;
  const nodes = { ...confirmed.response.nodes };
  for (const [uid, rec] of Object.entries(records)) if (!nodes[uid] || nodes[uid].version <= rec.version) nodes[uid] = rec;
  confirmed = { ...confirmed, response: { ...confirmed.response, nodes } };
  changed();
}

export function mergeLines(records: Record<string, VersionedLineState>): void {
  update((s) => {
    const lines = { ...s.lines };
    for (const [uid, rec] of Object.entries(records)) if (!lines[uid] || lines[uid].version <= rec.version) lines[uid] = rec;
    return { lines };
  });
  if (confirmed) {
    confirmed = { ...confirmed, response: { ...confirmed.response, lines: getState().lines } };
    changed();
  }
}

/** The tabs of the plan and the tabs of every line (confirmed by the server) */
export function setTabs(tabs: TabInfo[], lineTabs: Record<string, string[]>): void {
  const sorted = [...tabs].sort((a, b) => a.position - b.position);
  update({ tabs: sorted, lineTabs });
  if (confirmed) {
    confirmed = { ...confirmed, response: { ...confirmed.response, tabs: sorted, lineTabs } };
    changed();
  }
}

/** The files of the plan and the storage used (confirmed by the server) */
export function setFiles(attachments: AttachmentMeta[], storage: StorageUsage | null): void {
  update({ attachments, ...(storage ? { storage } : {}) });
  if (confirmed) {
    confirmed = { ...confirmed, response: { ...confirmed.response, attachments, ...(storage ? { storage } : {}) } };
    changed();
  }
}

/** Nothing on screen any more (signing out, another account) */
export function forgetPlan(): void {
  confirmed = null;
}

/* ───────────── Derived (memoized) ───────────── */

let keyCache: { plan: CompiledPlan | null; nodes: unknown; out: StateMap } = { plan: null, nodes: null, out: {} };

/** Progress by step key (the engine works with keys; the server with uids) */
export function stateByKey(plan: CompiledPlan, nodes: Record<string, NodeRecord>): StateMap {
  if (keyCache.plan === plan && keyCache.nodes === nodes) return keyCache.out;
  const out: Record<string, NodeRecord> = {};
  for (const [uid, rec] of Object.entries(nodes)) {
    const key = plan.uidToId[uid];
    if (key) out[key] = rec;
  }
  keyCache = { plan, nodes, out };
  return out;
}

let lineCache: { plan: CompiledPlan | null; lines: unknown; out: Record<string, LineState> } = { plan: null, lines: null, out: {} };

export function linesByKey(plan: CompiledPlan, lines: Record<string, LineState>): Record<string, LineState> {
  if (lineCache.plan === plan && lineCache.lines === lines) return lineCache.out;
  const out: Record<string, LineState> = {};
  for (const l of plan.lanes) {
    const st = lines[l.uid];
    if (st) out[l.id] = st;
  }
  lineCache = { plan, lines, out };
  return out;
}

export const planOf = (s: Pick<AppState, 'data'>): CompiledPlan | null => s.data?.plan ?? null;

let evCache: { plan: CompiledPlan | null; nodes: unknown; lines: unknown; now: number; ev: Evaluation | null } = { plan: null, nodes: null, lines: null, now: 0, ev: null };

export function evaluationOf(s: Pick<AppState, 'data' | 'nodes' | 'lines' | 'nowMs'>): Evaluation | null {
  const plan = planOf(s);
  if (!plan) return null;
  if (evCache.plan === plan && evCache.nodes === s.nodes && evCache.lines === s.lines && evCache.now === s.nowMs) return evCache.ev;
  const ev = evaluatePlan(plan, stateByKey(plan, s.nodes), new Date(s.nowMs), linesByKey(plan, s.lines));
  evCache = { plan, nodes: s.nodes, lines: s.lines, now: s.nowMs, ev };
  return ev;
}

export const usePlan = (): CompiledPlan | null => useStore(planOf);
export const useEvaluation = (): Evaluation | null => useStore(evaluationOf);
export const useNow = (): Date => new Date(useStore((s) => s.nowMs));

/* ───────────── Tabs ───────────── */

let tabCache: { plan: CompiledPlan | null; tab: string | null; lineTabs: unknown; out: ReadonlySet<string> | null } = { plan: null, tab: null, lineTabs: null, out: null };

/**
 * Lines outside the open tab (keys). The main tab shows every line; another tab shows its lines,
 * and the diagram marks where their requirements come from other tabs.
 */
export function outsideTab(s: Pick<AppState, 'data' | 'prefs' | 'lineTabs'>): ReadonlySet<string> | null {
  const plan = planOf(s);
  const tab = s.prefs.tab;
  if (!plan || !tab) return null;
  if (tabCache.plan === plan && tabCache.tab === tab && tabCache.lineTabs === s.lineTabs) return tabCache.out;
  const out = new Set<string>();
  for (const l of plan.lanes) if (!l.synthetic && !(s.lineTabs[l.uid] ?? []).includes(tab)) out.add(l.id);
  tabCache = { plan, tab, lineTabs: s.lineTabs, out };
  return out;
}

export const useOutsideTab = (): ReadonlySet<string> | null => useStore(outsideTab);

/**
 * Whether a step belongs to the open tab: its line, or a line it is shared with, is in the tab
 * (the main tab has every step). The lists of the side panel and the calendar show only those
 * (APP_FILTRAR).
 */
export function inOpenTab(node: Pick<PlanNode, 'lane' | 'shared'> | undefined, outside: ReadonlySet<string> | null): boolean {
  if (!node) return false;
  if (!outside) return true;
  return !outside.has(node.lane) || node.shared.some((l) => !outside.has(l));
}
