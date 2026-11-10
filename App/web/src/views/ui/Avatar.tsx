import { AVATAR } from '@plan/config';
import { accountMessages } from '@plan/i18n';
import { useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from './Icon.tsx';

export function encodeAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () => reject(reader.error));
    reader.addEventListener('load', () => resolve(String(reader.result).split(',', 2)[1] ?? ''));
    reader.readAsDataURL(file);
  });
}

/** Keep the photo as an authorized, revocable blob URL. */
export function AvatarPhoto({ version, userId, small = false }: { version?: string; userId?: number; small?: boolean }) {
  const { locale } = useI18n();
  const labels = accountMessages(locale).avatar;
  const [photo, setPhoto] = useState<{ version: string; url: string | null }>();
  useEffect(() => {
    if (!version) return;
    let alive = true;
    let url: string | undefined;
    void api.avatar(version, userId).then((blob) => {
      if (!alive) return;
      url = URL.createObjectURL(blob);
      setPhoto({ version, url });
    }).catch(() => {
      if (alive) setPhoto({ version, url: null });
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [version, userId]);
  const current = photo?.version === version ? photo?.url : undefined;
  return current
    ? <img className={`profile-photo${small ? ' profile-photo-small' : ''}`} src={current} alt={small ? '' : labels.title} />
    : <span className={`profile-photo profile-photo-placeholder${small ? ' profile-photo-small' : ''}`} title={current === null ? labels.unavailable : undefined}><Icon name="person" /></span>;
}

export type AvatarDraft = File | null | undefined;

export function AvatarPicker({ version, value, onChange, disabled, optional }: {
  version?: string; value: AvatarDraft; onChange: (value: AvatarDraft) => void; disabled: boolean; optional?: boolean;
}) {
  const { locale, m } = useI18n();
  const labels = accountMessages(locale).avatar;
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  const [tooLarge, setTooLarge] = useState(false);
  useEffect(() => {
    if (!value) return;
    const url = URL.createObjectURL(value);
    setPreview({ file: value, url });
    return () => URL.revokeObjectURL(url);
  }, [value]);
  const url = preview?.file === value ? preview?.url : undefined;
  return (
    <div className="stack">
      {url ? <img src={url} className="profile-photo" alt={labels.title} /> : value === undefined && version && <AvatarPhoto version={version} />}
      <label className="field">
        <span className="field-label">{labels.title}{optional ? ` (${m.common.optional})` : ''}</span>
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={disabled} onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!selected) return;
          setTooLarge(selected.size > AVATAR.maxBytes);
          if (selected.size <= AVATAR.maxBytes) onChange(selected);
        }} />
      </label>
      {tooLarge && <p role="alert" className="field-error">{labels.tooLarge}</p>}
      {(value || value === undefined && version || value === null) && <button type="button" className="btn btn-text self-start" disabled={disabled}
        onClick={() => { setTooLarge(false); onChange(value === undefined ? null : undefined); }}>
        {value === undefined ? labels.remove : m.common.cancel}
      </button>}
    </div>
  );
}
