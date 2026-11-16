import { PLAN_LIMITS, type ProgressStatus } from '@plan/config';
import { previewTransition, type BlockExplanation, type BrokenRule, type CompiledPlan, type TransitionCommitRequest, type TransitionCommitResponse, type TransitionPreview, type TransitionPreviewInfo } from '@plan/core';
import { useSyncExternalStore } from 'react';
import { currentDevice } from '../../app/device.ts';
import { failedWithRetry } from '../../app/edits.ts';
import { ApiError } from '../../app/http.ts';
import { knownOffline } from '../../app/offline/commands.ts';
import { requestJson, sendCommand } from '../../app/offline/transport.ts';
import { newOpId } from '../../app/ops.ts';
import { evaluationOf, linesByKey, mergeRecords, planOf, stateByKey } from '../../app/plan.ts';
import { runIntent } from '../../app/progress.ts';
import { getState } from '../../app/store.ts';
import { advanceHead } from '../../app/sync.ts';
import { setBusy, showSnack } from '../../app/ui.ts';
import { currentUndoScope, pushUndo } from '../../app/undo.ts';
import { t } from '../../i18n/index.ts';
import { cleanLine } from '../../lib/sanitize.ts';
import { registerNodeAction, type NodeAction } from '../diagram/nodeActions.ts';
import { inverseIntent, listStepCommands, type StepCommand } from './stepCommands.ts';

/**
 * Runs the state commands of a step (stepCommands.ts) from the menu, the sheet and the editor:
 *
 *  · a normal one at once, through `runIntent` (rules, offline queue, «Try again»), with undo;
 *  · «Cancel» and «Mark as failed» after the dialog that shows their effects (REQ_CANCEL_NODE);
 *  · a forced one after the dialog that shows the broken rules and asks an explicit confirmation
 *    (REQ_FORCE_STATE, REQ_TIMERS_FORCE). It is sent as a transition commit with the digest of
 *    the preview the person saw; when the server answers «needs-reconfirm» (the situation changed
 *    meanwhile) the dialog shows the new preview and asks again. Cancelling sends nothing.
 *
 * The result of the last command of each step is kept (rejected by the server, saved only on this
 * device) so the sheet can say it next to the controls (REQ_DOING_UI).
 */

/** The dialog of a command waiting for the person */
export interface StepCommandDialog {
  command: StepCommand;
  nodeId: string;
  uid: string;
  title: string;
  preview: TransitionPreview | null;
  /**
   * Version of the step's record the preview shows (the server's when it is the server's preview):
   * the commit is for that version, so a change made meanwhile is a 409 that is reviewed again,
   * never confirmed in the person's name (and a copy that lags behind the server cannot loop)
   */
  version?: number;
  /** The situation changed since the first preview: review it again */
  reconfirm: boolean;
  busy: boolean;
  error: string | null;
}

/** What happened to the last command of a step */
export type StepCommandNote = { kind: 'rejected'; text: string } | { kind: 'queued' } | { kind: 'failed'; text: string };

/** A forced transition as the server receives it (integration point with the server area) */
/**
 * The server's routes of a forced transition (server area, `docs//contracts/server-api.md`):
 * `POST /api/state/transition/preview` and `POST /api/state/transition` (an op route). The types
 * are the server's `TransitionPreviewInfo` / `TransitionCommitRequest` / `TransitionCommitResponse` of
 * `shared/core/src/api.ts`.
 * Every step in them is a UID.
 */
export interface TransitionCommitBody {
  nodeId: string;
  to: ProgressStatus;
  confirmed: BrokenRule[];
  digest: string;
  version: number;
  reason: string | null;
}

/** The server's own types (shared/core/src/api.ts): the preview, every step a UID, and the commit answer */
type ServerTransitionPreview = TransitionPreviewInfo;
type ServerTransitionCommit = TransitionCommitResponse;

