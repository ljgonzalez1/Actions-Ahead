import { useEffect, useId, useState } from 'react';
import { useI18n } from '../../../i18n/index.ts';
import { EMPTY_DATE, type DateValue } from '../../editor/model.ts';
import { Icon } from '../Icon.tsx';
import { buildScale, describeWall, marginOf, moveRangeEnd, positionOf, readWall, valueAt, valueForKey, windowAround, writeWall, wallToLocalDate, type Granularity, type RangeStop, type WallValue } from './rangeModel.ts';
import { RangeSlider, type SliderMark, type SliderThumb } from './RangeSlider.tsx';

/**
 * AP2_SLIDER_VISTA / _EDITAR / _SINCRONIZAR: a date, a range («from – to») or a window («17:30 ± 1 h»)
 * edited with a slider AND exact fields, both on the same value of the draft.
 *
 *  · The exact fields are the browser's date and time inputs (an incomplete or invalid entry stays in
 *    the field while it is fixed; the last valid value keeps driving the slider and the save).
 *  · The slider writes the canonical value; the fields show it. A minute the slider cannot reach
 *    exactly stays as typed.
 *  · A relative date («TRAMITE.done + 3 bd») is never turned into a fixed one by dragging: the slider
 *    shows where it falls and offers the conversion explicitly.
 *  · The ends never cross (the moving end stops and the control says why); limits («not before», the
 *    hard deadline) are marks on the track, and a value beyond them is said next to the fields.
 *  · A time that does not exist on its day, or happens twice, because of a clock change is said.
 *  · Each end shows its role and its value in the person's format (12 or 24 hours).
 */

export type RangeKind = 'point' | 'range' | 'window';

