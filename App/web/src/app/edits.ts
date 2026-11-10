import type { LinePriority } from '@plan/config';
import { newUid, type TabsResponse } from '@plan/core';
import { planEdit, type EditOp } from '@plan/core/edit';
import { t } from '../i18n/index.ts';
import { queueOfflineEdit } from './offlineProgress.ts';
import { api, type AckSize } from './api.ts';
import { applyDocument, mergeLines, planOf } from './plan.ts';
import { getState, update } from './store.ts';
import { advanceHead, reloadSnapshot } from './sync.ts';
import { changeFailed, setBusy, showSnack } from './ui.ts';

/**
 * Changes to the plan (lines, steps, tabs). Every change is sent with the revision it was made
 * on and waits for the server's acknowledgement; only then is it applied here (with the same
 * function the server used). When another device changed the plan in between and the changes
 * touch different things, the server merges them and this client downloads the merged plan;
 * when they collide, the person is told and the page reloads with the latest version.
 */

/** Batches of more operations than this are major changes (they get the longer time) */
const MAJOR_OPS = 20;

export interface EditOutcome {
  ok: boolean;
  uidMap: Record<string, string>;
}

/** Sends a batch of operations; throws when the server refuses it or does not confirm it in time */
export async function editRequest(ops: EditOp[], opts: { lineTabs?: Record<string, string[]>; size?: AckSize } = {}): Promise<EditOutcome> {
  const s = getState();
  const data = s.data;
  const meta = s.meta;
  if (!data || !meta || !ops.length) return { ok: false, uidMap: {} };
  if (s.conn !== 'live') return queueOfflineEdit(ops, opts.lineTabs);
  const r = await api.edit({ rev: meta.rev, ops, ...(opts.lineTabs ? { lineTabs: opts.lineTabs } : {}) }, opts.size ?? (ops.length > MAJOR_OPS ? 'major' : 'minor'));
  if (r.merged || Object.keys(r.uidMap).length) await reloadSnapshot();
  else {
    // Accepted by the server already: never limited here
    const local = planEdit(data.document, ops, { previous: data.definition, maxSteps: Number.POSITIVE_INFINITY });
    if (local.ok && local.load?.document) applyDocument(local.load.document, r.rev);
    else await reloadSnapshot();
  }
  // Tabs of new lines and files of deleted steps come as further changes of the log
  advanceHead(r);
  for (const issue of r.issues.slice(0, 1)) showSnack(t().issues[issue.code](issue.params), undefined, 'warn');
  return { ok: true, uidMap: r.uidMap };
}

/** Sends a batch of operations; a failure is told to the person (and nothing changes) */
export async function sendEdit(ops: EditOp[], opts: { lineTabs?: Record<string, string[]>; busy?: string; size?: AckSize } = {}): Promise<EditOutcome> {
  if (opts.busy) setBusy(opts.busy, 'edit');
  try {
    return await editRequest(ops, opts);
  } catch (e) {
    changeFailed(e, t().sync.saveFailed);
    return { ok: false, uidMap: {} };
  } finally {
    if (opts.busy) setBusy(opts.busy, null);
  }
}

/* ───────────── Lines ───────────── */

export async function setCollapsed(lineUid: string, collapsed: boolean): Promise<void> {
  const s = getState();
  if (s.busy[lineUid]) return;
  setBusy(lineUid, 'edit');
  try {
    const h = await api.lineState(lineUid, collapsed);
    const version = (s.lines[lineUid]?.version ?? 0) + 1;
    mergeLines({ [lineUid]: { collapsed, updatedAt: new Date().toISOString(), version } });
    advanceHead(h);
  } catch (e) {
    changeFailed(e, t().sync.saveFailed);
  } finally {
    setBusy(lineUid, null);
  }
}

export function toggleCollapse(lineUid: string): Promise<void> {
  const s = getState();
  // A shared link folds lines on this screen only (it cannot change anything)
  if (s.share) {
    const cur = s.lines[lineUid];
    update({ lines: { ...s.lines, [lineUid]: { collapsed: !cur?.collapsed, updatedAt: null, version: cur?.version ?? 0 } } });
    return Promise.resolve();
  }
  return setCollapsed(lineUid, !s.lines[lineUid]?.collapsed);
}

const lineUpdate = (uid: string, set: Record<string, unknown>): EditOp => ({ op: 'line.update', uid, set } as EditOp);

