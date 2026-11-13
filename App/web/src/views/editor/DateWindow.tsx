import { displayDate, parseDateString, toISODate, wallAt } from '@plan/core';
import { DAY_MS, MINUTE_MS } from '@plan/config';
import { v8Messages } from '@plan/i18n';
import { useId, useState } from 'react';
import { useEvaluation } from '../../app/plan.ts';
import { useI18n } from '../../i18n/index.ts';
import { isoLocal } from '../../lib/format.ts';
import { dateFromDoc, dateToDoc, type DateValue } from './model.ts';

function axisOf(value: DateValue): number | null {
  if (value.mode !== 'day' && value.mode !== 'time') return null;
  const raw = value.mode === 'day' ? `${value.day}T00:00Z` : `${value.day}T${value.time}Z`;
  const stamp = Date.parse(raw);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, raw.length - 1) === raw.slice(0, -1) ? stamp : null;
}

const fixedAt = (stamp: number, dayOnly: boolean) => dateFromDoc(new Date(stamp).toISOString().slice(0, dayOnly ? 10 : 16));

export function DateWindow({ from, to, onChange }: { from: DateValue; to: DateValue; onChange: (from: DateValue, to: DateValue) => void }) {
  const { m, locale } = useI18n();
  const labels = v8Messages(locale).schedule;
  const ev = useEvaluation();
  const id = useId();
  const left = axisOf(from);
  const right = axisOf(to);
  const [initial] = useState(() => ({ left, right }));
  const [converting, setConverting] = useState(false);
  const unit = from.mode === 'day' ? DAY_MS : MINUTE_MS;
  if (left === null || right === null || from.mode !== to.mode) {
    const relative = [from, to].some((value) => value.mode === 'relative' || value.mode === 'text');
    if (!relative) return null;
    const resolve = (value: DateValue): DateValue | null => {
      if (axisOf(value) !== null) return value;
      const text = dateToDoc(value);
      if (typeof text !== 'string') return null;
      try {
        const resolved = ev?.dates.resolve(parseDateString(text));
        if (!resolved) return null;
        if (resolved.dateOnly) return dateFromDoc(toISODate(displayDate(resolved)));
        const local = resolved.zone ? wallAt(resolved.date, resolved.zone).toISOString().slice(0, 16) : isoLocal(resolved.date);
        return dateFromDoc(local);
      } catch {
        return null;
      }
    };
    const a = resolve(from);
    const b = resolve(to);
    if (!a || !b) return null;
    return <div className="stack-sm">
      <button type="button" className="btn btn-text self-start" onClick={() => setConverting(true)}>{labels.makeAbsolute}</button>
      {converting && <div className="row wrap">
        <span>{dateToDoc(a)} – {dateToDoc(b)}</span>
        <button type="button" className="btn btn-text" onClick={() => setConverting(false)}>{m.common.cancel}</button>
        <button type="button" className="btn btn-tonal" onClick={() => { onChange(a, b); setConverting(false); }}>{m.common.confirm}</button>
      </div>}
    </div>;
  }
  if (right < left) return null;
  const margin = from.mode === 'day' ? 14 * DAY_MS : DAY_MS;
  const low = Math.min(Math.floor(left / DAY_MS) * DAY_MS, initial.left ?? left) - margin;
  const high = Math.max(Math.ceil(right / DAY_MS) * DAY_MS, initial.right ?? right) + margin;
  const center = left + (right - left) / 2;
  const minutes = (right - left) / (2 * MINUTE_MS);
  const preview = from.mode === 'time' && Number.isInteger(minutes) && minutes > 0 ?
    `${new Date(center).toISOString().slice(11, 16)} ± ${minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`}` : null;
  return <fieldset className="field">
    <legend className="field-label">{m.editor.dateRange}</legend>
    <div className="grid-2">
      <label htmlFor={`${id}-start`}>{m.editor.from} · {dateToDoc(from)}
        <input id={`${id}-start`} type="range" min={low} max={high} step={unit} value={left}
          aria-valuetext={String(dateToDoc(from))} onChange={(event) => onChange(fixedAt(Math.min(event.currentTarget.valueAsNumber, right), from.mode === 'day'), to)} />
      </label>
      <label htmlFor={`${id}-end`}>{m.editor.to} · {dateToDoc(to)}
        <input id={`${id}-end`} type="range" min={low} max={high} step={unit} value={right}
          aria-valuetext={String(dateToDoc(to))} onChange={(event) => onChange(from, fixedAt(Math.max(event.currentTarget.valueAsNumber, left), to.mode === 'day'))} />
      </label>
    </div>
    {preview && <output>{preview}</output>}
  </fieldset>;
}
