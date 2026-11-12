import type { ProgressStatus } from '@plan/config';
import { planIntent, previewTransition, type BrokenRule, type CompiledPlan, type Evaluation, type Intent, type LineStateMap, type StateMap, type TransitionEffects, type TransitionPreview } from '@plan/core';
import type { Messages } from '@plan/i18n';
import type { IconName } from '../../lib/icons.ts';

/**
 * AP2_HACIENDO_UI, AP2_CANCELAR_NODO, AP2_FORZAR_ESTADO, AP2_TIMERS_FORZAR: the state commands of a
 * step («Start», «Pause», «Cancel», «Restore», «Mark as failed», and the forced variants that need
 * an exception). One list, used by the context menu of the diagram (`registerNodeAction`), the sheet
 * and the editor, so every place offers the same transitions with the same rules:
 *
 *  · a normal transition goes through `planIntent` (the same check the server runs) and `runIntent`;
 *  · a transition the engine rejects is listed disabled with the rejection in its own words;
 *  · when the rejection can be overridden by a confirmed exception (`previewTransition`: a timer that
 *    has not come, a block…) a forced variant is offered: it shows the rules it breaks and its
 *    effects, asks an explicit confirmation and is revalidated by the server;
 *  · a rule that can never be forced (requirements, a route not taken, an occupied XOR group, a
 *    cancelled line) is explained with the staged plan of `explainBlock` instead.
 *
 * Pure: everything it needs is passed in (the tests call it with a plan, a state and a clock).
 * Previews are computed only where they are shown (the hint of «Cancel», a forced variant); the
 * dialog of «Mark as failed» computes its own when it opens.
 */

export type StepCommandId = 'start' | 'force-start' | 'pause' | 'complete-forced' | 'cancel' | 'uncancel' | 'fail';

/** How the command is confirmed before it is sent */
export type StepConfirm = 'none' | 'effects' | 'exception';

export interface StepCommand {
  id: StepCommandId;
  /** State the step goes to */
  to: ProgressStatus;
  /** The intent sent for a normal transition (null for a forced one: it is a transition commit) */
  intent: Intent | null;
  label: string;
  icon: IconName;
  disabled: boolean;
  /** Why it is disabled, or what it will do (effects) */
  hint?: string;
  confirm: StepConfirm;
  /** The preview on the current state (cancel, forced transitions; null: computed when needed) */
  preview: TransitionPreview | null;
  danger?: boolean;
}

export interface StepCommandInput {
  plan: CompiledPlan;
  ev: Evaluation;
  /** Progress by step key (the one the evaluation was made with) */
  state: StateMap;
  lines?: LineStateMap;
  now: Date;
  id: string;
  readOnly: boolean;
  m: Messages;
}

/** Steps listed by name in a hint before «and N more» */
const SHOWN_IN_HINT = 3;

/** «A, B, C and 2 more» */
export function listTitles(plan: CompiledPlan, ids: readonly string[], m: Messages, shown = SHOWN_IN_HINT): string {
  const names = ids.slice(0, shown).map((id) => plan.nodes[id]?.title ?? id);
  const more = ids.length - names.length;
  return more > 0 ? m.areas.editor.effects.andMore({ list: names.join(', '), n: more }) : names.join(', ');
}

/**
 * What a transition does to the other steps, in one sentence per kind of effect (AP2_CANCELAR_NODO:
 * which successors leave the route and which keep an alternative still open). Notes follow their
 * step and are not listed; a step that leaves the route is never also «still open».
 */
export function describeEffects(plan: CompiledPlan, effects: TransitionEffects, m: Messages): string[] {
  const x = m.areas.editor.effects;
  const shown = (ids: readonly string[]): string[] => ids.filter((k) => !!plan.nodes[k] && plan.nodes[k]?.kind !== 'note' && plan.nodes[k]?.kind !== 'start');
  const excluded = shown(effects.nowExcluded);
  const open = shown(effects.stillOpen).filter((k) => !excluded.includes(k));
  const available = shown(effects.nowAvailable);
  const waiting = shown(effects.nowWaiting);
  const failed = shown(effects.nowFailed);
  const dates = shown(effects.datesChanged);
  const out: string[] = [];
  if (excluded.length) out.push(x.excluded({ steps: listTitles(plan, excluded, m) }));
  if (open.length) out.push(x.stillOpen({ steps: listTitles(plan, open, m) }));
  if (available.length) out.push(x.available({ steps: listTitles(plan, available, m) }));
  if (waiting.length) out.push(x.waiting({ steps: listTitles(plan, waiting, m) }));
  if (failed.length) out.push(x.failed({ steps: listTitles(plan, failed, m) }));
  if (dates.length) out.push(x.dates({ steps: listTitles(plan, dates, m) }));
  return out;
}

/** The rules a forced transition breaks, as sentences */
export function describeRules(rules: readonly BrokenRule[], m: Messages): string[] {
  return rules.map((r) => m.areas.core.rules[r]);
}

/** The text of a rejected intent (null when the engine accepts it) */
function rejectionText(plan: CompiledPlan, ev: Evaluation, intent: Intent, m: Messages): string | null {
  const r = planIntent(plan, ev, intent);
  return r.rejected ? m.intents[r.msg.code](r.msg.params) : null;
}

