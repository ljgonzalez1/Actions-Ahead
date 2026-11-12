import type { LinePriority } from '@plan/config';
import { newUid, type EditResponse, type TabsResponse } from '@plan/core';
import { planEdit, type EditOp } from '@plan/core/edit';
import { t } from '../i18n/index.ts';
import { api, ApiError, type AckSize } from './api.ts';
import { ensureDeviceTab, getDevicePref, setDevicePref } from './device.ts';
import { isNeedsConnection, retryable, submitEdit, type Submitted } from './offline/commands.ts';
import { QueueError } from './offline/queue.ts';
import { applyDocument, confirmedPlan, mergeLines, planOf, setTabs } from './plan.ts';
import { getState, update } from './store.ts';
import { advanceHead, reloadSnapshot } from './sync.ts';
import { changeFailed, errorText, setBusy, showSnack } from './ui.ts';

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
  /** Saved on this device only (offline): it is sent when the connection comes back */
  queued?: boolean;
}

/**
 * Sends a batch of operations; throws when the server refuses it or does not confirm it in time.
 * Offline, a change of the fields of a step is saved on the device instead (v0.8.1 offline queue) and
 * shown as a local change. The same batch sent again after a failure is never applied twice: the
 * server is asked first what happened to the earlier attempt (see offline/commands.ts).
 */
export async function editRequest(ops: EditOp[], opts: { lineTabs?: Record<string, string[]>; size?: AckSize } = {}): Promise<EditOutcome> {
  const s = getState();
  if (!s.data || !s.meta || !ops.length) return { ok: false, uidMap: {} };
  let sent: Submitted<EditResponse>;
  try {
    sent = await submitEdit(ops, { size: opts.size ?? (ops.length > MAJOR_OPS ? 'major' : 'minor'), ...(opts.lineTabs ? { lineTabs: opts.lineTabs } : {}) });
  } catch (e) {
    // Applied, but its answer was lost: the plan is read again and the change counts as made
    if (e instanceof ApiError && e.code === 'op-applied') {
      await reloadSnapshot();
      return { ok: true, uidMap: {} };
    }
    throw e;
  }
  if (sent.kind === 'queued') {
    showSnack(t().areas.offline.savedLocally, undefined, 'warn');
    return { ok: true, uidMap: {}, queued: true };
  }
  const r = sent.value;
  const c = confirmedPlan();
  if (r.merged || Object.keys(r.uidMap).length || !c) await reloadSnapshot();
  else {
    // Accepted by the server already: never limited here. Applied to the CONFIRMED copy (never to
    // changes waiting on this device, which are drawn on top of it)
    const local = planEdit(c.response.document, ops, { previous: c.data?.definition ?? null, maxSteps: Number.POSITIVE_INFINITY });
    if (local.ok && local.load?.document) applyDocument(local.load.document, r.rev);
    else await reloadSnapshot();
  }
  // Tabs of new lines and files of deleted steps come as further changes of the log
  advanceHead(r);
  for (const issue of r.issues.slice(0, 1)) showSnack(t().issues[issue.code](issue.params), undefined, 'warn');
  return { ok: true, uidMap: r.uidMap };
}

/**
 * A change that failed: told to the person; when trying again makes sense (no connection, a server
 * that did not answer in time…), with «Volver a intentar», which sends the same change again (the
 * draft is kept) without ever applying it twice.
 */
export function failedWithRetry(e: unknown, title: string, retry: (() => void) | null): void {
  if (e instanceof QueueError) {
    // The device could not keep it: the form stays open, the change is still a draft
    showSnack(e.reason === 'quota' || e.reason === 'full' ? t().areas.offline.queueFull : t().areas.offline.queueFailed, retry ? { label: t().areas.offline.retryEdit, run: retry } : undefined, 'error');
    return;
  }
  if (isNeedsConnection(e)) {
    showSnack(t().areas.offline.needsConnection, retry ? { label: t().areas.offline.retryEdit, run: retry } : undefined, 'warn');
    return;
  }
  if (retry && retryable(e)) {
    showSnack(errorText(e), { label: t().areas.offline.retryEdit, run: retry }, 'error');
    return;
  }
  changeFailed(e, title);
}

/** Sends a batch of operations; a failure is told to the person (and nothing changes) */
export async function sendEdit(ops: EditOp[], opts: { lineTabs?: Record<string, string[]>; busy?: string; size?: AckSize } = {}): Promise<EditOutcome> {
  if (opts.busy) setBusy(opts.busy, 'edit');
  try {
    return await editRequest(ops, opts);
  } catch (e) {
    failedWithRetry(e, t().sync.saveFailed, () => void sendEdit(ops, opts));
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
    failedWithRetry(e, t().sync.saveFailed, () => void setCollapsed(lineUid, collapsed));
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

const lineUpdate = (uid: string, set: Record<string, unknown>): EditOp => ({ op: 'line.update', uid, set }) as EditOp;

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
  setTabs(r.tabs, r.lineTabs);
  advanceHead(r);
  ensureDeviceTab();
}

async function tabCall(fn: () => Promise<TabsResponse>): Promise<TabsResponse | null> {
  try {
    const r = await fn();
    applyTabs(r);
    return r;
  } catch (e) {
    // Tabs need the server (they are not kept offline): «Volver a intentar» sends the same again
    failedWithRetry(e, t().sync.saveFailed, () => void tabCall(fn));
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
  // The open tab of this device was deleted: this device falls back to the main tab (others keep theirs)
  if (r && (getState().prefs.tab === uid || getDevicePref('tab') === uid)) setDevicePref('tab', null);
}