/** The server's preview with step keys (what the dialog shows), its digest as given */
export function previewFromServer(plan: CompiledPlan, p: ServerTransitionPreview): TransitionPreview {
  const key = (u: string): string => plan.uidToId[u] ?? u;
  const keys = (list: readonly string[]): string[] => list.map(key);
  const e = p.effects;
  return {
    nodeId: key(p.nodeId),
    from: p.from,
    to: p.to,
    allowed: p.allowed,
    normal: p.normal,
    brokenRules: p.brokenRules as BrokenRule[],
    exceptionsNeeded: p.exceptionsNeeded as BrokenRule[],
    forbidden: p.forbidden as BrokenRule[],
    explanation: (p.explanation as BlockExplanation | null) ?? null,
    effects: { nowAvailable: keys(e.nowAvailable), nowWaiting: keys(e.nowWaiting), nowExcluded: keys(e.nowExcluded), nowFailed: keys(e.nowFailed), stillOpen: keys(e.stillOpen), datesChanged: keys(e.datesChanged) },
    ops: [],
    digest: p.digest,
  };
}

/** The current preview of the server (the authority after a «review it again»); the local one when it cannot be read */
async function serverPreview(d: StepCommandDialog): Promise<{ preview: TransitionPreview | null; version: number }> {
  const plan = planOf(getState());
  try {
    const r = await requestJson<{ preview: ServerTransitionPreview; version?: number }>('POST', '/api/state/transition/preview', { nodeId: d.uid, to: d.command.to }, { device: currentDevice()?.registered ? currentDevice()?.uuid : null });
    if (plan && r?.preview) return { preview: previewFromServer(plan, r.preview), version: typeof r.version === 'number' ? r.version : localVersion(d) };
    return { preview: previewNow(d), version: localVersion(d) };
  } catch {
    return { preview: previewNow(d), version: localVersion(d) };
  }
}

let dialog: StepCommandDialog | null = null;
/** Who waits for the outcome of the open dialog (the board's drop: `requestForcedTransition`) */
let waiting: ((outcome: 'done' | 'cancelled') => void) | null = null;
const notes = new Map<string, StepCommandNote>();
const listeners = new Set<() => void>();
let version = 0;
const emit = (): void => {
  version++;
  for (const l of listeners) l();
};
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const getStepCommandDialog = (): StepCommandDialog | null => dialog;
export const useStepCommandDialog = (): StepCommandDialog | null => useSyncExternalStore(subscribe, getStepCommandDialog, getStepCommandDialog);
export const getStepCommandNote = (uid: string): StepCommandNote | null => notes.get(uid) ?? null;
/** Re-renders when a note changes (the value is read with getStepCommandNote) */
export const useStepCommandNotes = (): number =>
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );

function setDialog(d: StepCommandDialog | null, outcome: 'done' | 'cancelled' = 'cancelled'): void {
  dialog = d;
  if (!d && waiting) {
    const w = waiting;
    waiting = null;
    w(outcome);
  }
  emit();
}

function setNote(uid: string, note: StepCommandNote | null): void {
  if (note) notes.set(uid, note);
  else notes.delete(uid);
  emit();
}

/** The current commands of step `id` (empty when the plan is not loaded) */
export function currentStepCommands(id: string): StepCommand[] {
  const s = getState();
  const plan = planOf(s);
  const ev = evaluationOf(s);
  if (!plan || !ev) return [];
  return listStepCommands({ plan, ev, state: stateByKey(plan, s.nodes), lines: linesByKey(plan, s.lines), now: new Date(s.nowMs), id, readOnly: s.share !== null, m: t() });
}

/** Entry point of every place that offers the commands: confirms what needs it, then runs it */
export function requestStepCommand(id: string, cmd: StepCommand): void {
  if (cmd.disabled) {
    if (cmd.hint) showSnack(cmd.hint);
    return;
  }
  const node = planOf(getState())?.nodes[id];
  if (!node) return;
  if (cmd.confirm === 'none') {
    void runNormalCommand(id, cmd);
    return;
  }
  const d: StepCommandDialog = { command: cmd, nodeId: id, uid: node.uid, title: node.title, preview: cmd.preview, version: getState().nodes[node.uid]?.version ?? 0, reconfirm: false, busy: false, error: null };
  // «Mark as failed» computes its effects when its dialog opens
  setDialog(d.preview ? d : { ...d, preview: previewNow(d) });
}

