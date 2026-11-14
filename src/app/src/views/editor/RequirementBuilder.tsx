import { PLAN_LIMITS } from '@plan/config';
import type { CompiledPlan } from '@plan/core';
import { useI18n } from '../../i18n/index.ts';
import { SelectField, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { StepSelect } from './inputs.tsx';
import { reqToDoc, type ReqItem, type ReqValue } from './model.ts';

/** Requirements: a list of steps (all or any of them), each one optionally with a decision option */
export function RequirementBuilder({ plan, self, value, onChange, decisions, error }: { plan: CompiledPlan; self: string | null; value: ReqValue; onChange: (v: ReqValue) => void; decisions: (k: string) => string[]; error: string | null }) {
  const { m } = useI18n();
  const e = m.editor;
  const setItem = (i: number, p: Partial<ReqItem>) => onChange({ ...value, items: value.items.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  return (
    <fieldset id="ed-req" tabIndex={-1} className={`req-builder span-2 ${error ? 'field-invalid' : ''}`}>
      <legend className="field-label">{e.requires}</legend>
      <p className="field-hint">{e.requiresHint}</p>
      <div className="seg" role="radiogroup" aria-label={e.requires}>
        {(['all', 'any', 'text'] as const).map((mode) => (
          <button key={mode} type="button" role="radio" aria-checked={value.mode === mode} onClick={() => onChange({ ...value, mode, text: mode === 'text' && !value.text ? (reqToText(value) ?? '') : value.text })}>
            {mode === 'all' ? e.requiresAll : mode === 'any' ? e.requiresAny : e.advancedExpression}
          </button>
        ))}
      </div>
      {value.mode === 'text' ? (
        <TextField label={e.advancedExpression} value={value.text} onChange={(v) => onChange({ ...value, text: v })} hint={e.expressionHint} spellCheck={false} maxLength={PLAN_LIMITS.expression} />
      ) : (
        <div className="req-items">
          {value.items.length === 0 && <p className="muted small">{m.sheet.noRequirements}</p>}
          {value.items.map((it, i) => {
            const opts = decisions(it.step);
            return (
              <div key={i} className="req-item">
                <div className="flex-1 min-w-0">
                  <StepSelect plan={plan} value={it.step} onChange={(v) => setItem(i, { step: v, option: '' })} label={e.requirementN({ n: i + 1 })} exclude={self} />
                </div>
                {opts.length > 0 && <SelectField label={e.option} value={it.option} onChange={(v) => setItem(i, { option: v })} options={[{ value: '', label: e.anyOption }, ...opts.map((o) => ({ value: o, label: o }))]} />}
                <IconButton icon="close" label={m.chips.value({ label: e.remove, value: plan.nodes[it.step]?.title ?? it.step })} onClick={() => onChange({ ...value, items: value.items.filter((_, j) => j !== i) })} className="icon-btn-sm" />
              </div>
            );
          })}
          <button type="button" className="btn btn-text btn-sm self-start" onClick={() => onChange({ ...value, items: [...value.items, { step: '', option: '', label: '', strong: false }] })}>
            <Icon name="addLink" />
            {e.addRequirement}
          </button>
        </div>
      )}
      {error && (
        <span className="field-error" role="alert">
          <Icon name="error" />
          {error}
        </span>
      )}
    </fieldset>
  );
}

function reqToText(v: ReqValue): string | null {
  const d = reqToDoc(v);
  return typeof d === 'string' ? d : null;
}
