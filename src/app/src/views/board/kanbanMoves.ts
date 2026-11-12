import type { KanbanColumn, ProgressStatus } from '@plan/config';
import type { BrokenRule, Intent, IntentMessage, TransitionPreview } from '@plan/core';
import { evaluationOf, linesByKey, planOf, stateByKey } from '../../app/plan.ts';
import { runIntent } from '../../app/progress.ts';
import { getState, store } from '../../app/store.ts';
import { confirmAction } from '../../app/ui.ts';
import type { AppState } from '../../app/types.ts';
import { t } from '../../i18n/index.ts';
import { PROGRESS_OF_COLUMN, planKanbanMove, zoneOfNode, type KanbanMove } from './kanban.ts';

/**
 * The command behind a drop, a «Mover a…» menu item and Shift+arrow on a card (AP2_KANBAN_ARRASTRE):
 * the same rules and the same requests whatever the gesture, so dragging and the menu give the same
 * result after a reload. The intents go through runIntent (the same path as the sheet and the diagram:
 * offline queue, «Volver a intentar», the late and input dialogs). A forced transition is asked to the
 * handler registered by the editor area (AP2_FORZAR_ESTADO UI); without one the card stays and the
 * person is told which rules stand in the way and where to resolve them.
 */

export interface ForcedTransitionRequest {
  nodeId: string;
  to: ProgressStatus;
  preview: TransitionPreview;
}

/** Shows the rules and effects, asks for the confirmation and commits; resolves «done» when it was applied */
export type ForcedTransitionHandler = (req: ForcedTransitionRequest) => Promise<'done' | 'cancelled'>;

let forcedHandler: ForcedTransitionHandler | null = null;

/** Integration point (editor area): the confirmation of a forced state, used by the board too */
export function registerForcedTransitionHandler(h: ForcedTransitionHandler): () => void {
  forcedHandler = h;
  return () => {
    if (forcedHandler === h) forcedHandler = null;
  };
}

export type MoveOutcome =
  /** The card is where it was dropped (or saved on this device while offline) */
  | { ok: true; queued?: boolean }
  /** A dialog of the normal flow took over (a late confirmation, a value to enter) */
  | { ok: 'dialog' }
  /** It stays where it was; `reason` says why and whether the sheet of the step resolves it */
  | { ok: false; reason: string; openDetail: boolean };

export interface MoveDeps {
  getState: () => AppState;
  runIntent: (intent: Intent) => Promise<void>;
  forced: () => ForcedTransitionHandler | null;
  /** Asks the person to confirm a move against a date of the step (resolves true to go on) */
  confirm: (title: string, message: string, confirmLabel: string) => Promise<boolean>;
}

/** The confirmation dialog of the app (the same one as the other confirmations) */
function confirmInApp(title: string, message: string, confirm: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    confirmAction({
      title,
      message,
      confirm,
      onConfirm: () => {
        answered = true;
        resolve(true);
      },
    });
    // Closed without confirming: the dialog leaves the store
    const off = store.subscribe(() => {
      const d = getState().dialog;
      if (d?.kind === 'confirm' && d.title === title) return;
      off();
      if (!answered) resolve(false);
    });
  });
}

const defaultDeps: MoveDeps = { getState, runIntent: (i) => runIntent(i), forced: () => forcedHandler, confirm: confirmInApp };

/** Uids of the cards being moved (a second gesture on the same card waits for the first) */
const moving = new Set<string>();
export const isMoving = (uid: string): boolean => moving.has(uid);

/** The sentence of a refusal: the engine's message plus the rules that would be broken */
export function describeRefusal(msg: IntentMessage, rules: readonly BrokenRule[]): string {
  const m = t();
  const params = { ...msg.params };
  const status = params['status'];
  if (typeof status === 'string' && status in m.areas.core.states) params['status'] = m.areas.core.states[status as ProgressStatus];
  const base = m.intents[msg.code](params);
  const extra = [...new Set(rules)].map((r) => m.areas.core.rules[r]).filter(Boolean);
  return extra.length ? `${base}. ${extra.join('. ')}` : base;
}

const DIALOGS = new Set(['late', 'input']);

/** Moves a card to a column (see the top of this file). Never throws: the outcome says what happened */
export async function moveCard(nodeId: string, to: KanbanColumn, deps: MoveDeps = defaultDeps): Promise<MoveOutcome> {
  const m = t();
  const s = deps.getState();
  const plan = planOf(s);
  const ev = evaluationOf(s);
  if (!plan || !ev) return { ok: false, reason: m.areas.views.kanban.noPlan, openDetail: false };
  const node = plan.nodes[nodeId];
  if (!node) return { ok: false, reason: m.intents['step-unknown']({}), openDetail: false };
  if (s.share) return { ok: false, reason: m.areas.views.kanban.readOnly, openDetail: false };
  if (moving.has(node.uid) || s.busy[node.uid]) return { ok: false, reason: m.areas.views.kanban.busy({ title: node.title }), openDetail: false };
  const plan2: KanbanMove = planKanbanMove({ plan, ev, state: stateByKey(plan, s.nodes), lineStates: linesByKey(plan, s.lines) }, nodeId, to);
  if (plan2.kind === 'none') return { ok: true };
  if (plan2.kind === 'reject') return { ok: false, reason: describeRefusal(plan2.msg, plan2.rules), openDetail: plan2.rules.length > 0 || !!plan2.preview?.explanation };
  moving.add(node.uid);
  try {
    if (plan2.kind === 'force') {
      const handler = deps.forced();
      const rules = plan2.preview.exceptionsNeeded.map((r) => m.areas.core.rules[r]).join('. ');
      if (!handler) return { ok: false, reason: m.areas.views.kanban.needsException({ title: node.title, rules }), openDetail: true };
      const r = await handler({ nodeId, to: PROGRESS_OF_COLUMN[to], preview: plan2.preview });
      return r === 'done' ? { ok: true } : { ok: false, reason: m.areas.views.kanban.notConfirmed, openDetail: false };
    }
    if (plan2.kind === 'confirm') {
      const rules = plan2.rules.map((r) => m.areas.core.rules[r]).join('. ');
      const go = await deps.confirm(m.areas.views.kanban.confirmTitle({ title: node.title }), m.areas.views.kanban.confirmMessage({ rules }), m.areas.views.kanban.confirmButton);
      if (!go) return { ok: false, reason: m.areas.views.kanban.notConfirmed, openDetail: false };
    }
    for (const intent of plan2.intents) {
      const before = deps.getState();
      await deps.runIntent(intent);
      const after = deps.getState();
      if (after.dialog && DIALOGS.has(after.dialog.kind)) return { ok: 'dialog' };
      // Nothing changed: the intent was refused (runIntent already said why) or it failed
      if (after.nodes === before.nodes && after.offline.pending === before.offline.pending) return { ok: false, reason: m.areas.views.kanban.notMoved({ title: node.title }), openDetail: false };
    }
    const end = deps.getState();
    const p = planOf(end);
    const e = evaluationOf(end);
    const zone = p && e ? zoneOfNode(p, e, nodeId) : null;
    if (zone === to) return end.offline.localUids[node.uid] ? { ok: true, queued: true } : { ok: true };
    return { ok: false, reason: m.areas.views.kanban.notMoved({ title: node.title }), openDetail: true };
  } catch {
    return { ok: false, reason: m.areas.views.kanban.notMoved({ title: node.title }), openDetail: false };
  } finally {
    moving.delete(node.uid);
  }
}