/**
 * A forced transition asked from another view (the board's drop of a card: views area). It opens the
 * same confirmation as the step's menu and says how it ended: «done» when the server recorded it,
 * «cancelled» when the person kept the state (or it could not be forced).
 */
export function requestForcedTransition(req: { nodeId: string; to: ProgressStatus; preview?: TransitionPreview | null }): Promise<'done' | 'cancelled'> {
  const s = getState();
  const plan = planOf(s);
  const node = plan?.nodes[req.nodeId];
  if (!plan || !node || s.share !== null) return Promise.resolve('cancelled');
  const c = t().areas.editor.commands;
  const cmd: StepCommand = {
    id: req.to === 'doing' ? 'force-start' : 'complete-forced',
    to: req.to,
    intent: null,
    label: req.to === 'doing' ? c.forceStart : c.completeForced,
    icon: req.to === 'doing' ? 'play' : 'check',
    disabled: false,
    confirm: 'exception',
    preview: req.preview ?? null,
  };
  if (waiting) waiting('cancelled');
  return new Promise((resolve) => {
    const d: StepCommandDialog = { command: cmd, nodeId: node.id, uid: node.uid, title: node.title, preview: cmd.preview, version: s.nodes[node.uid]?.version ?? 0, reconfirm: false, busy: false, error: null };
    dialog = d.preview ? d : { ...d, preview: previewNow(d) };
    waiting = resolve;
    emit();
  });
}

/** Closes the dialog without sending anything: the step keeps its state */
export function dismissStepCommand(): void {
  if (dialog?.busy) return;
  setDialog(null);
}

/** The person confirmed the dialog (`reason`: optional words recorded with an exception) */
export async function confirmStepCommand(reason: string): Promise<void> {
  const d = dialog;
  if (!d || d.busy) return;
  if (d.command.confirm === 'effects') {
    setDialog(null, 'done');
    await runNormalCommand(d.nodeId, d.command);
    return;
  }
  await commitForced(d, cleanLine(reason, PLAN_LIMITS.label) || null);
}

/** A normal transition, with «Undo» once the server confirmed it */
export async function runNormalCommand(id: string, cmd: StepCommand): Promise<void> {
  const intent = cmd.intent;
  if (!intent) return;
  const s0 = getState();
  const node = planOf(s0)?.nodes[id];
  if (!node) return;
  const recordedIn = currentUndoScope();
  const before = evaluationOf(s0)?.nodes[id]?.progress ?? 'pending';
  setNote(node.uid, null);
  await runIntent(intent, { quiet: true });
  const s = getState();
  const after = evaluationOf(s)?.nodes[id]?.progress ?? before;
  if (s.offline.localUids[node.uid]) {
    // Saved on this device only: the sheet says it is waiting to be sent
    setNote(node.uid, { kind: 'queued' });
    return;
  }
  if (after === before) {
    const ev = evaluationOf(s);
    const plan = planOf(s);
    const fresh = plan && ev ? listStepCommands({ plan, ev, state: stateByKey(plan, s.nodes), lines: linesByKey(plan, s.lines), now: new Date(s.nowMs), id, readOnly: false, m: t() }).find((c) => c.id === cmd.id) : null;
    setNote(node.uid, { kind: 'rejected', text: fresh?.hint && fresh.disabled ? fresh.hint : t().areas.editor.commands.notApplied });
    return;
  }
  const back = inverseIntent(intent);
  const m = t().areas.editor.undo;
  showSnack(m.done({ what: cmd.label, title: node.title }), back ? { label: t().history.undo, run: () => void runIntent(back, { quiet: true }) } : undefined);
  if (back)
    pushUndo({
      label: m.done({ what: cmd.label, title: node.title }),
      steps: [id],
      conflict: () => ((evaluationOf(getState())?.nodes[id]?.progress ?? null) === after ? null : t().areas.diagram.undo.changedSince),
      undo: async () => {
        await runIntent(back, { quiet: true });
        return (evaluationOf(getState())?.nodes[id]?.progress ?? null) === before;
      },
      redo: async () => {
        await runIntent(intent, { quiet: true });
        return (evaluationOf(getState())?.nodes[id]?.progress ?? null) === after;
      },
      redoConflict: () => ((evaluationOf(getState())?.nodes[id]?.progress ?? null) === before ? null : t().areas.diagram.undo.changedSince),
    }, recordedIn);
}