/** A wait whose timer has not come yet (AP2_TIMERS_FORZAR: completing it is an exception) */
export function isTimerAhead(plan: CompiledPlan, ev: Evaluation, id: string, now: Date): boolean {
  const node = plan.nodes[id];
  const t = ev.nodes[id]?.timing;
  const at = t?.autoAt ?? t?.scheduled ?? null;
  return node?.kind === 'wait' && !!at && now.getTime() < at.date.getTime();
}

/**
 * The state commands that apply to step `id` now (empty for a shared link, the start and notes).
 * Order: the progress commands first (start / pause / forced completion), then cancel / restore and
 * fail, which change the route of other steps.
 */
export function listStepCommands(input: StepCommandInput): StepCommand[] {
  const { plan, ev, state, now, id, readOnly, m } = input;
  const node = plan.nodes[id];
  const ne = ev.nodes[id];
  if (readOnly || !node || !ne || node.kind === 'start' || node.kind === 'note') return [];
  const c = m.areas.editor.commands;
  const preview = (to: ProgressStatus): TransitionPreview => previewTransition(plan, state, now, { nodeId: id, to }, input.lines ?? {});
  const out: StepCommand[] = [];
  const cancelled = ne.record.phase === 'cancelled';
  const failed = ne.record.phase === 'failed';

  // Start / pause (AP2_HACIENDO_UI): only for steps a person does
  if (node.checkable && !ne.done && !cancelled && !failed) {
    if (ne.progress === 'doing') {
      out.push({ id: 'pause', to: 'pending', intent: { type: 'pause', nodeId: id }, label: c.pause, icon: 'pause', disabled: false, hint: c.pauseHint, confirm: 'none', preview: null });
    } else {
      const intent: Intent = { type: 'start', nodeId: id };
      const rejected = rejectionText(plan, ev, intent, m);
      if (!rejected) out.push({ id: 'start', to: 'doing', intent, label: c.start, icon: 'play', disabled: false, hint: c.startHint, confirm: 'none', preview: null });
      else {
        const p = preview('doing');
        // A rule a confirmed exception can override: «Start anyway…» (AP2_FORZAR_ESTADO)
        if (p.allowed && !p.forbidden.length && p.exceptionsNeeded.length) out.push({ id: 'force-start', to: 'doing', intent: null, label: c.forceStart, icon: 'play', disabled: false, hint: rejected, confirm: 'exception', preview: p });
        else out.push({ id: 'start', to: 'doing', intent, label: c.start, icon: 'play', disabled: true, hint: rejected, confirm: 'none', preview: p });
      }
    }
  }

  // Completion that needs an exception (a timer not due yet, a block…). A wait before its time is
  // completed through the exception (AP2_TIMERS_FORZAR), even when a plain check would pass
  if (node.checkable && !ne.done && !cancelled) {
    const check = planIntent(plan, ev, { type: 'check', nodeId: id });
    const rejected = !!check.rejected && !check.needsLateConfirm && !check.needsInput;
    const timer = isTimerAhead(plan, ev, id, now);
    if (rejected || timer) {
      const p = preview('done');
      const early = p.exceptionsNeeded.includes('timer-early');
      if (p.allowed && !p.forbidden.length && p.exceptionsNeeded.length && (rejected || early))
        out.push({
          id: 'complete-forced',
          to: 'done',
          intent: null,
          label: early ? c.completeEarly : c.completeForced,
          icon: 'check',
          disabled: false,
          hint: rejected ? m.intents[check.msg.code](check.msg.params) : c.completeEarlyHint,
          confirm: 'exception',
          preview: p,
        });
    }
  }

  // Cancel / restore (AP2_CANCELAR_NODO): the preview says which successors leave the route
  if (cancelled) {
    const intent: Intent = { type: 'uncancel', nodeId: id };
    const rejected = rejectionText(plan, ev, intent, m);
    out.push({ id: 'uncancel', to: 'pending', intent, label: c.uncancel, icon: 'undo', disabled: !!rejected, hint: rejected ?? c.uncancelHint, confirm: 'none', preview: null });
  } else if (!ne.done) {
    const intent: Intent = { type: 'cancel', nodeId: id };
    const rejected = rejectionText(plan, ev, intent, m);
    const p = rejected ? null : preview('cancelled');
    const effects = p ? describeEffects(plan, p.effects, m) : [];
    out.push({ id: 'cancel', to: 'cancelled', intent, label: c.cancel, icon: 'cancel', disabled: !!rejected, hint: rejected ?? (effects.length ? effects.join(' ') : c.cancelNoEffects), confirm: 'effects', preview: p, danger: true });
  }

  // Mark as failed (a forced state of its own: it never counts as done)
  if (!ne.done && !cancelled && !failed) {
    const intent: Intent = { type: 'fail', nodeId: id };
    const rejected = rejectionText(plan, ev, intent, m);
    out.push({ id: 'fail', to: 'failed', intent, label: c.fail, icon: 'dangerous', disabled: !!rejected, hint: rejected ?? c.failHint, confirm: 'effects', preview: null, danger: true });
  }
  return out;
}

/** The inverse intent of a normal transition, for «Undo» (null when there is none) */
export function inverseIntent(intent: Intent): Intent | null {
  switch (intent.type) {
    case 'start':
      return { type: 'pause', nodeId: intent.nodeId };
    case 'pause':
      return { type: 'start', nodeId: intent.nodeId };
    case 'cancel':
      return { type: 'uncancel', nodeId: intent.nodeId };
    case 'uncancel':
      return { type: 'cancel', nodeId: intent.nodeId };
    default:
      return null;
  }
}
