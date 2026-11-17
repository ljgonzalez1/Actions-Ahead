import { PROFILE_POLICY } from '@plan/config';
import { cleanProfileText, profileProblems, todayIso, type ProfileFields } from '@plan/core/policy';
import { useState } from 'react';
import { removeAvatar, replaceAvatar, saveProfile } from '../../app/account.ts';
import { logout } from '../../app/session.ts';
import { useStore } from '../../app/store.ts';
import { closeDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { AvatarPicker, initialsOf } from '../auth/AvatarPicker.tsx';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';

type Problems = Partial<Record<keyof ProfileFields, string>>;

/** The texts of the problems of a profile field */
export function useProfileErrors(): (problems: ReturnType<typeof profileProblems>) => Problems {
  const { m } = useI18n();
  return (problems) => {
    const out: Problems = {};
    for (const [k, v] of Object.entries(problems) as Array<[keyof ProfileFields, string | undefined]>) if (v) out[k] = m.profile.problems[v as keyof typeof m.profile.problems] ?? m.profile.problems.format;
    return out;
  };
}

/** The fields of a profile. `optional`: the administrator may leave some empty (the person completes them later) */
export function ProfileFieldsForm({ value, onChange, errors, idPrefix, optional = false }: { value: ProfileFields; onChange: (v: ProfileFields) => void; errors: Problems; idPrefix: string; optional?: boolean }) {
  const { m } = useI18n();
  const p = m.profile;
  const req = !optional;
  const set = (k: keyof ProfileFields) => (v: string) => onChange({ ...value, [k]: v });
  return (
    <div className="grid-2 profile-grid">
      <TextField label={p.firstNames} value={value.firstNames} onChange={set('firstNames')} autoComplete={optional ? 'off' : 'given-name'} maxLength={PROFILE_POLICY.nameMax} error={errors.firstNames} required={req} name={`${idPrefix}-given`} />
      <TextField label={p.lastNames} value={value.lastNames} onChange={set('lastNames')} autoComplete={optional ? 'off' : 'family-name'} maxLength={PROFILE_POLICY.nameMax} error={errors.lastNames} required={req} name={`${idPrefix}-family`} />
      <TextField label={p.birthDate} type="date" value={value.birthDate} onChange={set('birthDate')} autoComplete={optional ? 'off' : 'bday'} min={PROFILE_POLICY.birthMin} max={todayIso()} error={errors.birthDate} required={req} />
      <TextField label={p.phone} type="tel" value={value.phone} onChange={set('phone')} autoComplete={optional ? 'off' : 'tel'} inputMode="tel" maxLength={40} error={errors.phone} required={req} hint={p.phoneHint} />
      <TextField label={p.email} type="email" value={value.email} onChange={set('email')} autoComplete={optional ? 'off' : 'email'} inputMode="email" maxLength={PROFILE_POLICY.emailMax} error={errors.email} required={req} className="span-2" />
    </div>
  );
}

export const cleanProfile = (v: ProfileFields): ProfileFields => ({
  firstNames: cleanProfileText(v.firstNames),
  lastNames: cleanProfileText(v.lastNames),
  birthDate: cleanProfileText(v.birthDate),
  phone: cleanProfileText(v.phone),
  email: cleanProfileText(v.email),
});

/**
 * The profile of the account (names, birth date, phone, e-mail) and its picture (REQ_AVATAR_SETTINGS:
 * replaced or removed on its own, the previous one stays visible until the server confirms). Required
 * until completed.
 */
export function ProfileDialog({ required }: { required: boolean }) {
  const { m } = useI18n();
  const user = useStore((s) => s.session);
  const [value, setValue] = useState<ProfileFields>({
    firstNames: user?.profile.firstNames ?? '',
    lastNames: user?.profile.lastNames ?? '',
    birthDate: user?.profile.birthDate ?? '',
    phone: user?.profile.phone ?? '',
    email: user?.profile.email ?? '',
  });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const toErrors = useProfileErrors();
  const problems = profileProblems(cleanProfile(value));
  const errors = tried ? toErrors(problems) : {};
  const ok = Object.keys(problems).length === 0;
  const submit = async () => {
    setTried(true);
    if (!ok) return;
    setBusy(true);
    const saved = await saveProfile({ ...cleanProfile(value) });
    setBusy(false);
    if (saved) closeDialog();
  };
  return (
    <Modal
      title={m.profile.title}
      icon="idCard"
      size="md"
      fullOnPhone
      locked={required || busy}
      onClose={closeDialog}
      actions={
        <>
          {required ? (
            <button type="button" className="btn btn-text" onClick={() => void logout()} disabled={busy}>
              <Icon name="logout" />
              {m.session.logout}
            </button>
          ) : (
            <button type="button" className="btn btn-text" onClick={closeDialog} disabled={busy}>
              {m.common.cancel}
            </button>
          )}
          <button type="submit" form="profile-form" className="btn btn-filled" disabled={busy}>
            {busy ? <Busy /> : <Icon name="check" />}
            {m.common.save}
          </button>
        </>
      }
    >
      <form
        id="profile-form"
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {required && <p className="callout callout-info">{m.profile.required}</p>}
        <p className="muted small">
          {m.login.username}: <strong>{user?.username}</strong>
        </p>
        <AvatarPicker
          label={m.areas.services.avatar.title}
          current={user?.avatar ?? null}
          initials={initialsOf(user?.profile.firstNames, user?.profile.lastNames, user?.username ?? '?')}
          name={[user?.profile.firstNames, user?.profile.lastNames].filter(Boolean).join(' ') || (user?.username ?? '')}
          confirmLabel={m.areas.services.avatar.save}
          onConfirm={(sel, onProgress) => replaceAvatar(sel.file, sel.crop, onProgress)}
          onRemove={user?.avatar ? removeAvatar : null}
          confirmRemove
          disabled={busy}
        />
        <ProfileFieldsForm value={value} onChange={setValue} errors={errors} idPrefix="profile" />
      </form>
    </Modal>
  );
}
