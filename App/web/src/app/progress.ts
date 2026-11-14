import { queueProgress } from './offlineProgress.ts';
import { isTerminalLine, lateCheck, newlyAvailable, newlyCompletedLines, planIntent, type Evaluation, type Intent } from '@plan/core';
import { t } from '../i18n/index.ts';
import { announce } from '../lib/announce.ts';
import { api } from './api.ts';
import { evaluationOf, mergeRecords, planOf } from './plan.ts';
import { getState, update } from './store.ts';
import { advanceHead } from './sync.ts';
import { changeFailed, openDialog, setBusy, showSnack } from './ui.ts';

/**
 * Progress: checking, choosing, entering a date, accepting a failure. The engine (the same one
 * the server runs) says at once whether the action makes sense; then the server applies it and
 * confirms it within the time of a minor change. Nothing changes on the screen until then: a
 * change that was not confirmed was not made.
 *
 *  · A step whose time ran out (48 h after its start/end, or its hard deadline) asks first
 *    whether to check it anyway; checking it reopens its line and the next steps are evaluated
 *    with their own dates.
 *  · A line that becomes complete is celebrated; when nothing depends on it, the person is asked
 *    right after the celebration whether to archive it.
 */

const SHOWN_UNLOCKED = 2;
let celebrationSeq = 0;
/** Lines to offer archiving once the celebration ends */
let archiveQueue: string[] = [];

export interface IntentOptions {
  confirmLate?: boolean;
  /** No «undo» in the notice (it is itself an undo) */
  quiet?: boolean;
  /** No notice when it works (ticking the items of a checklist) */
  silent?: boolean;
}

/** Ticks or unticks an item of the checklist of a step (an item with sub-items: all of them) */
export function tickItem(nodeId: string, item: string, done: boolean): Promise<void> {
  return runIntent({ type: 'checklist', nodeId, item, done }, { silent: true });
}

export async function runIntent(intent: Intent, opts: IntentOptions = {}): Promise<void> {
  const s = getState();
  const plan = planOf(s);
  const ev = evaluationOf(s);
  if (!plan || !ev) return;
  const node = plan.nodes[intent.nodeId];
  // A shared link is read only
  if (!node || s.busy[node.uid] || s.share) return;
  const m = t();
  if (intent.type.startsWith('money.') && (s.conn !== 'live' || navigator.onLine === false)) {
    showSnack('Financial movements require an active connection', undefined, 'error');
    return;
  }
  const withLate: Intent = opts.confirmLate && (intent.type === 'toggle' || intent.type === 'check') ? { ...intent, confirmLate: true } : intent;
  const local = planIntent(plan, ev, withLate);
  if (local.needsInput) {
    openDialog({ kind: 'input', nodeId: intent.nodeId });
    return;
  }
  if (local.needsLateConfirm) {
    const ne = ev.nodes[intent.nodeId];
    const late = ne ? lateCheck(ne) : null;
    openDialog({ kind: 'late', nodeId: intent.nodeId, title: node.title, since: (late?.since ?? new Date()).toISOString(), reason: late?.reason ?? 'late' });
    return;
  }
  if (local.rejected || !local.ops.length) {
    showSnack(local.detail ?? m.intents[local.msg.code](local.msg.params));
    return;
  }
  if (s.conn !== 'live' || navigator.onLine === false) {
    if (!(await queueProgress(withLate, local.ops))) showSnack(m.common.unknownError, undefined, 'error');
    return;
  }
  const version = s.nodes[node.uid]?.version ?? 0;
  const wire: Intent = { ...withLate, nodeId: node.uid };
  setBusy(node.uid, 'check');
  try {
    const before = evaluationOf(getState());
    const r = await api.intent({ version, intent: wire });
    if (r.needsLateConfirm) {
      // The server's clock says it is late (this device's clock may be behind)
      openDialog({ kind: 'late', nodeId: intent.nodeId, title: node.title, since: new Date().toISOString(), reason: 'late' });
      return;
    }
    mergeRecords(r.records);
    advanceHead(r);
    const after = evaluationOf(getState());
    const message = intent.type.startsWith('money.') || intent.type.startsWith('quota.') || intent.type.startsWith('partial.')
      ? (m.common.save) : m.intents[r.msg.code](r.msg.params);
    const opened = before && after ? newlyAvailable(before, after).map((id) => plan.nodes[id]?.title ?? id) : [];
    const extra = opened.length ? m.progress.unlocked({ steps: opened.slice(0, SHOWN_UNLOCKED).join(', '), more: Math.max(0, opened.length - SHOWN_UNLOCKED) }) : '';
    const undo = opts.quiet || (intent.type === 'choose' && node.selection === 'multiple') ? undefined : undoOf(intent, ev.nodes[intent.nodeId]?.choice ?? null);
    const list = after?.nodes[intent.nodeId]?.checklist;
    if (!opts.silent) showSnack(`${message}${extra}`, undo ? { label: m.history.undo, run: undo } : undefined);
    // The last item of a checklist: the step can be completed now
    else if (list && list.done === list.total && intent.type === 'checklist' && intent.done) showSnack(m.checklist.allDone({ title: node.title }));
    if (opened.length) announce(m.progress.unlockedCount({ n: opened.length }));
    celebrate(before, after);
  } catch (e) {
    changeFailed(e, m.sync.saveFailed);
  } finally {
    setBusy(node.uid, null);
  }
}

