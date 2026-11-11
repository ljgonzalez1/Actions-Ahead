import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import './controls.css';

/**
 * A slider with one or two thumbs (WAI-ARIA slider / multi-thumb slider): every thumb is a focusable
 * `role="slider"` with its own accessible name, `aria-valuemin/max/now` and a readable
 * `aria-valuetext` («From: Tue 10 Nov, 4:30 PM»). Keyboard: arrows (one step), Page Up / Down (a big
 * step), Home / End. Pointer and touch: drag a thumb, or press the track to move the nearest one.
 * While dragging, `onPreview` shows the value; releasing commits it (`onCommit`); Escape during a drag
 * goes back to the value before it. Marks (limits, an anchor) and a band (a window) are drawn on the
 * track and named in the legend, so start, end, window and limits are told apart without colour.
 *
 * The component is controlled and knows nothing about dates or money: the caller gives positions
 * (0 … 1), the keyboard rule and the texts.
 */

export interface SliderThumb {
  id: string;
  /** Accessible name («From», «To», «Amount») */
  label: string;
  /** 0 … 1 */
  position: number;
  /** Raw value for aria-valuenow (in the caller's unit) */
  value: number;
  min: number;
  max: number;
  /** What a person reads: the value in their format */
  valueText: string;
  /** The thumb is past the end of the track (an amount above the target) */
  exceeds?: boolean;
  disabled?: boolean;
}

export interface SliderMark {
  id: string;
  position: number;
  label: string;
  kind: 'limit' | 'anchor' | 'now';
}

interface Props {
  thumbs: SliderThumb[];
  marks?: SliderMark[];
  /** A highlighted band between two positions (the range, or a window) */
  band?: { from: number; to: number; kind: 'range' | 'window' } | null;
  /** The value of a thumb for a key (null: not a slider key) */
  keyValue: (thumb: string, key: string) => number | null;
  /** The value at a position of the track for a thumb */
  positionValue: (thumb: string, position: number) => number;
  onPreview?: (thumb: string, value: number | null) => void;
  onCommit: (thumb: string, value: number) => void;
  /** Labels at the two ends of the track */
  startLabel?: string;
  endLabel?: string;
  className?: string;
  describedBy?: string;
}

const clamp01 = (p: number): number => Math.min(1, Math.max(0, p));

export function RangeSlider({ thumbs, marks = [], band = null, keyValue, positionValue, onPreview, onCommit, startLabel, endLabel, className = '', describedBy }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ thumb: string; pointer: number; value: number } | null>(null);
  const [preview, setPreview] = useState<{ thumb: string; position: number } | null>(null);

  const positionAt = (clientX: number): number => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return 0;
    const rtl = track.current ? getComputedStyle(track.current).direction === 'rtl' : false;
    const p = clamp01((clientX - r.left) / r.width);
    return rtl ? 1 - p : p;
  };

  const move = (thumb: string, clientX: number) => {
    const p = positionAt(clientX);
    const v = positionValue(thumb, p);
    setPreview({ thumb, position: p });
    onPreview?.(thumb, v);
    return v;
  };

  const startDrag = (thumb: string, e: ReactPointerEvent<HTMLElement>) => {
    const t = thumbs.find((x) => x.id === thumb);
    if (!t || t.disabled) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    (e.currentTarget as HTMLElement).focus({ preventScroll: true });
    setDrag({ thumb, pointer: e.pointerId, value: t.value });
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    move(drag.thumb, e.clientX);
  };

  const endDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const v = positionValue(drag.thumb, positionAt(e.clientX));
    setDrag(null);
    setPreview(null);
    onPreview?.(drag.thumb, null);
    onCommit(drag.thumb, v);
  };

  const cancelDrag = () => {
    if (!drag) return;
    setDrag(null);
    setPreview(null);
    onPreview?.(drag.thumb, null);
  };

  /** Pressing the track moves the nearest thumb there */
  const onTrackDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('rs-band')) return;
    const p = positionAt(e.clientX);
    const live = thumbs.filter((t) => !t.disabled);
    const nearest = live.reduce<SliderThumb | null>((best, t) => (!best || Math.abs(t.position - p) < Math.abs(best.position - p) ? t : best), null);
    if (!nearest) return;
    onCommit(nearest.id, positionValue(nearest.id, p));
  };

  const onKey = (thumb: SliderThumb, e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && drag) {
      e.preventDefault();
      e.stopPropagation();
      cancelDrag();
      return;
    }
    if (thumb.disabled) return;
    const v = keyValue(thumb.id, e.key);
    if (v === null) return;
    e.preventDefault();
    onCommit(thumb.id, v);
  };

  return (
    <div className={`range-slider ${className}`}>
      <div ref={track} className="rs-track" onPointerDown={onTrackDown}>
        {band && <div className={`rs-band is-${band.kind}`} style={{ insetInlineStart: `${clamp01(Math.min(band.from, band.to)) * 100}%`, width: `${Math.abs(clamp01(band.to) - clamp01(band.from)) * 100}%` }} aria-hidden="true" />}
        {marks.map((mk) => (
          <span key={mk.id} className={`rs-mark is-${mk.kind}`} style={{ insetInlineStart: `${clamp01(mk.position) * 100}%` }} title={mk.label} aria-hidden="true" />
        ))}
        {thumbs.map((t) => {
          const shown = preview && preview.thumb === t.id ? preview.position : t.position;
          return (
            <span
              key={t.id}
              role="slider"
              tabIndex={t.disabled ? -1 : 0}
              aria-label={t.label}
              aria-valuemin={t.min}
              aria-valuemax={t.max}
              aria-valuenow={t.value}
              aria-valuetext={`${t.label}: ${t.valueText}`}
              aria-disabled={t.disabled || undefined}
              aria-describedby={describedBy}
              data-thumb={t.id}
              className={`rs-thumb ${t.exceeds ? 'is-exceeding' : ''} ${drag?.thumb === t.id ? 'is-dragging' : ''}`}
              style={{ insetInlineStart: `${clamp01(shown) * 100}%` }}
              onPointerDown={(e) => startDrag(t.id, e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={cancelDrag}
              onKeyDown={(e) => onKey(t, e)}
            >
              <span className="rs-thumb-label" aria-hidden="true">
                {t.label}
              </span>
            </span>
          );
        })}
      </div>
      {(startLabel || endLabel) && (
        <div className="rs-ends" aria-hidden="true">
          <span>{startLabel}</span>
          <span>{endLabel}</span>
        </div>
      )}
      {marks.length > 0 && (
        <ul className="rs-legend">
          {marks.map((mk) => (
            <li key={mk.id} className={`is-${mk.kind}`}>
              <span className={`rs-legend-dot is-${mk.kind}`} aria-hidden="true" />
              {mk.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