const lineName = (lineUid: string): string => planOf(getState())?.lanes.find((l) => l.uid === lineUid)?.name ?? '';

export async function setArchived(lineUid: string, archived: boolean): Promise<boolean> {
  const name = lineName(lineUid);
  const r = await sendEdit([lineUpdate(lineUid, { archived })], { busy: lineUid });
  if (r.ok) showSnack(archived ? t().lines.archived({ name }) : t().lines.unarchived({ name }));
  return r.ok;
}

export async function setCancelled(lineUid: string, cancelled: boolean): Promise<boolean> {
  const name = lineName(lineUid);
  const r = await sendEdit([lineUpdate(lineUid, { cancelled })], { busy: lineUid });
  if (r.ok) showSnack(cancelled ? t().lines.cancelled({ name }) : t().lines.resumed({ name }));
  return r.ok;
}

export async function setPriority(lineUid: string, priority: LinePriority): Promise<boolean> {
  return (await sendEdit([lineUpdate(lineUid, { priority })], { busy: lineUid })).ok;
}

/** Deletes a line with its steps (archived lines are deleted from the archive) */
export async function deleteLine(lineUid: string): Promise<boolean> {
  const r = await sendEdit([{ op: 'line.delete', uid: lineUid, steps: 'delete', detach: true }], { busy: lineUid });
  if (r.ok) showSnack(t().editor.deleted);
  return r.ok;
}

export async function deleteStep(stepUid: string): Promise<boolean> {
  const r = await sendEdit([{ op: 'step.delete', uid: stepUid, detach: true }], { busy: stepUid });
  if (r.ok) {
    showSnack(t().editor.deleted);
    update((st) => ({ selected: st.selected && planOf(st)?.nodes[st.selected]?.uid === stepUid ? null : st.selected, sheetOpen: false }));
  }
  return r.ok;
}

/** Moves a line one place to the left or to the right (among the lines that are not archived) */
export async function moveLine(lineUid: string, dir: -1 | 1): Promise<boolean> {
  const s = getState();
  const plan = planOf(s);
  if (!plan || !s.data) return false;
  const lanes = plan.lanes.filter((l) => !l.synthetic);
  const visible = lanes.filter((l) => !l.archived);
  const i = visible.findIndex((l) => l.uid === lineUid);
  const other = visible[i + dir];
  if (i < 0 || !other) return false;
  // Every line of the document goes in the order (the ones the diagram does not show keep their place at the end)
  const order = lanes.map((l) => l.uid);
  for (const l of s.data.document.lines) if (!order.includes(l.uid)) order.push(l.uid);
  const a = order.indexOf(lineUid);
  const b = order.indexOf(other.uid);
  [order[a], order[b]] = [order[b] as string, order[a] as string];
  return (await sendEdit([{ op: 'line.reorder', order }], { busy: lineUid })).ok;
}

export const newLineUid = (): string => newUid();

/* ───────────── Tabs ───────────── */

function applyTabs(r: TabsResponse): void {
  update({ tabs: [...r.tabs].sort((a, b) => a.position - b.position), lineTabs: r.lineTabs });
  advanceHead(r);
}

async function tabCall(fn: () => Promise<TabsResponse>): Promise<TabsResponse | null> {
  try {
    const r = await fn();
    applyTabs(r);
    return r;
  } catch (e) {
    changeFailed(e, t().sync.saveFailed);
    return null;
  }
}

export const createTab = (name: string, icon: string | null, color: string | null) => tabCall(() => api.createTab(name, icon, color));
export const updateTab = (uid: string, patch: { name?: string; icon?: string | null; color?: string | null }) => tabCall(() => api.updateTab(uid, patch));
export const orderTabs = (order: string[]) => tabCall(() => api.orderTabs(order));
export const setLineTabs = (lineUid: string, tabs: string[]) => tabCall(() => api.lineTabs(lineUid, tabs));
/** Every line of a tab at once (from the tab: «add lines») */
export const setTabLines = (tabUid: string, lines: string[]) => tabCall(() => api.tabLines(tabUid, lines));

export async function deleteTab(uid: string): Promise<void> {
  const r = await tabCall(() => api.deleteTab(uid));
  if (r && getState().prefs.tab === uid) update((s) => ({ prefs: { ...s.prefs, tab: null } }));
}
