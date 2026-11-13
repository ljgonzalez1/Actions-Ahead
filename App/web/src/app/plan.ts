import { evaluatePlan, type CompiledPlan, type Evaluation, type LineState, type NodeRecord, type PlanNode, type PlanResponse, type StateMap, type VersionedLineState, type VersionedRecord } from '@plan/core';
import { loadPlanDocument, type PlanDocument } from '@plan/core/file';
import { writeOfflineSnapshot } from './offline.ts';
import { loadDevice } from './prefs.ts';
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

/** Everything the account has, as GET /api/plan sends it */
export function applySnapshot(r: PlanResponse): boolean {
  const data = compile(r.document, r.issues);
  if (!data) return false;
  const state = getState();
  const device = state.session?.role === 'user' && state.meta?.planUid !== r.document.plan.uid
    ? loadDevice(state.session.uid, r.document.plan.uid) : state.device;
  const tab = device.tab && r.tabs.some((entry) => entry.uid === device.tab) ? device.tab : null;
  update({
    device: { ...device, tab },
    prefs: { ...state.prefs, tab },
    meta: { rev: r.rev, hash: r.hash, updatedAt: r.updatedAt, planUid: r.document.plan.uid, backup: r.backup },
    data,
    nodes: r.nodes,
    lines: r.lines,
    tabs: [...r.tabs].sort((a, b) => a.position - b.position),
    lineTabs: r.lineTabs,
    attachments: r.attachments,
    storage: r.storage,
    head: { seq: r.seq, hash: r.seqHash },
    offlineAnchor: r.offlineAnchor ?? null,
    offlineBaseData: null,
    offlineProjection: {},
  });
  return true;
}

/** The store only contains confirmed state here. Failed IndexedDB writes retain the previous record. */
export function rememberPlan(): void {
  const { session, meta, data, nodes, lines, tabs, lineTabs, attachments, storage, head, device, prefs, conn, offlineAnchor, offlineBaseData } = getState();
  if (conn !== 'live' || offlineBaseData || session?.role !== 'user' || !meta || !data || !storage || !head) return;
  const savedAt = Date.now();
  void writeOfflineSnapshot({
    user: session,
    device,
    prefs,
    savedAt,
    plan: { document: data.document, rev: meta.rev, hash: meta.hash, updatedAt: meta.updatedAt, backup: meta.backup, nodes, lines, tabs, lineTabs, attachments, storage, issues: data.issues, seq: head.seq, seqHash: head.hash, ...(offlineAnchor ? { offlineAnchor } : {}) },
  }).then((written) => {
    const current = getState();
    if (written && current.session?.uid === session.uid && current.conn === 'live') update({ offlineSavedAt: savedAt });
  }).catch(() => undefined);
}

/** A new document after an edit (this device's or another one's) */
export function applyDocument(document: PlanDocument, rev: number): void {
  const s = getState();
  const data = compile(document, s.data?.issues ?? []);
  if (!data || !s.meta) return;
  update({ data, meta: { ...s.meta, rev, planUid: document.plan.uid, updatedAt: new Date().toISOString() } });
}

export function mergeRecords(records: Record<string, VersionedRecord>): void {
  update((s) => {
    const nodes = { ...s.nodes };
    for (const [uid, rec] of Object.entries(records)) if (!nodes[uid] || nodes[uid].version <= rec.version) nodes[uid] = rec;
    return { nodes };
  });
}

export function mergeLines(records: Record<string, VersionedLineState>): void {
  update((s) => {
    const lines = { ...s.lines };
    for (const [uid, rec] of Object.entries(records)) if (!lines[uid] || lines[uid].version <= rec.version) lines[uid] = rec;
    return { lines };
  });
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

let evCache: { plan: CompiledPlan | null; nodes: unknown; projection?: unknown; lines: unknown; now: number; ev: Evaluation | null } = { plan: null, nodes: null, lines: null, now: 0, ev: null };

export function evaluationOf(s: Pick<AppState, 'data' | 'nodes' | 'lines' | 'nowMs'> & Partial<Pick<AppState, 'offlineProjection'>>): Evaluation | null {
  const plan = planOf(s);
  if (!plan) return null;
  if (evCache.plan === plan && evCache.nodes === s.nodes && evCache.projection === s.offlineProjection && evCache.lines === s.lines && evCache.now === s.nowMs) return evCache.ev;
  const nodes = s.offlineProjection && Object.keys(s.offlineProjection).length ? { ...s.nodes, ...s.offlineProjection } : s.nodes;
  const ev = evaluatePlan(plan, stateByKey(plan, nodes), new Date(s.nowMs), linesByKey(plan, s.lines));
  evCache = { plan, nodes: s.nodes, projection: s.offlineProjection, lines: s.lines, now: s.nowMs, ev };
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
