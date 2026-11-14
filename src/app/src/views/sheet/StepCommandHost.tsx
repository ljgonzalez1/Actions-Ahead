import { PLAN_LIMITS } from '@plan/config';
import type { CompiledPlan, TransitionPreview } from '@plan/core';
import { useEffect, useState } from 'react';
import { usePlan } from '../../app/plan.ts';
import { useI18n } from '../../i18n/index.ts';
import { Switch, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { BlockExplanationView } from './BlockExplanation.tsx';
import { confirmStepCommand, dismissStepCommand, installStepCommandActions, useStepCommandDialog } from './stepCommandRunner.ts';
import { describeEffects, describeRules } from './stepCommands.ts';
import '../editor/editor.css';

/**
 * Mounted once by the app: adds the state commands to the menu of every step and shows the dialog
 * of a command that needs a confirmation (AP2_CANCELAR_NODO effects, AP2_FORZAR_ESTADO exceptions).
 */
export function StepCommandHost() {
  useEffect(() => installStepCommandActions(), []);
  const d = useStepCommandDialog();
  const plan = usePlan();
  if (!d || !plan) return null;
  return <CommandDialog key={`${d.nodeId}-${d.command.id}`} plan={plan} />;
}

/** The effects of a transition on the other steps (who leaves the route, who keeps a way forward) */
export function EffectsList({ plan, preview }: { plan: CompiledPlan; preview: TransitionPreview }) {
  const { m } = useI18n();
  const lines = describeEffects(plan, preview.effects, m);
  if (!lines.length) return <p className="muted small">{m.areas.editor.effects.none}</p>;
  return (
    <ul className="effects-list">
      {lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}

function CommandDialog({ plan }: { plan: CompiledPlan }) {
  const { m } = useI18n();
  const d = useStepCommandDialog();
  const [reason, setReason] = useState('');
  const [understood, setUnderstood] = useState(false);
  // A new preview (the situation changed) must be confirmed again
  const digest = d?.preview?.digest ?? '';
  useEffect(() => setUnderstood(false), [digest]);
  if (!d) return null;
  const f = m.areas.editor.force;
  const forced = d.command.confirm === 'exception';
  const p = d.preview;
  const states = m.areas.core.states;
  const canConfirm = !d.busy && (!forced || (understood && !!p && !p.forbidden.length && p.allowed));
  return (
    <Modal
      title={forced ? f.title({ title: d.title }) : f.effectsTitle({ what: d.command.label, title: d.title })}
      icon={forced ? 'warning' : d.command.icon}
      tone={d.command.danger || forced ? 'danger' : 'default'}
      onClose={dismissStepCommand}
      locked={d.busy}
      size="md"
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={dismissStepCommand} disabled={d.busy} data-autofocus>
            {f.keep}
          </button>
          <button type="button" className={`btn ${d.command.danger || forced ? 'btn-danger' : 'btn-filled'}`} disabled={!canConfirm} onClick={() => void confirmStepCommand(reason)}>
            {d.busy ? <Busy /> : <Icon name={d.command.icon} />}
            {forced ? f.confirm : d.command.label}
          </button>
        </>
      }
    >
      <div className="stack-sm">
        {p && (
          <p className="transition-line">
            <span className={`state-pill is-${p.from}`}>{states[p.from]}</span>
            <Icon name="arrowForward" />
            <span className={`state-pill is-${p.to}`}>{states[p.to]}</span>
          </p>
        )}
        {d.reconfirm && (
          <p className="callout callout-warn" role="alert">
            <Icon name="warning" />
            {f.changed}
          </p>
        )}
        {forced && p && p.exceptionsNeeded.length > 0 && (
          <section aria-label={f.rulesLabel}>
            <h3 className="sheet-section-title">{f.rulesLabel}</h3>
            <ul className="rules-list">
              {describeRules(p.exceptionsNeeded, m).map((r) => (
                <li key={r}>
                  <Icon name="report" className="text-warn" />
                  {r}
                </li>
              ))}
            </ul>
          </section>
        )}
        {p && p.forbidden.length > 0 && (
          <section aria-label={f.forbiddenLabel} className="callout callout-error">
            <div className="stack-sm">
              <p className="text-strong">{f.forbiddenLabel}</p>
              <ul className="rules-list">
                {describeRules(p.forbidden, m).map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              {p.explanation && <BlockExplanationView plan={plan} explanation={p.explanation} compact onNavigate={dismissStepCommand} />}
            </div>
          </section>
        )}
        {p && (
          <section aria-label={f.effectsLabel}>
            <h3 className="sheet-section-title">{f.effectsLabel}</h3>
            <EffectsList plan={plan} preview={p} />
          </section>
        )}
        {forced && (
          <>
            <TextField label={f.reason} hint={f.reasonHint} value={reason} onChange={setReason} maxLength={PLAN_LIMITS.label} />
            <Switch label={f.understand} hint={f.understandHint} checked={understood} onChange={setUnderstood} disabled={d.busy || !p || p.forbidden.length > 0} />
          </>
        )}
        {!forced && <p className="field-hint">{f.keepHint}</p>}
        {d.error && (
          <p className="field-error" role="alert">
            <Icon name="error" />
            {d.error}
          </p>
        )}
      </div>
    </Modal>
  );
}
