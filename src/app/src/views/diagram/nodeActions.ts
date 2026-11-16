import { applyOps, evaluatePlan, newlyAvailable, newUid, planIntent, type CompiledPlan, type Evaluation, type Intent } from '@plan/core';
import { findStep, type StepDoc } from '@plan/core/file';
import type { EditOp, NewStep } from '@plan/core/edit';
import { applyEdit } from '../../app/editing.ts';
import { sendEdit } from '../../app/edits.ts';
import { navigateToUid } from '../../app/navigate.ts';
import { evaluationOf, linesByKey, planOf, stateByKey } from '../../app/plan.ts';
import { runIntent } from '../../app/progress.ts';
import { getState } from '../../app/store.ts';
import { openDialog, openEditor, openNode, showSnack } from '../../app/ui.ts';
import { canUndoStep, currentUndoScope, pushUndo, undoLast } from '../../app/undo.ts';
import { t } from '../../i18n/index.ts';
import { copyText } from '../../lib/files.ts';
import type { IconName } from '../../lib/icons.ts';

/**
 * REQ_MENU_NODE, REQ_TOOLS: the actions of a step, the same for its context menu (right
 * click, Shift+F10, long press, the «more» button of its sheet) and with the same validations as the
 * sheet: what applies depends on its kind, its state and the permissions (a shared link only reads).
 * An action that does not apply now is listed disabled with why («Needs “Pay the deposit” first»),
 * never hidden without explanation; completing one says what it would unlock before doing it.
 *
 * Other areas add actions with `registerNodeAction` (cancelling a step, the «doing» state…).
 */

export interface NodeAction {
  id: string;
  icon: IconName;
  label: string;
  run: () => void;
  disabled?: boolean;
  /** Why it is disabled, or what it will do (effects) */
  hint?: string;
  danger?: boolean;
  divider?: boolean;
}

export interface NodeActionContext {
  plan: CompiledPlan;
  ev: Evaluation;
  id: string;
  readOnly: boolean;
  /** The diagram's own tools (highlight the connections…) */
  highlight?: { active: boolean; toggle: () => void };
}

export type NodeActionProvider = (ctx: NodeActionContext) => NodeAction[];
const providers: NodeActionProvider[] = [];

/** Extra actions for the menu of a step (another area: cancel a step, mark it «doing»…) */
export function registerNodeAction(p: NodeActionProvider): () => void {
  providers.push(p);
  return () => {
    const i = providers.indexOf(p);
    if (i >= 0) providers.splice(i, 1);
  };
}

/** What completing step `id` would unlock (titles), simulated with the engine; null when it cannot be completed */
export function previewComplete(plan: CompiledPlan, ev: Evaluation, id: string): string[] | null {
  const r = planIntent(plan, ev, { type: 'check', nodeId: id });
  if (r.rejected || !r.ops.length || r.needsInput || r.needsLateConfirm) return null;
  const s = getState();
  const now = new Date(s.nowMs);
  const state = applyOps(stateByKey(plan, s.nodes), r.ops, now.toISOString());
  const after = evaluatePlan(plan, state, now, linesByKey(plan, s.lines));
  return newlyAvailable(ev, after).map((x) => plan.nodes[x]?.title ?? x);
}

/**
 * Checks or unchecks a step through the normal path (rules, confirmations, offline handling) and,
 * once the server confirmed it, keeps how to undo it (REQ_TOOLS)
 */
export async function toggleWithUndo(id: string): Promise<void> {
  const recordedIn = currentUndoScope();
  const before = evaluationOf(getState())?.nodes[id]?.record.checked ?? false;
  await runIntent({ type: 'toggle', nodeId: id });
  const s = getState();
  const after = evaluationOf(s)?.nodes[id]?.record.checked ?? false;
  if (after === before) return;
  const title = planOf(s)?.nodes[id]?.title ?? id;
  const m = t().areas.diagram.undo;
  pushUndo({
    label: after ? m.checked({ title }) : m.unchecked({ title }),
    steps: [id],
    conflict: () => ((evaluationOf(getState())?.nodes[id]?.record.checked ?? false) === after ? null : m.changedSince),
    undo: () => setChecked(id, before),
    redo: () => setChecked(id, after),
    redoConflict: () => ((evaluationOf(getState())?.nodes[id]?.record.checked ?? false) === before ? null : m.changedSince),
  }, recordedIn);
}

/** Sets a step checked or not (quietly: the undo notice is the one shown); true when confirmed */
async function setChecked(id: string, checked: boolean): Promise<boolean> {
  const intent: Intent = checked ? { type: 'check', nodeId: id, confirmLate: true } : { type: 'uncheck', nodeId: id };
  await runIntent(intent, { quiet: true });
  return (evaluationOf(getState())?.nodes[id]?.record.checked ?? false) === checked;
}

/** The fields of a step as a new one (another uid and key, same line, requirements and details) */
export function duplicateFields(step: StepDoc, title: string): NewStep {
  const { uid: _uid, id: _id, state: _state, ...rest } = structuredClone(step);
  void _uid;
  void _id;
  void _state;
  return { ...rest, title };
}

