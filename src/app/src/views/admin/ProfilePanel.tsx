import { PROFILE_POLICY } from '@plan/config';
import { useState } from 'react';
import { removeAvatar, replaceAvatar, saveAdminProfile } from '../../app/account.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { adminProfileProblems, adminProfileRequestOf, type AdminProfileForm } from '../../lib/servicesForms.ts';
import { AvatarPicker, initialsOf } from '../auth/AvatarPicker.tsx';
import { useProfileErrors } from '../dialogs/ProfileDialog.tsx';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import '../../styles/services.css';

/**
 * The administrator's own profile (REQ_ADMIN_PROFILE): name, e-mail, phone and picture. The
 * identity of the account (username, role, permissions) comes from the server configuration and
 * never changes here; the e-mail saved here receives the alerts of the administration.
 */
export function ProfilePanel() {
  const { m } = useI18n();
  const t = m.areas.admin.profile;
  const user = useStore((s) => s.session);
  const [form, setForm] = useState<AdminProfileForm>({ firstNames: user?.profile.firstNames ?? '', lastNames: user?.profile.lastNames ?? '', phone: user?.profile.phone ?? '', email: user?.profile.email ?? '' });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toErrors = useProfileErrors();
  const problems = adminProfileProblems(form);
  const errors = tried ? toErrors(problems) : {};
  const set = (k: keyof AdminProfileForm) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    setTried(true);
    const req = adminProfileRequestOf(form);
    if (!req) return;
    setBusy(true);
    setError(null);
    // The form keeps what was typed when it fails
    setError(await saveAdminProfile(req));
    setBusy(false);
  };

  const name = [user?.profile.firstNames, user?.profile.lastNames].filter(Boolean).join(' ') || (user?.username ?? '');
  const p = m.profile;

  return (
    <section className="admin-panel stack" aria-labelledby="admin-profile-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-profile-title" className="admin-panel-title">
            {t.title}
          </h2>
          <p className="muted small">{t.hint}</p>
        </div>
      </div>
      <form
        className="card stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="muted small">
          {m.login.username}: <strong>{user?.username}</strong>
        </p>
        <p className="field-hint">{t.identity}</p>
        <AvatarPicker
          label={m.areas.services.avatar.title}
          current={user?.avatar ?? null}
          initials={initialsOf(user?.profile.firstNames, user?.profile.lastNames, user?.username ?? '?')}
          name={name}
          confirmLabel={m.areas.services.avatar.save}
          onConfirm={(sel, onProgress) => replaceAvatar(sel.file, sel.crop, onProgress)}
          onRemove={user?.avatar ? removeAvatar : null}
          confirmRemove
          disabled={busy}
        />
        <div className="grid-2 profile-grid">
          <TextField label={p.firstNames} value={form.firstNames} onChange={set('firstNames')} autoComplete="given-name" maxLength={PROFILE_POLICY.nameMax} error={errors.firstNames} />
          <TextField label={p.lastNames} value={form.lastNames} onChange={set('lastNames')} autoComplete="family-name" maxLength={PROFILE_POLICY.nameMax} error={errors.lastNames} />
          <TextField label={p.phone} type="tel" inputMode="tel" value={form.phone} onChange={set('phone')} autoComplete="tel" maxLength={40} error={errors.phone} hint={p.phoneHint} />
          <TextField label={p.email} type="email" inputMode="email" value={form.email} onChange={set('email')} autoComplete="email" maxLength={PROFILE_POLICY.emailMax} error={errors.email} />
        </div>
        <p className={`callout ${user?.profile.email ? 'callout-info' : 'callout-warn'}`} role="status">
          <Icon name={user?.profile.email ? 'info' : 'warning'} />
          {user?.profile.email ? t.alertsTo({ address: user.profile.email }) : t.noAlerts}
        </p>
        {error && (
          <p className="callout callout-error" role="alert">
            <Icon name="error" />
            {error}
          </p>
        )}
        <div className="row-wrap">
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {busy ? <Busy /> : <Icon name="check" />}
            {busy ? t.saving : t.save}
          </button>
        </div>
      </form>
    </section>
  );
}
