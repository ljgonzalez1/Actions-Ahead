import { AVATAR } from '@plan/config';
import type { AvatarCrop, AvatarInfo } from '@plan/core';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { mediaUrl } from '../../app/http.ts';
import { useI18n } from '../../i18n/index.ts';
import { clampCrop, cropOf, cropPixels, initialCrop, nudgeCrop, panCrop, previewPlacement, zoomCrop, ZOOM_MAX, ZOOM_MIN, type CropState } from '../../lib/avatarCrop.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import '../../styles/services.css';

/**
 * Profile pictures (REQ_AVATAR_UPLOAD, REQ_AVATAR_SIGNUP, REQ_AVATAR_SETTINGS): the picture of an
 * account with its initials as fallback, and the picker that chooses a file, checks it quickly
 * (size, that it is a picture, its smallest side) and lets the person place the square that is
 * kept (drag or arrows to move, slider, + or − to zoom, pinch on touch screens). The server
 * checks and processes it again; until it confirms, the current picture stays on the screen.
 */

export interface AvatarSelection {
  file: File;
  /** null: the browser could not show the picture (HEIC…): the server keeps the centred square */
  crop: AvatarCrop | null;
  /** A small preview of the chosen square (null when the browser cannot draw it) */
  previewUrl: string | null;
}

/** A picture or the initials, in the round «avatar» of the app; a picture that fails shows the initials */
export function AvatarImage({ url: given, initials, alt, size = 'md' }: { url: string | null | undefined; initials: string; alt: string; size?: 'sm' | 'md' | 'lg' }) {
  const [failed, setFailed] = useState<string | null>(null);
  const sizeClass = size === 'md' ? '' : ` avatar-${size}`;
  // A picture of the API (/api/…) at the address in use, with its short key on another origin (REQ_API_CHAIN)
  const url = given ? mediaUrl(given) : given;
  if (!url || failed === url)
    return (
      <span className={`avatar${sizeClass}`} aria-hidden="true">
        {initials}
      </span>
    );
  return (
    <span className={`avatar avatar-pic${sizeClass}`}>
      <img src={url} alt={alt} loading="lazy" decoding="async" draggable={false} onError={() => setFailed(url)} />
    </span>
  );
}

/** The initials of a person (or the first letter of the username) */
export function initialsOf(firstNames: string | null | undefined, lastNames: string | null | undefined, username: string): string {
  const first = firstNames?.trim()[0];
  const last = lastNames?.trim()[0];
  return (first && last ? `${first}${last}` : (first ?? username[0] ?? '?')).toLocaleUpperCase();
}

interface Editing {
  file: File;
  url: string;
  width: number;
  height: number;
  /** The browser can show it (otherwise there is no preview and no crop) */
  shown: boolean;
  crop: CropState;
}

/** Types some browsers cannot decode although the server accepts them */
const NOT_ALWAYS_SHOWN = /^image\/(heic|heif|tiff|avif)$/i;
/** Side of the small preview kept after confirming */
const PREVIEW_PX = 192;

function loadPicture(url: string): Promise<{ width: number; height: number; img: HTMLImageElement }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight, img });
    img.onerror = () => reject(new Error('not a picture'));
    img.src = url;
  });
}

