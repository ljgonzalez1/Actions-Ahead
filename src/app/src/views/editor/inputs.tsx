import type { CompiledPlan, Evaluation } from '@plan/core';
import { useId, useState } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Markdown } from '../ui/Markdown.tsx';
import { DATE_UNITS, type DateMode, type DateValue, type DurationValue, type Unit } from './model.ts';
import { BusinessDayRule } from './BusinessDayRule.tsx';
import { isBusinessDayRule, makeBusinessDayRule } from './draft/businessDays.ts';

/** Fields of a step another date can refer to («X.end + 2 d») */
const REF_FIELDS = ['', 'end', 'not_before', 'due', 'deadline', 'auto', 'value', 'done'] as const;
const FIELD_KEYS: Record<(typeof REF_FIELDS)[number], 'date' | 'end' | 'notBefore' | 'due' | 'deadline' | 'auto' | 'value' | 'done'> = {
  '': 'date',
  end: 'end',
  not_before: 'notBefore',
  due: 'due',
  deadline: 'deadline',
  auto: 'auto',
  value: 'value',
  done: 'done',
};

export function StepSelect({ plan, value, onChange, label, exclude, allowEmpty = true, id }: { plan: CompiledPlan; value: string; onChange: (v: string) => void; label: string; exclude?: string | null; allowEmpty?: boolean; id?: string }) {
  const { m } = useI18n();
  const own = useId();
  const lanes = plan.lanes.filter((l) => !l.synthetic);
  return (
    <div className="field">
      <label htmlFor={id ?? own} className="field-label">
        {label}
      </label>
      <div className="field-box field-select">
        <select id={id ?? own} value={value} onChange={(e) => onChange(e.target.value)}>
          {allowEmpty && <option value="">{m.editor.pickStep}</option>}
          {lanes.map((l) => (
            <optgroup key={l.uid} label={l.name}>
              {plan.topo
                .filter((k) => plan.nodes[k]?.lane === l.id && k !== exclude && plan.nodes[k]?.kind !== 'note')
                .map((k) => (
                  <option key={k} value={k}>
                    {plan.nodes[k]?.title ?? k} ({k})
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <Icon name="expandMore" className="field-chevron" />
      </div>
    </div>
  );
}

/** A date: none, a day, a day and a time, relative to another step, or an expression */
export function DateInput({
  label,
  value,
  onChange,
  plan,
  self,
  error,
  modes = ['none', 'day', 'time', 'relative', 'text'],
  businessDays,
  id: fieldId,
}: {
  label: string;
  value: DateValue;
  onChange: (v: DateValue) => void;
  plan: CompiledPlan;
  self: string | null;
  error?: string | null;
  modes?: DateMode[];
  /** v0.8.3 AP2_FECHAS_HABILES_EDITOR: offer «N business days after completing a step» */
  businessDays?: { ev: Evaluation | null };
  id?: string;
}) {
  const { m } = useI18n();
  const id = useId();
  const e = m.editor;
  const names: Record<DateMode, string> = { none: e.dateNone, day: e.dateDay, time: e.dateTime, relative: e.dateRelative, text: e.advancedExpression };
  const set = (p: Partial<DateValue>) => onChange({ ...value, ...p });
  const bd = !!businessDays && isBusinessDayRule(value);
  return (
    <fieldset id={fieldId} tabIndex={fieldId ? -1 : undefined} className={`date-input ${error ? 'field-invalid' : ''}`}>
      <legend className="field-label">{label}</legend>
      <div className="field-box field-select">
        <select
          aria-label={m.chips.value({ label, value: e.dateMode })}
          value={bd ? 'bd' : value.mode}
          onChange={(ev) => (ev.target.value === 'bd' ? onChange(makeBusinessDayRule(value.mode === 'relative' ? value.step : '', '0')) : set({ mode: ev.target.value as DateMode }))}
        >
          {modes.map((mm) => (
            <option key={mm} value={mm}>
              {names[mm]}
            </option>
          ))}
          {businessDays && <option value="bd">{m.areas.editor.bd.mode}</option>}
        </select>
        <Icon name="expandMore" className="field-chevron" />
      </div>
      {(value.mode === 'day' || value.mode === 'time') && (
        <div className="grid-2">
          <label className="field-box">
            <span className="sr-only">{e.date}</span>
            <input type="date" value={value.day} onChange={(ev) => set({ day: ev.target.value })} />
          </label>
          {value.mode === 'time' && (
            <label className="field-box">
              <span className="sr-only">{e.time}</span>
              <input type="time" value={value.time} onChange={(ev) => set({ time: ev.target.value })} />
            </label>
          )}
        </div>
      )}
      {bd && businessDays && <BusinessDayRule plan={plan} ev={businessDays.ev} self={self} value={value} onChange={onChange} fieldLabel={label} />}
      {value.mode === 'relative' && !bd && (
        <div className="relative-grid">
          <StepSelect plan={plan} value={value.step} onChange={(v) => set({ step: v })} label={e.relativeTo} exclude={self} />
          <div className="field">
            <label htmlFor={`${id}-f`} className="field-label">
              {e.relativeField}
            </label>
            <div className="field-box field-select">
              <select id={`${id}-f`} value={value.field} onChange={(ev) => set({ field: ev.target.value })}>
                {REF_FIELDS.map((f) => (
                  <option key={f} value={f}>
                    {e.fields[FIELD_KEYS[f]]}
                  </option>
                ))}
              </select>
              <Icon name="expandMore" className="field-chevron" />
            </div>
          </div>
          <div className="field">
            <span className="field-label">{e.offset}</span>
            <div className="offset-row">
              <div className="field-box field-select">
                <select aria-label={e.offset} value={value.sign} onChange={(ev) => set({ sign: ev.target.value === '-' ? '-' : '+' })}>
                  <option value="+">+</option>
                  <option value="-">−</option>
                </select>
              </div>
              <div className="field-box">
                <input type="number" min={0} step="any" inputMode="decimal" aria-label={e.offset} value={value.amount} onChange={(ev) => set({ amount: ev.target.value })} />
              </div>
              <UnitSelect value={value.unit} onChange={(u) => set({ unit: u })} />
            </div>
          </div>
        </div>
      )}
      {value.mode === 'text' && (
        <label className="field-box">
          <span className="sr-only">{e.advancedExpression}</span>
          <input type="text" value={value.text} spellCheck={false} placeholder="2026-12-01 · START + 2 w · STEP.end + 3 d" onChange={(ev) => set({ text: ev.target.value })} />
        </label>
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

export function UnitSelect({ value, onChange }: { value: Unit; onChange: (u: Unit) => void }) {
  const { m } = useI18n();
  return (
    <div className="field-box field-select">
      <select aria-label={m.editor.unit} value={value} onChange={(e) => onChange(e.target.value as Unit)}>
        {DATE_UNITS.map((u) => (
          <option key={u} value={u}>
            {m.editor.units[u]}
          </option>
        ))}
      </select>
      <Icon name="expandMore" className="field-chevron" />
    </div>
  );
}

export function DurationInput({ label, value, onChange, error }: { label: string; value: DurationValue; onChange: (v: DurationValue) => void; error?: string | null }) {
  const { m } = useI18n();
  return (
    <fieldset className={`date-input ${error ? 'field-invalid' : ''}`}>
      <legend className="field-label">{label}</legend>
      {value.raw ? (
        <div className="field-box">
          <input type="text" aria-label={label} value={value.text} spellCheck={false} onChange={(e) => onChange({ ...value, text: e.target.value })} />
        </div>
      ) : (
        <div className="offset-row">
          <div className="field-box">
            <input type="number" min={0} step="any" inputMode="decimal" aria-label={label} value={value.amount} onChange={(e) => onChange({ ...value, amount: e.target.value })} />
          </div>
          <UnitSelect value={value.unit} onChange={(u) => onChange({ ...value, unit: u })} />
        </div>
      )}
      <button type="button" className="link-btn small" onClick={() => onChange({ ...value, raw: !value.raw, text: value.raw ? '' : value.amount ? `${value.amount} ${value.unit}` : '' })}>
        {value.raw ? m.editor.dateDay : m.editor.advancedExpression}
      </button>
      {error && (
        <span className="field-error" role="alert">
          <Icon name="error" />
          {error}
        </span>
      )}
    </fieldset>
  );
}

/** Rows that can be added and removed (options, links, contacts, holidays…) */
export function RowList<T>({ items, onChange, render, make, addLabel, removeLabel, max }: { items: T[]; onChange: (v: T[]) => void; render: (item: T, set: (v: T) => void, index: number) => React.ReactNode; make: () => T; addLabel: string; removeLabel: string; max?: number }) {
  return (
    <div className="row-list">
      {items.map((it, i) => (
        <div key={i} className="row-list-item">
          <div className="flex-1 min-w-0">{render(it, (v) => onChange(items.map((x, j) => (j === i ? v : x))), i)}</div>
          <IconButton icon="close" label={removeLabel} onClick={() => onChange(items.filter((_, j) => j !== i))} className="icon-btn-sm" />
        </div>
      ))}
      {(max === undefined || items.length < max) && (
        <button type="button" className="btn btn-text btn-sm self-start" onClick={() => onChange([...items, make()])}>
          <Icon name="add" />
          {addLabel}
        </button>
      )}
    </div>
  );
}

/** Choose several items from a list (chips that can be removed + a picker to add) */
export function MultiPick({ label, values, options, onChange, hint }: { label: string; values: string[]; options: ReadonlyArray<{ value: string; label: string }>; onChange: (v: string[]) => void; hint?: string }) {
  const { m } = useI18n();
  const id = useId();
  const [pick, setPick] = useState('');
  const rest = options.filter((o) => !values.includes(o.value));
  const nameOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  return (
    <div className="field">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {values.length > 0 && (
        <div className="chip-row">
          {values.map((v) => (
            <span key={v} className="tag tag-input">
              {nameOf(v)}
              <button type="button" aria-label={m.chips.value({ label: m.editor.remove, value: nameOf(v) })} onClick={() => onChange(values.filter((x) => x !== v))}>
                <Icon name="close" />
              </button>
            </span>
          ))}
        </div>
      )}
      {rest.length > 0 && (
        <div className="field-box field-select">
          <select
            id={id}
            value={pick}
            onChange={(e) => {
              const v = e.target.value;
              setPick('');
              if (v) onChange([...values, v]);
            }}
          >
            <option value="">{m.common.add}…</option>
            {rest.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <Icon name="expandMore" className="field-chevron" />
        </div>
      )}
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}

/** A description in Markdown (APP_MARKDOWN): the box, a hint of what works, and a preview */
export function MarkdownField({ label, value, onChange, rows = 4, maxLength, className = '', hint }: { label: string; value: string; onChange: (v: string) => void; rows?: number; maxLength?: number; className?: string; hint?: string }) {
  const { m } = useI18n();
  const id = useId();
  const [preview, setPreview] = useState(false);
  return (
    <div className={`field markdown-field ${className}`}>
      <div className="markdown-field-head">
        <label htmlFor={id} className="field-label">
          {label}
        </label>
        <button type="button" className="btn btn-text btn-small" aria-pressed={preview} disabled={!value.trim()} onClick={() => setPreview((p) => !p)}>
          <Icon name={preview ? 'edit' : 'visibility'} />
          {preview ? m.markdown.edit : m.markdown.preview}
        </button>
      </div>
      {preview && value.trim() ? (
        <Markdown text={value} className="markdown-preview" />
      ) : (
        <div className="field-box">
          <textarea id={id} rows={rows} value={value} maxLength={maxLength} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.value)} />
        </div>
      )}
      <span id={`${id}-hint`} className="field-hint">
        {hint ? `${hint} ` : ''}
        {m.markdown.hint}
      </span>
    </div>
  );
}
