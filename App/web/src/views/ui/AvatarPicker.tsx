import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.ts';

export const AVATAR_MAX_FILE = 2 * 1024 * 1024;
export type AvatarChoice = File | null | undefined;

/** Undefined = unchanged; null = remove; File = replace. Both forms share this control. */
export function AvatarPicker({ value, onChange, currentUrl, pending = false, disabled = false }: {
  value: AvatarChoice;
  onChange: (next: AvatarChoice) => void;
  currentUrl?: string | null;
  pending?: boolean;
  disabled?: boolean;
}) {
  const { m } = useI18n();
  const picker = useRef<HTMLInputElement>(null);
  const id = useId();
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!(value instanceof File)) { setPreview(null); return; }
    const url = URL.createObjectURL(value);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);
  const image = preview ?? (value === undefined ? currentUrl : null);
  const choose = (file?: File) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > AVATAR_MAX_FILE) {
      setError(m.avatar.invalid);
      return;
    }
    setError(null);
    onChange(file);
  };
  return (
    <div className="avatar-picker stack" aria-label={m.avatar.title}>
      <span className="field-label">{m.avatar.title} ({m.avatar.optional})</span>
      {pending && <span className="field-hint">{m.avatar.registerHint}</span>}
      <div className="avatar-picker-line">
        {image ? <img className="avatar-picker-image" src={image} alt={value instanceof File ? m.avatar.preview : m.avatar.current} /> : <span className="avatar-picker-empty" role="img" aria-label={m.avatar.none}>?</span>}
        <div className="stack">
          <input id={id} ref={picker} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={disabled} onChange={(event) => {
            choose(event.target.files?.[0]);
            event.target.value = '';
          }} />
          <button type="button" className="btn btn-tonal" disabled={disabled} onClick={() => picker.current?.click()}>
            {image ? m.avatar.replace : m.avatar.choose}
          </button>
          {(image || value instanceof File) && <button type="button" className="btn btn-text" disabled={disabled} onClick={() => { setError(null); onChange(null); }}>{m.avatar.remove}</button>}
          {value !== undefined && currentUrl && <button type="button" className="btn btn-text" disabled={disabled} onClick={() => { setError(null); onChange(undefined); }}>{m.common.cancel}</button>}
        </div>
      </div>
      <span className="field-hint">{m.avatar.limit}</span>
      {value instanceof File && <span className="field-hint" role="status">{m.avatar.preview}</span>}
      {error && <p role="alert" className="field-error">{error}</p>}
    </div>
  );
}

/** The browser preview is never uploaded as-is until the person submits. */
export async function avatarDataUrl(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > AVATAR_MAX_FILE) throw new Error('Invalid avatar file');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Invalid image'));
    reader.onerror = () => reject(reader.error ?? new Error('Image read failed'));
    reader.readAsDataURL(file);
  });
}
