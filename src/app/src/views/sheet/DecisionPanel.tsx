import type { CompiledPlan, Evaluation, Intent, PlanNode } from '@plan/core';
import { useMemo, useState } from 'react';
import { linesByKey, stateByKey } from '../../app/plan.ts';
import { runIntent } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { buildDecisionView, draftIntent, simulateIntent, toggleDraftOption, type IntentEffects } from './decisionModel.ts';
import { listTitles } from './stepCommands.ts';

/**
 * The decision card of the sheet (REQ_DECISION_ROUTES_UI, REQ_DECISION_DISCARD_UI): radios for one route,
 * checkboxes for several; what is marked is a provisional selection until «Confirm N routes»;
 * «Discard» / «Restore» next to every option (the same button, so the focus stays on its row);
 * discarding an option whose branch has progress asks first, showing which steps leave the route.
 */
export function DecisionPanel({ plan, ev, node }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode }) {
  const { m } = useI18n();
  const x = m.areas.editor.decision;
  const nodes = useStore((s) => s.nodes);
  const lines = useStore((s) => s.lines);
  const nowMs = useStore((s) => s.nowMs);
  const readOnly = useStore((s) => s.share !== null);
  const busy = useStore((s) => !!s.busy[node.uid]);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [close, setClose] = useState(false);
  /** A discard waiting for confirmation (its branch has progress) */
  const [asking, setAsking] = useState<{ option: string; effects: IntentEffects } | null>(null);
  const view = useMemo(() => buildDecisionView(plan, ev, node.id, draft), [plan, ev, node.id, draft]);
  const simulate = (intent: Intent): IntentEffects => simulateIntent(plan, ev, stateByKey(plan, nodes), new Date(nowMs), linesByKey(plan, lines), intent);
  const confirmEffects = view.changed ? simulate(draftIntent(node.id, view, close)) : null;
  const locked = readOnly || busy;

  const send = async (intent: Intent) => {
    await runIntent(intent);
    setDraft(null);
    setAsking(null);
  };
  const discardOrRestore = (option: string, restore: boolean) => {
    if (restore) return void send({ type: 'restore', nodeId: node.id, option });
    const intent: Intent = { type: 'discard', nodeId: node.id, option };
    const effects = simulate(intent);
    // Progress already saved on the branch: explain the effect before changing it
    if (effects.withProgress.length || effects.excluded.length) setAsking({ option, effects });
    else void send(intent);
  };
  const name = `dec-${node.uid}`;

  return (
    <section className="decision-panel" aria-label={m.sheet.options}>
      <p className="decision-mode">
        <Icon name={view.selection === 'multiple' ? 'checklist' : 'callSplit'} />
        {view.selection === 'multiple' ? x.modeMultiple : x.modeSingle}
        {view.saved.length > 0 && <span className="muted"> · {x.savedCount({ n: view.saved.length })}</span>}
      </p>
      {!view.ready && <p className="field-hint">{x.notReady}</p>}
      <ul className="decision-rows" role={view.selection === 'single' ? 'radiogroup' : 'group'} aria-label={x.choose}>
        {view.rows.map((r) => {
          const id = `${name}-${r.label}`;
          return (
            <li key={r.label} className={`decision-row is-${r.status} ${r.marked ? 'is-marked' : ''}`}>
              <label className="decision-choice" htmlFor={id}>
                <input
                  id={id}
                  type={view.selection === 'single' ? 'radio' : 'checkbox'}
                  name={name}
                  checked={r.marked}
                  disabled={locked || r.status === 'discarded' || (r.status === 'unavailable' && !r.marked) || !view.ready}
                  onChange={() => setDraft(toggleDraftOption(view, r.label))}
                  onClick={(e) => {
                    // A marked radio can be unmarked (back to no route)
                    if (view.selection === 'single' && r.marked) {
                      e.preventDefault();
                      setDraft(toggleDraftOption(view, r.label));
                    }
                  }}
                />
                <span className="decision-label">
                  {r.label}
                  {r.detour && <small>{m.sheet.detour}</small>}
                  {r.note && <small>{r.note}</small>}
                  {r.expired && <small className="text-error">{m.sheet.expired}</small>}
                </span>
                <span className={`decision-status is-${r.status}`}>{x.status[r.status]}</span>
              </label>
              {(r.canDiscard || r.canRestore) && (
                <button type="button" className="btn btn-text btn-sm" disabled={locked} aria-label={`${r.canRestore ? x.restore : x.discard}: ${r.label}`} onClick={() => discardOrRestore(r.label, r.canRestore)}>
                  <Icon name={r.canRestore ? 'undo' : 'close'} />
                  {r.canRestore ? x.restore : x.discard}
                </button>
              )}
              {asking?.option === r.label && (
                <div className="decision-ask" role="alert">
                  <p>{asking.effects.excluded.length ? x.discardEffects({ option: r.label, steps: listTitles(plan, asking.effects.excluded, m) }) : x.discardNoEffects({ option: r.label })}</p>
                  {asking.effects.withProgress.length > 0 && <p className="text-strong">{x.discardProgress({ steps: listTitles(plan, asking.effects.withProgress, m) })}</p>}
                  <div className="chip-row">
                    <button type="button" className="btn btn-danger btn-sm" disabled={locked} onClick={() => void send({ type: 'discard', nodeId: node.id, option: r.label })}>
                      {x.discard}
                    </button>
                    <button type="button" className="btn btn-text btn-sm" onClick={() => setAsking(null)}>
                      {x.keepOption}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {view.allDiscarded && (
        <p className="callout callout-warn" role="status">
          <Icon name="warning" />
          {x.allDiscarded}
        </p>
      )}
      {view.selection === 'multiple' && view.draft.length > 0 && (
        <label className="check-row">
          <input type="checkbox" checked={close || (view.closed && !view.changed)} disabled={locked} onChange={(e) => setClose(e.target.checked)} />
          <span>{x.closeSelection}</span>
        </label>
      )}
      {(view.changed || (view.selection === 'multiple' && close && !view.closed)) && (
        <div className="decision-confirm">
          {confirmEffects && confirmEffects.excluded.length > 0 && <p className="field-hint">{x.confirmEffects({ steps: listTitles(plan, confirmEffects.excluded, m) })}</p>}
          {confirmEffects?.withProgress.length ? <p className="field-hint text-strong">{x.discardProgress({ steps: listTitles(plan, confirmEffects.withProgress, m) })}</p> : null}
          <div className="chip-row">
            <button type="button" className="btn btn-filled" disabled={locked || !view.ready || confirmEffects?.rejected} onClick={() => void send(draftIntent(node.id, view, close))}>
              {busy ? <Busy /> : <Icon name="check" />}
              {view.draft.length ? x.confirm({ n: view.activates }) : x.confirmNone}
            </button>
            <button
              type="button"
              className="btn btn-text"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setClose(false);
              }}
            >
              {m.common.cancel}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