function undoOf(intent: Intent, previousChoice: string | null): (() => void) | undefined {
  switch (intent.type) {
    case 'toggle':
      return () => void runIntent({ type: 'toggle', nodeId: intent.nodeId }, { quiet: true, confirmLate: true });
    case 'choose':
      return () => void runIntent({ type: 'choose', nodeId: intent.nodeId, option: previousChoice }, { quiet: true });
    default:
      return undefined;
  }
}

/** Lines completed by the change: celebrated, then (if nothing depends on them) archiving is offered */
function celebrate(before: Evaluation | null, after: Evaluation | null): void {
  const s = getState();
  const plan = planOf(s);
  if (!before || !after || !plan) return;
  const done = newlyCompletedLines(before, after).filter((id) => {
    const lane = plan.lanes.find((l) => l.id === id);
    return lane && !lane.synthetic && !lane.archived;
  });
  if (!done.length) return;
  const m = t();
  const names = done.map((id) => plan.lanes.find((l) => l.id === id)?.name ?? id);
  announce(after.planCompleted ? m.celebrate.planCompleted : names.map((name) => m.celebrate.lineCompleted({ name })).join(' '));
  archiveQueue = done.filter((id) => isTerminalLine(plan, id));
  if (s.prefs.celebrate) update({ celebrate: { id: ++celebrationSeq, lines: done } });
  else offerArchive();
}

/** Called when the celebration ends */
export function endCelebration(): void {
  update({ celebrate: null });
  offerArchive();
}

function offerArchive(): void {
  const s = getState();
  const plan = planOf(s);
  const next = archiveQueue.shift();
  if (!next || !plan) return;
  const lane = plan.lanes.find((l) => l.id === next);
  if (lane) openDialog({ kind: 'archive', lineUid: lane.uid, name: lane.name });
}

/** After the archive question (archived or kept), the next completed line, if any */
export const nextArchiveOffer = (): void => offerArchive();

export const toggle = (nodeId: string): Promise<void> => runIntent({ type: 'toggle', nodeId });
export const confirmLateToggle = (nodeId: string): Promise<void> => runIntent({ type: 'toggle', nodeId }, { confirmLate: true });
export const choose = (nodeId: string, option: string | null): Promise<void> => runIntent({ type: 'choose', nodeId, option });
export const discardOption = (nodeId: string, option: string): Promise<void> => runIntent({ type: 'discard', nodeId, option });
export const restoreOption = (nodeId: string, option: string): Promise<void> => runIntent({ type: 'restore', nodeId, option });
export const setValue = (nodeId: string, value: string | null): Promise<void> => runIntent({ type: 'value', nodeId, value });
export const checkWithValue = (nodeId: string, value: string): Promise<void> => runIntent({ type: 'check', nodeId, value });
export const acknowledgeFailure = (nodeId: string, value: boolean): Promise<void> => runIntent({ type: 'ack', nodeId, value });