/** REQ_MENU_NODE «Duplicate»: a copy next to it (one edit), then the person is taken to it */
export async function duplicateStep(id: string): Promise<boolean> {
  const s = getState();
  const plan = planOf(s);
  const node = plan?.nodes[id];
  const doc = s.data?.document;
  if (!plan || !node || !doc) return false;
  const found = findStep(doc, node.uid);
  if (!found) return false;
  const m = t().areas.diagram;
  const recordedIn = currentUndoScope();
  const uid = newUid();
  const ops: EditOp[] = [{ op: 'step.create', uid, line: found.line.uid, step: duplicateFields(found.step, m.node.copyTitle({ title: node.title })) }];
  const r = await applyEdit(ops);
  if (!r.ok) {
    if (r.issues.length) showSnack(m.node.duplicateFailed, undefined, 'error');
    return false;
  }
  const created = r.uidMap[uid] ?? uid;
  pushUndo({
    label: m.undo.duplicated({ title: node.title }),
    steps: [id],
    conflict: () => (planOf(getState())?.uidToId[created] ? null : m.undo.changedSince),
    undo: async () => (await sendEdit([{ op: 'step.delete', uid: created, detach: true }])).ok,
    redo: null,
  }, recordedIn);
  navigateToUid(created, { sheet: true });
  return true;
}

/** A reference that does not change when the step is renamed or moved: its uid, in a link to it */
export function stepReference(uid: string, origin = typeof location === 'undefined' ? '' : location.origin): string {
  return `${origin}/?step=${uid}`;
}

export async function copyStepReference(id: string): Promise<void> {
  const node = planOf(getState())?.nodes[id];
  if (!node) return;
  const m = t().areas.diagram.node;
  const ok = await copyText(stepReference(node.uid));
  showSnack(ok ? m.referenceCopied({ title: node.title }) : m.referenceFailed, undefined, ok ? 'neutral' : 'error');
}

/** Every action of step `id`, in the order of the menu */
export function nodeActions(ctx: NodeActionContext): NodeAction[] {
  const { plan, ev, id, readOnly } = ctx;
  const node = plan.nodes[id];
  const ne = ev.nodes[id];
  if (!node || !ne) return [];
  const m = t();
  const d = m.areas.diagram.node;
  const out: NodeAction[] = [{ id: 'open', icon: 'article', label: d.open, run: () => openNode(id, { sheet: true }) }];
  if (!readOnly && node.checkable) {
    if (ne.record.checked) out.push({ id: 'uncheck', icon: 'undo', label: m.sheet.uncheck, run: () => void toggleWithUndo(id) });
    else {
      const r = planIntent(plan, ev, { type: 'check', nodeId: id });
      const unlocks = previewComplete(plan, ev, id);
      const blocked = r.rejected && !r.needsLateConfirm;
      out.push({
        id: 'complete',
        icon: 'check',
        label: r.needsLateConfirm ? m.sheet.checkLate : m.sheet.check,
        disabled: blocked,
        hint: blocked ? m.intents[r.msg.code](r.msg.params) : r.needsInput ? d.needsValue : unlocks?.length ? d.unlocks({ steps: unlocks.slice(0, 3).join(', '), more: Math.max(0, unlocks.length - 3) }) : undefined,
        run: () => void toggleWithUndo(id),
      });
    }
  }
  if (!readOnly && node.kind === 'decision') out.push({ id: 'choose', icon: 'callSplit', label: ne.choice ? d.changeChoice : d.choose, run: () => openNode(id, { sheet: true }) });
  for (const p of providers) {
    try {
      out.push(...p(ctx));
    } catch (e) {
      console.warn('[plan] node action provider failed', e);
    }
  }
  if (!readOnly) {
    out.push({ id: 'edit', icon: 'edit', label: m.sheet.edit, run: () => openEditor({ kind: 'step', uid: node.uid }), divider: true });
    out.push({ id: 'duplicate', icon: 'contentCopy', label: d.duplicate, run: () => void duplicateStep(id), disabled: !!node.series, hint: node.series ? d.duplicateSeries : undefined });
  }
  out.push({ id: 'connections', icon: 'connections', label: d.connections, run: () => openNode(id, { sheet: true }), divider: true });
  if (ctx.highlight) out.push({ id: 'highlight', icon: 'highlight', label: ctx.highlight.active ? d.unhighlight : d.highlight, run: ctx.highlight.toggle });
  out.push({ id: 'reference', icon: 'link', label: d.copyReference, run: () => void copyStepReference(id) });
  if (!readOnly) {
    const undoable = canUndoStep(id);
    out.push({
      id: 'undo',
      icon: 'undo',
      label: m.areas.diagram.commands.undo,
      disabled: !undoable,
      hint: undoable ? undefined : d.nothingToUndo,
      divider: true,
      run: () =>
        void undoLast(id).then((r) => {
          const u = m.areas.diagram.undo;
          if (r.ok) showSnack(u.undone({ what: r.label }));
          else if (r.reason === 'conflict') showSnack(u.conflict({ what: r.label ?? '', why: r.detail ?? '' }), undefined, 'warn');
        }),
    });
    out.push({ id: 'delete', icon: 'del', label: m.common.delete, danger: true, run: () => openDialog({ kind: 'deleteStep', uid: node.uid }) });
  }
  return out;
}