/** The chosen square drawn small (browsers draw pictures already rotated as taken) */
async function previewOf(url: string, e: Editing): Promise<string | null> {
  try {
    const { img } = await loadPicture(url);
    const px = cropPixels(e.crop, e.width, e.height);
    const canvas = document.createElement('canvas');
    canvas.width = PREVIEW_PX;
    canvas.height = PREVIEW_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, px.left, px.top, px.side, px.side, 0, 0, PREVIEW_PX, PREVIEW_PX);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

interface Props {
  label: string;
  hint?: string;
  /** The picture stored now (null: none) */
  current: AvatarInfo | null;
  /** A picture chosen and confirmed but not stored in an account yet (the request for an account); '' when it has no preview */
  confirmedPreview?: string | null;
  initials: string;
  /** Whose picture it is (alternative text) */
  name: string;
  confirmLabel: string;
  /** Stores the chosen square: an error text, or null when it worked */
  onConfirm: (selection: AvatarSelection, onProgress: (fraction: number) => void) => Promise<string | null>;
  /** Removes the picture (null: nothing to remove); `confirmRemove` asks first */
  onRemove?: (() => Promise<string | null>) | null;
  confirmRemove?: boolean;
  /** An error that comes from outside (the request said the picture expired) */
  externalError?: string | null;
  disabled?: boolean;
}

export function AvatarPicker({ label, hint, current, confirmedPreview, initials, name, confirmLabel, onConfirm, onRemove, confirmRemove = false, externalError, disabled }: Props) {
  const { m, fmt } = useI18n();
  const a = m.areas.services.avatar;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const cropRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState<'check' | 'save' | 'remove' | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** «Remove» asks in place (the picker may live inside a dialog, which a second dialog would replace) */
  const [asking, setAsking] = useState(false);

  // The local copy of the file is released when it is no longer shown
  const editingUrl = editing?.url;
  useEffect(() => () => (editingUrl ? URL.revokeObjectURL(editingUrl) : undefined), [editingUrl]);

  // '' as confirmedPreview: a picture is chosen but this browser cannot draw it (the initials stand for it)
  const shownUrl = confirmedPreview ?? current?.url ?? null;
  const hasPicture = shownUrl !== null;
  const shownError = error ?? externalError ?? null;

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > AVATAR.maxInputBytes) {
      setError(m.errors['avatar-too-large']({ max: AVATAR.maxInputBytes }));
      return;
    }
    if (!file.size) {
      setError(a.unreadable);
      return;
    }
    setBusy('check');
    const url = URL.createObjectURL(file);
    try {
      const pic = await loadPicture(url);
      if (Math.min(pic.width, pic.height) < AVATAR.minSidePx) {
        URL.revokeObjectURL(url);
        setError(m.errors['avatar-too-small']({ min: AVATAR.minSidePx }));
        return;
      }
      setEditing({ file, url, width: pic.width, height: pic.height, shown: true, crop: initialCrop(pic.width, pic.height) });
      requestAnimationFrame(() => cropRef.current?.focus());
    } catch {
      // Not drawn by this browser: the server may still read it (HEIC on a computer); anything else is not a picture
      if (NOT_ALWAYS_SHOWN.test(file.type)) setEditing({ file, url, width: 1, height: 1, shown: false, crop: initialCrop(1, 1) });
      else {
        URL.revokeObjectURL(url);
        setError(a.unreadable);
      }
    } finally {
      setBusy(null);
    }
  };

  const cancel = () => {
    setEditing(null);
    setError(null);
    requestAnimationFrame(() => chooseRef.current?.focus());
  };

  const confirm = async () => {
    if (!editing) return;
    setBusy('save');
    setProgress(0);
    setError(null);
    const preview = editing.shown ? await previewOf(editing.url, editing) : null;
    const problem = await onConfirm({ file: editing.file, crop: editing.shown ? cropOf(editing.crop, editing.width, editing.height) : null, previewUrl: preview }, setProgress);
    setBusy(null);
    if (problem) {
      // The current picture stays; the chosen one can be adjusted and sent again
      setError(problem);
      return;
    }
    setEditing(null);
    requestAnimationFrame(() => chooseRef.current?.focus());
  };

  const runRemove = async () => {
    if (!onRemove) return;
    setAsking(false);
    setBusy('remove');
    setError(null);
    const problem = await onRemove();
    setBusy(null);
    if (problem) setError(problem);
    requestAnimationFrame(() => chooseRef.current?.focus());
  };
  const remove = () => {
    if (confirmRemove) setAsking(true);
    else void runRemove();
  };

  const setCrop = (fn: (c: CropState, w: number, h: number) => CropState) => setEditing((e) => (e ? { ...e, crop: fn(e.crop, e.width, e.height) } : e));

  const onKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    const step = ev.shiftKey ? 0.2 : 0.05;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = moves[ev.key];
    if (move) setCrop((c, w, h) => nudgeCrop(c, move[0], move[1], w, h));
    else if (ev.key === '+' || ev.key === '=') setCrop((c, w, h) => zoomCrop(c, c.zoom * 1.1, w, h));
    else if (ev.key === '-' || ev.key === '_') setCrop((c, w, h) => zoomCrop(c, c.zoom / 1.1, w, h));
    else if (ev.key === 'Home') setCrop((_c, w, h) => initialCrop(w, h));
    else return;
    ev.preventDefault();
  };

  const onPointerDown = (ev: PointerEvent<HTMLDivElement>) => {
    ev.currentTarget.setPointerCapture(ev.pointerId);
    pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.current.size === 2 && editing) {
      const [p, q] = [...pointers.current.values()];
      if (p && q) pinch.current = { distance: Math.hypot(p.x - q.x, p.y - q.y), zoom: editing.crop.zoom };
    }
  };
  const onPointerMove = (ev: PointerEvent<HTMLDivElement>) => {
    const last = pointers.current.get(ev.pointerId);
    if (!last || !editing) return;
    const now = { x: ev.clientX, y: ev.clientY };
    pointers.current.set(ev.pointerId, now);
    if (pointers.current.size >= 2 && pinch.current) {
      const [p, q] = [...pointers.current.values()];
      if (p && q && pinch.current.distance > 0) {
        const zoom = pinch.current.zoom * (Math.hypot(p.x - q.x, p.y - q.y) / pinch.current.distance);
        setCrop((c, w, h) => zoomCrop(c, zoom, w, h));
      }
      return;
    }
    const view = ev.currentTarget.getBoundingClientRect().width;
    setCrop((c, w, h) => panCrop(c, now.x - last.x, now.y - last.y, view, w, h));
  };
  const onPointerUp = (ev: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(ev.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  const place = editing?.shown ? previewPlacement(clampCrop(editing.crop, editing.width, editing.height), editing.width, editing.height) : null;
  const working = busy !== null || !!disabled;

  return (
    <div className="avatar-picker stack" role="group" aria-labelledby={`${id}-label`}>
      <p id={`${id}-label`} className="field-label">
        {label}
      </p>
      <div className="avatar-picker-head">
        <AvatarImage url={shownUrl} initials={initials} alt={a.alt({ name })} size="lg" />
        <div className="avatar-picker-actions">
          <input
            ref={input}
            id={`${id}-file`}
            type="file"
            accept={AVATAR.accept}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              void pick(file);
            }}
          />
          <button ref={chooseRef} type="button" className="btn btn-tonal" onClick={() => input.current?.click()} disabled={working}>
            {busy === 'check' ? <Busy /> : <Icon name="photoCamera" />}
            {busy === 'check' ? a.checking : hasPicture ? a.change : a.choose}
          </button>
          {onRemove && hasPicture && !editing && !asking && (
            <button type="button" className="btn btn-text" onClick={remove} disabled={working}>
              {busy === 'remove' ? <Busy /> : <Icon name="del" />}
              {a.remove}
            </button>
          )}
        </div>
      </div>
      {asking && (
        <div className="callout callout-warn stack" role="group" aria-label={a.removeTitle}>
          <p className="text-strong">{a.removeTitle}</p>
          <p className="small">{a.removeHint}</p>
          <div className="row-wrap">
            <button type="button" className="btn btn-text" onClick={() => setAsking(false)} data-autofocus>
              {m.common.cancel}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => void runRemove()}>
              <Icon name="del" />
              {a.remove}
            </button>
          </div>
        </div>
      )}
      {!hasPicture && !editing && <p className="field-hint">{hint ?? a.none}</p>}
      {hasPicture && hint && !editing && <p className="field-hint">{hint}</p>}

      {editing && (
        <div className="avatar-editor card">
          {editing.shown && place ? (
            <div
              ref={cropRef}
              className="avatar-crop"
              role="application"
              tabIndex={0}
              aria-label={`${a.editor}. ${a.editorHint}`}
              aria-describedby={`${id}-crop-hint`}
              onKeyDown={onKey}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <img src={editing.url} alt="" draggable={false} style={{ width: `${place.widthPct}%`, left: `${place.leftPct}%`, top: `${place.topPct}%` }} />
            </div>
          ) : (
            <p className="callout callout-info">
              <Icon name="info" />
              {a.noPreview}
            </p>
          )}
          <div className="avatar-editor-side">
            {editing.shown && (
              <>
                <p id={`${id}-crop-hint`} className="field-hint">
                  {a.editorHint}
                </p>
                <label className="field-label" htmlFor={`${id}-zoom`}>
                  {a.zoom}
                </label>
                <input
                  id={`${id}-zoom`}
                  className="avatar-zoom"
                  type="range"
                  min={ZOOM_MIN}
                  max={ZOOM_MAX}
                  step={0.01}
                  value={editing.crop.zoom}
                  aria-valuetext={fmt.percent(editing.crop.zoom)}
                  onChange={(e) => {
                    const zoom = Number(e.target.value);
                    setCrop((c, w, h) => zoomCrop(c, zoom, w, h));
                  }}
                  disabled={working}
                />
              </>
            )}
            {current && (
              <p className="avatar-current small muted">
                <AvatarImage url={current.url} initials={initials} alt={a.alt({ name })} size="sm" />
                {a.keepOld}
              </p>
            )}
            <div className="row-wrap">
              <button type="button" className="btn btn-text" onClick={cancel} disabled={busy === 'save'}>
                {m.common.cancel}
              </button>
              <button type="button" className="btn btn-filled" onClick={() => void confirm()} disabled={working}>
                {busy === 'save' ? <Busy /> : <Icon name="check" />}
                {busy === 'save' ? a.uploading({ pct: Math.round(progress * 100) }) : confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {shownError && (
        <p className="field-error" role="alert">
          <Icon name="error" />
          {shownError}
        </p>
      )}
    </div>
  );
}
