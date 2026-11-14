import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../../../i18n/index.ts';
import { Icon } from '../Icon.tsx';
import { amountAt, amountForKey, amountPosition, type AmountScale } from './moneyModel.ts';
import { RangeSlider } from './RangeSlider.tsx';
import './controls.css';

/**
 * AP2_DINERO_CONTROLES: an amount (money in minor units, or a partial quantity in its smallest step)
 * with a slider and an exact field on the same value. The slider goes from 0 to the target; an amount
 * above it stays exact in the field and the thumb waits at the end with an «exceeds» mark. The field
 * keeps an invalid text with its error while the last valid amount drives the slider; the slider
 * writes the canonical text. Below: the target, what is missing or what exceeds.
 */

interface Props {
  label: string;
  /** The value (in the unit of the scale), null when empty */
  value: number | null;
  onChange: (value: number | null) => void;
  scale: AmountScale;
  /** Text → value (null when invalid), with the reason */
  read: (text: string) => { ok: true; value: number } | { ok: false; error: string };
  /** Canonical text of a value (what the field shows after the slider moved) */
  write: (value: number) => string;
  /** A value for people («$150.000», «12.5 km») */
  show: (value: number) => string;
  /** The target the slider goes to (shown with missing / excess) */
  target?: number | null;
  inputMode?: 'decimal' | 'numeric';
  /** A suffix in the field (the currency code, the unit) */
  suffix?: string;
  disabled?: boolean;
  /** A value from the slider made exact (a quantity: its decimals) */
  normalize?: (value: number) => number;
}

export function AmountControl({ label, value, onChange, scale, read, write, show, target = null, inputMode = 'decimal', suffix, disabled, normalize = (v) => v }: Props) {
  const { m } = useI18n();
  const x = m.areas.editor.amount;
  const id = useId();
  const [text, setText] = useState(value === null ? '' : write(value));
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<number | null>(null);
  // A value changed elsewhere (a reset, another device) is shown in the field; the text being typed
  // here is kept (its own changes come back as `value` and are recognised)
  const emitted = useRef<{ v: number | null } | null>(null);
  const emit = (v: number | null) => {
    emitted.current = { v };
    onChange(v);
  };
  useEffect(() => {
    if (emitted.current && Object.is(emitted.current.v, value)) return;
    setText(value === null ? '' : write(value));
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only an outside change of the value
  }, [value]);
  const shown = live ?? value ?? 0;
  const pos = amountPosition(scale, shown);
  const missing = target !== null && value !== null ? Math.max(0, target - value) : null;
  const excess = target !== null && value !== null ? Math.max(0, value - target) : null;
  return (
    <div className="range-control" role="group" aria-labelledby={`${id}-l`}>
      <label id={`${id}-l`} htmlFor={`${id}-f`} className="field-label">
        {label}
      </label>
      <RangeSlider
        thumbs={[{ id: 'v', label, position: pos.p, value: shown, min: scale.min, max: Math.max(scale.max, shown), valueText: pos.exceeds ? x.exceedsValue({ value: show(shown) }) : show(shown), exceeds: pos.exceeds, disabled }]}
        keyValue={(_t, key) => {
          const v = amountForKey(scale, value ?? 0, key);
          return v === null ? null : normalize(v);
        }}
        positionValue={(_t, p) => normalize(amountAt(scale, p))}
        onPreview={(_t, v) => setLive(v)}
        onCommit={(_t, v) => {
          setLive(null);
          setText(write(v));
          setError(null);
          emit(v);
        }}
        startLabel={show(scale.min)}
        endLabel={show(scale.max)}
      />
      <div className={`field-box ${error ? 'field-invalid' : ''}`}>
        <input
          id={`${id}-f`}
          type="text"
          inputMode={inputMode}
          value={text}
          disabled={disabled}
          aria-invalid={!!error || undefined}
          aria-describedby={`${id}-h`}
          onChange={(e) => {
            const t = e.target.value;
            setText(t);
            if (!t.trim()) {
              setError(null);
              emit(null);
              return;
            }
            const r = read(t);
            if (r.ok) {
              setError(null);
              emit(r.value);
            } else setError(r.error);
          }}
        />
        {suffix && <span className="field-suffix">{suffix}</span>}
      </div>
      <p id={`${id}-h`} className="range-summary">
        {target !== null && (
          <span>
            {x.target}: <strong>{show(target)}</strong>
          </span>
        )}
        {missing !== null && missing > 0 && (
          <span>
            {x.missing}: <strong>{show(missing)}</strong>
          </span>
        )}
        {excess !== null && excess > 0 && (
          <span className="text-done">
            {x.excess}: <strong>{show(excess)}</strong>
          </span>
        )}
      </p>
      {error && (
        <p className="range-control-note is-error" role="alert">
          <Icon name="error" />
          {error}
        </p>
      )}
    </div>
  );
}
