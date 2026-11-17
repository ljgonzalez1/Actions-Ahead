import type { CompiledPlan, Evaluation } from '@plan/core';
import { useId } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { previewBusinessDayRule, readBusinessDays } from './draft/businessDays.ts';
import type { DateValue } from './model.ts';

/**
 * REQ_DATES_BUSINESS_DAYS_EDITOR: «N business days after completing X» for any date of a step, the same
 * piece in both modes. The requirement is chosen from the plan by its uid (written as its key), N is
 * an integer ≥ 0, and the preview says, with the working calendar of the plan, which day it gives
 * from the real completion of X — or that it is waiting for X — and which days were skipped.
 */
export function BusinessDayRule({ plan, ev, self, value, onChange, fieldLabel }: { plan: CompiledPlan; ev: Evaluation | null; self: string | null; value: DateValue; onChange: (v: DateValue) => void; fieldLabel: string }) {
  const { m, fmt } = useI18n();
  const x = m.areas.editor.bd;
  const id = useId();
  const p = previewBusinessDayRule(plan, ev, self, value);
  const n = readBusinessDays(value.amount || '0');
  const options = plan.topo.filter((k) => k !== self && plan.nodes[k]?.kind !== 'start' && plan.nodes[k]?.kind !== 'note');
  const lanes = plan.lanes.filter((l) => !l.synthetic);
  const uidOf = (key: string) => plan.nodes[key]?.uid ?? '';
  const keyOf = (uid: string) => plan.uidToId[uid] ?? '';
  return (
    <div className="bd-rule" role="group" aria-label={x.label}>
      <div className="relative-grid">
        <div className="field">
          <label htmlFor={`${id}-n`} className="field-label">
            {x.days}
          </label>
          <div className={`field-box ${!n.ok ? 'field-invalid' : ''}`}>
            <input id={`${id}-n`} type="number" min={0} step={1} inputMode="numeric" value={value.amount} onChange={(e) => onChange({ ...value, amount: e.target.value, sign: '+', unit: 'bd', field: 'done', mode: 'relative' })} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-s`} className="field-label">
            {x.after}
          </label>
          <div className="field-box field-select">
            <select id={`${id}-s`} value={uidOf(value.step)} onChange={(e) => onChange({ ...value, step: keyOf(e.target.value), field: 'done', unit: 'bd', mode: 'relative', sign: '+' })}>
              <option value="">{m.editor.pickStep}</option>
              {lanes.map((l) => (
                <optgroup key={l.uid} label={l.name}>
                  {options
                    .filter((k) => plan.nodes[k]?.lane === l.id)
                    .map((k) => (
                      <option key={k} value={uidOf(k)}>
                        {plan.nodes[k]?.title ?? k}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <Icon name="expandMore" className="field-chevron" />
          </div>
        </div>
      </div>
      <p className="field-hint">{x.sets({ field: fieldLabel })}</p>
      {p.status === 'invalid' ? (
        <p className="field-error" role="alert">
          <Icon name="error" />
          {x.problems[p.problem ?? 'step-missing']}
        </p>
      ) : p.status === 'pending' ? (
        <p className="range-control-note">
          <Icon name="hourglass" />
          {x.pending({ step: plan.nodes[value.step]?.title ?? value.step })}
        </p>
      ) : (
        <div className="range-control-note">
          <Icon name="event" />
          <span>
            {x.computed({ date: p.result ? fmt.day(p.result) : '', anchor: p.anchor ? fmt.dateTime(p.anchor) : '', step: plan.nodes[value.step]?.title ?? value.step })}
            {p.skipped.length > 0 && <> {x.skipped({ n: p.skipped.length })}</>}
            {p.holidays.length > 0 && <> {x.holidays({ days: p.holidays.map((d) => fmt.day(d)).join(', ') })}</>}
          </span>
        </div>
      )}
      {n.ok && n.n === 0 && p.status !== 'invalid' && <p className="field-hint">{x.zero}</p>}
    </div>
  );
}