/** The version of the step's record in this copy */
const localVersion = (d: Pick<StepCommandDialog, 'uid'>): number => getState().nodes[d.uid]?.version ?? 0;

/** The preview of the dialog's transition on the current state */
function previewNow(d: StepCommandDialog): TransitionPreview | null {
  const s = getState();
  const plan = planOf(s);
  if (!plan) return null;
  return previewTransition(plan, stateByKey(plan, s.nodes), new Date(s.nowMs), { nodeId: d.nodeId, to: d.command.to }, linesByKey(plan, s.lines));
}

/** Sends a forced transition; the server revalidates it with the revision it holds */
async function commitForced(d: StepCommandDialog, reason: string | null): Promise<void> {
  const m = t().areas.editor.force;
  // An exception is revalidated on the current revision: it needs the server
  if (knownOffline()) {
    setDialog({ ...d, error: m.needsConnection });
    return;
  }
  // The local copy changed while the dialog was open: show the new situation first
  const now = previewNow(d);
  if (!now || !d.preview) {
    setDialog({ ...d, preview: now, version: localVersion(d), reconfirm: true, error: null });
    return;
  }
  if (now.forbidden.length || !now.allowed || d.preview.forbidden.length) {
    setDialog({ ...d, preview: now, version: localVersion(d), error: m.forbidden });
    return;
  }
  // A preview of this copy that differs from the one shown (and that is not the server's): review again
  if (now.digest !== d.preview.digest && !d.reconfirm) {
    setDialog({ ...d, preview: now, version: localVersion(d), reconfirm: true, error: null });
    return;
  }
  // The version the preview shown was made on (not this copy's latest one)
  const body: TransitionCommitBody & TransitionCommitRequest = { nodeId: d.uid, to: d.command.to, confirmed: [...d.preview.exceptionsNeeded], digest: d.preview.digest, version: d.version ?? localVersion(d), reason };
  setDialog({ ...d, busy: true, error: null });
  setBusy(d.uid, 'check');
  try {
    const r = await sendCommand<ServerTransitionCommit>('POST', '/api/state/transition', body, { opId: newOpId(), size: 'minor', device: currentDevice()?.registered ? currentDevice()?.uuid : null, epoch: currentDevice()?.epoch ?? null });
    mergeRecords(r.records);
    advanceHead(r);
    setDialog(null, 'done');
    showSnack(m.recorded({ title: d.title }));
  } catch (e) {
    const code = e instanceof ApiError ? String(e.code) : '';
    // The situation changed on the server (another device, the clock): its preview, confirmed again
    if (code === 'transition-reconfirm' || code === 'state-conflict') setDialog({ ...d, ...(await serverPreview(d)), reconfirm: true, busy: false, error: null });
    else if (code === 'transition-forbidden' || code === 'transition-not-allowed' || code === 'exclusive-occupied') setDialog({ ...d, ...(await serverPreview(d)), busy: false, error: m.forbidden });
    else {
      setDialog({ ...d, busy: false, error: m.failed });
      failedWithRetry(e, t().sync.saveFailed, null);
    }
  } finally {
    setBusy(d.uid, null);
  }
}

/** The commands as items of the step's context menu (diagram: REQ_MENU_NODE) */
export function commandsAsActions(id: string, list: readonly StepCommand[]): NodeAction[] {
  return list.map((c, i) => ({ id: `state-${c.id}`, icon: c.icon, label: c.label, disabled: c.disabled, hint: c.hint, danger: c.danger, divider: i === 0, run: () => requestStepCommand(id, c) }));
}

/** Adds the commands to the menu of every step; returns how to remove them */
export function installStepCommandActions(): () => void {
  return registerNodeAction(({ id, readOnly }) => (readOnly ? [] : commandsAsActions(id, currentStepCommands(id))));
}

/** Tests only */
export function resetStepCommandsForTests(): void {
  dialog = null;
  waiting = null;
  notes.clear();
  emit();
}