export interface RangeLimit {
  value: DateValue;
  label: string;
  /** «min»: nothing should be before it (not before) · «max»: nothing after it (a deadline) */
  side: 'min' | 'max';
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** The wall reading of a local Date (the resolved value of a relative date) */
export function wallOfLocalDate(d: Date, dateOnly: boolean): WallValue | null {
  const day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return readWall(dateOnly ? day : `${day} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
}

interface Props {
  label: string;
  kind: RangeKind;
  from: DateValue;
  /** The end of a range, or the window's end */
  to?: DateValue | null;
  /** Window: the anchor (the step's date) */
  anchor?: DateValue | null;
  onChange: (from: DateValue, to: DateValue | null) => void;
  limits?: RangeLimit[];
  /** Where a relative «from» falls now (to show it and to convert it) */
  resolvedFrom?: { date: Date; dateOnly: boolean } | null;
  /** IANA zone of this device (clock changes) */
  zone?: string | null;
}

/** The wall reading of a date of the draft (null: none, relative or an expression) */
export function wallOfDate(v: DateValue | null | undefined): WallValue | null {
  if (!v) return null;
  if (v.mode === 'day' && v.day) return readWall(v.day);
  if (v.mode === 'time' && v.day) return readWall(v.time ? `${v.day} ${v.time}` : v.day);
  return null;
}

/** A wall reading as a date of the draft (a day stays a day) */
export function dateOfWall(w: WallValue): DateValue {
  const text = writeWall(w);
  return w.unit === 'day' ? { ...EMPTY_DATE, mode: 'day', day: text } : { ...EMPTY_DATE, mode: 'time', day: text.slice(0, 10), time: text.slice(11, 16) };
}

const isFixed = (v: DateValue | null | undefined): boolean => !!v && (v.mode === 'day' || v.mode === 'time') && !!v.day;

export function DateRangeControl({ label, kind, from, to = null, anchor = null, onChange, limits = [], resolvedFrom = null, zone = null }: Props) {
  const { m, fmt } = useI18n();
  const x = m.areas.editor.slider;
  const id = useId();
  const [stop, setStop] = useState<RangeStop>(null);
  /** The value before the last change made with the slider («back to the previous value») */
  const [before, setBefore] = useState<{ from: DateValue; to: DateValue | null } | null>(null);
  const [live, setLive] = useState<{ thumb: string; value: number } | null>(null);
  const [incomplete, setIncomplete] = useState<{ from: boolean; to: boolean }>({ from: false, to: false });
  useEffect(() => setStop(null), [from, to]);

  const fromWall = wallOfDate(kind === 'window' ? anchor : from);
  const toWall = kind === 'range' ? wallOfDate(to) : null;
  const unit: Granularity = fromWall?.unit ?? (from.mode === 'time' ? 'minute' : 'day');
  const mixed = kind === 'range' && !!fromWall && !!toWall && fromWall.unit !== toWall.unit;

  // Window around its anchor: «17:30 ± 1 h» = [anchor − margin, anchor + margin]
  const winFrom = kind === 'window' ? wallOfDate(from) : null;
  const winTo = kind === 'window' ? wallOfDate(to) : null;
  const margin = kind === 'window' && fromWall ? marginOf(fromWall.n, winFrom?.n ?? null, winTo?.n ?? null) : null;

  const limitWalls = limits.map((l) => ({ l, w: wallOfDate(l.value) })).filter((x): x is { l: RangeLimit; w: WallValue } => !!x.w && x.w.unit === unit);
  const scaleValues = [fromWall?.n, toWall?.n, winFrom?.n, winTo?.n, ...limitWalls.map((x) => x.w.n)].filter((n): n is number => typeof n === 'number');
  const scale = buildScale(unit, scaleValues);
  const show = (w: WallValue): string => {
    const d = wallToLocalDate(w);
    return w.unit === 'day' ? fmt.day(d) : fmt.dateTime(d);
  };
  const showN = (n: number) => show({ unit, n });

  // A relative date is shown where it falls; the slider waits for an explicit conversion
  if (!isFixed(kind === 'window' ? anchor : from)) {
    const r = resolvedFrom;
    return (
      <div className="range-control" role="group" aria-labelledby={`${id}-l`}>
        <p id={`${id}-l`} className="field-label">
          {label}
        </p>
        {from.mode === 'none' && kind !== 'window' ? (
          <p className="range-control-note">{x.noDate}</p>
        ) : (
          <>
            <p className="range-control-note">
              <Icon name="info" />
              {r ? x.relativeFalls({ date: r.dateOnly ? fmt.day(r.date) : fmt.dateTime(r.date) }) : x.relativeUnknown}
            </p>
            {r && kind !== 'window' && (
              <button
                type="button"
                className="btn btn-outlined btn-sm self-start"
                onClick={() => {
                  const w = wallOfLocalDate(r.date, r.dateOnly);
                  if (w) onChange(dateOfWall(w), to);
                }}
              >
                <Icon name="event" />
                {x.convert}
              </button>
            )}
          </>
        )}
      </div>
    );
  }

  const commit = (thumb: string, n: number) => {
    setLive(null);
    const prev = { from, to };
    if (kind === 'window' && fromWall) {
      const m2 = Math.abs(n - fromWall.n);
      const w = windowAround(fromWall.n, m2);
      setBefore(prev);
      onChange(dateOfWall({ unit, n: w.from }), dateOfWall({ unit, n: w.to }));
      return;
    }
    if (kind === 'point' || !fromWall) {
      setBefore(prev);
      onChange(dateOfWall({ unit, n }), to);
      return;
    }
    const r = moveRangeEnd({ start: fromWall.n, end: toWall?.n ?? null }, thumb === 'from' ? 'start' : 'end', n);
    setStop(r.stopped);
    setBefore(prev);
    onChange(dateOfWall({ unit, n: r.start }), thumb === 'to' || toWall ? dateOfWall({ unit, n: r.end }) : to);
  };

  const keyValue = (thumb: string, key: string): number | null => {
    const current = thumb === 'to' ? (kind === 'window' ? winTo?.n : toWall?.n) : kind === 'window' ? winFrom?.n : fromWall?.n;
    if (current === undefined || current === null) return null;
    return valueForKey(scale, current, key);
  };

  const thumbs: SliderThumb[] = [];
  const valueNow = (thumb: string, n: number) => (live && live.thumb === thumb ? live.value : n);
  if (kind === 'window') {
    if (winFrom) thumbs.push({ id: 'from', label: x.windowFrom, position: positionOf(scale, valueNow('from', winFrom.n)), value: winFrom.n, min: scale.min, max: scale.max, valueText: showN(valueNow('from', winFrom.n)) });
    if (winTo) thumbs.push({ id: 'to', label: x.windowTo, position: positionOf(scale, valueNow('to', winTo.n)), value: winTo.n, min: scale.min, max: scale.max, valueText: showN(valueNow('to', winTo.n)) });
  } else if (fromWall) {
    thumbs.push({
      id: 'from',
      label: kind === 'range' ? x.start : x.point,
      position: positionOf(scale, valueNow('from', fromWall.n)),
      value: fromWall.n,
      min: scale.min,
      max: toWall?.n ?? scale.max,
      valueText: showN(valueNow('from', fromWall.n)),
      disabled: mixed,
    });
    if (kind === 'range' && toWall) thumbs.push({ id: 'to', label: x.end, position: positionOf(scale, valueNow('to', toWall.n)), value: toWall.n, min: fromWall.n, max: scale.max, valueText: showN(valueNow('to', toWall.n)), disabled: mixed });
  }
  const marks: SliderMark[] = limitWalls.map(({ l, w }) => ({ id: `limit-${l.label}`, position: positionOf(scale, w.n), label: x.limitMark({ label: l.label, value: show(w) }), kind: 'limit' }));
  if (kind === 'window' && fromWall) marks.push({ id: 'anchor', position: positionOf(scale, fromWall.n), label: x.anchorMark({ value: show(fromWall) }), kind: 'anchor' });
  const band =
    kind === 'window' && winFrom && winTo
      ? { from: positionOf(scale, winFrom.n), to: positionOf(scale, winTo.n), kind: 'window' as const }
      : kind === 'range' && fromWall && toWall
        ? { from: positionOf(scale, fromWall.n), to: positionOf(scale, toWall.n), kind: 'range' as const }
        : null;

  // Beyond a limit (said, not prevented: the plan rules decide), and clock changes
  const notes: Array<{ tone: 'warn' | 'error' | 'info'; text: string }> = [];
  const first = kind === 'window' ? winFrom : fromWall;
  const last = kind === 'window' ? winTo : (toWall ?? fromWall);
  for (const { l, w } of limitWalls) {
    if (l.side === 'min' && first && first.n < w.n) notes.push({ tone: 'warn', text: x.beforeLimit({ label: l.label, value: show(w) }) });
    if (l.side === 'max' && last && last.n > w.n) notes.push({ tone: 'warn', text: x.afterLimit({ label: l.label, value: show(w) }) });
  }
  if (zone) {
    for (const w of [kind === 'window' ? winFrom : fromWall, kind === 'window' ? winTo : toWall]) {
      if (!w) continue;
      const kindOf = describeWall(w, zone);
      if (kindOf === 'skipped') notes.push({ tone: 'warn', text: x.skippedTime({ value: show(w) }) });
      if (kindOf === 'repeated') notes.push({ tone: 'info', text: x.repeatedTime({ value: show(w) }) });
    }
  }
  if (stop === 'cross') notes.push({ tone: 'error', text: x.cross({ value: toWall ? show(toWall) : '' }) });
  if (mixed) notes.push({ tone: 'warn', text: x.mixed });

  const setEnd = (which: 'from' | 'to', day: string, time: string) => {
    const keepTime = (which === 'from' ? (kind === 'window' ? anchor : from) : to)?.mode === 'time' || unit === 'minute';
    const text = day ? (keepTime && time ? `${day} ${time}` : day) : '';
    const w = text ? readWall(text) : null;
    setIncomplete((s) => ({ ...s, [which]: !w && !!(day || time) }));
    if (!w) return;
    // A date without a time never gets one
    const v = dateOfWall(keepTime && w.unit === 'minute' ? w : { unit: 'day', n: readWall(day)?.n ?? w.n });
    if (which === 'from') onChange(v, to);
    else onChange(from, v);
  };

  const fieldsOf = (which: 'from' | 'to', v: DateValue | null, name: string) => (
    <div className="field">
      <span className="field-label">{name}</span>
      <div className="grid-2">
        <label className="field-box">
          <span className="sr-only">{`${name} · ${m.editor.date}`}</span>
          <input type="date" value={v?.day ?? ''} onChange={(e) => setEnd(which, e.target.value, v?.time ?? '')} />
        </label>
        {unit === 'minute' && (
          <label className="field-box">
            <span className="sr-only">{`${name} · ${m.editor.time}`}</span>
            <input type="time" value={v?.time ?? ''} onChange={(e) => setEnd(which, v?.day ?? '', e.target.value)} />
          </label>
        )}
      </div>
      {incomplete[which] && <span className="field-hint">{x.incomplete}</span>}
    </div>
  );

  return (
    <div className="range-control" role="group" aria-labelledby={`${id}-l`} aria-describedby={`${id}-s`}>
      <p id={`${id}-l`} className="field-label">
        {label}
      </p>
      <p id={`${id}-s`} className="range-summary">
        {kind === 'window' && fromWall && winFrom && winTo ? (
          <span>
            <strong>{x.windowSummary({ anchor: show(fromWall), margin: margin !== null ? x.margin({ minutes: margin }) : '…' })}</strong> = {show(winFrom)} – {show(winTo)}
          </span>
        ) : kind === 'range' && fromWall ? (
          <span>
            <strong>{x.start}:</strong> {showN(valueNow('from', fromWall.n))}
            {toWall && (
              <>
                {' · '}
                <strong>{x.end}:</strong> {showN(valueNow('to', toWall.n))}
              </>
            )}
          </span>
        ) : fromWall ? (
          <span>{showN(valueNow('from', fromWall.n))}</span>
        ) : null}
        {unit === 'day' && <span className="muted">{x.allDay}</span>}
      </p>
      {thumbs.length > 0 && (
        <RangeSlider
          thumbs={thumbs}
          marks={marks}
          band={band}
          keyValue={keyValue}
          positionValue={(_t, p) => valueAt(scale, p)}
          onPreview={(thumb, v) => setLive(v === null ? null : { thumb, value: v })}
          onCommit={commit}
          startLabel={showN(scale.min)}
          endLabel={showN(scale.max)}
        />
      )}
      <div className="range-control-fields">
        {kind === 'window' ? (
          <>
            {fieldsOf('from', from, x.windowFrom)}
            {fieldsOf('to', to, x.windowTo)}
          </>
        ) : (
          <>
            {fieldsOf('from', from, kind === 'range' ? x.start : x.point)}
            {kind === 'range' && fieldsOf('to', to, x.end)}
          </>
        )}
      </div>
      {kind === 'window' && fromWall && (
        <div className="chip-row">
          {[15, 30, 60, 120].map((mm) => (
            <button
              key={mm}
              type="button"
              className={`choice ${margin === mm ? 'choice-on' : ''}`}
              aria-pressed={margin === mm}
              onClick={() => {
                const w = windowAround(fromWall.n, unit === 'day' ? Math.round(mm / 60) : mm);
                setBefore({ from, to });
                onChange(dateOfWall({ unit, n: w.from }), dateOfWall({ unit, n: w.to }));
              }}
            >
              ± {x.margin({ minutes: mm })}
            </button>
          ))}
        </div>
      )}
      {notes.map((n, i) => (
        <p key={i} className={`range-control-note ${n.tone === 'error' ? 'is-error' : n.tone === 'warn' ? 'is-warn' : ''}`} role={n.tone === 'error' ? 'alert' : undefined}>
          <Icon name={n.tone === 'info' ? 'info' : 'warning'} />
          {n.text}
        </p>
      ))}
      {before && (
        <button
          type="button"
          className="btn btn-text btn-sm self-start"
          onClick={() => {
            onChange(before.from, before.to);
            setBefore(null);
          }}
        >
          <Icon name="undo" />
          {x.previous}
        </button>
      )}
      <span className="sr-only" aria-live="polite">
        {live ? showN(live.value) : ''}
      </span>
    </div>
  );
}
