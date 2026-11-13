import { PASSWORD_POLICY, USERNAME_POLICY } from '@plan/config';
import { cleanNotes, cleanProfileText, passwordProblems, profileProblems, usernameProblems, type ProfileFields } from '@plan/core/policy';
import { useState } from 'react';
import { register } from '../../app/session.ts';
import { errorText } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cleanLine, cleanPassword } from '../../lib/sanitize.ts';
import { PasswordRules } from '../dialogs/PasswordDialog.tsx';
import { ProfileFieldsForm, useProfileErrors } from '../dialogs/ProfileDialog.tsx';
import { AvatarPicker, encodeAvatar, type AvatarDraft } from '../ui/Avatar.tsx';
import { TextArea, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy, Lottie } from '../ui/Lottie.tsx';

/**
 * Request for an account: names, last names, birth date, phone, e-mail, username, password and
 * an optional note for the administrator. Everything is cleaned and checked here with the same
 * rules the server applies (and the server checks it again). The account works once the
 * administrator approves it.
 */
export function RegisterForm({ onDone }: { onDone: () => void }) {
  const { m, locale } = useI18n();
  const [profile, setProfile] = useState<ProfileFields>({ firstNames: '', lastNames: '', birthDate: '', phone: '', email: '' });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [notes, setNotes] = useState('');
  const [avatar, setAvatar] = useState<AvatarDraft>();
  const [show, setShow] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const toErrors = useProfileErrors();
  const clean: ProfileFields = {
    firstNames: cleanProfileText(profile.firstNames),
    lastNames: cleanProfileText(profile.lastNames),
    birthDate: cleanProfileText(profile.birthDate),
    phone: cleanProfileText(profile.phone),
    email: cleanProfileText(profile.email),
  };
  const user = cleanLine(username, USERNAME_POLICY.maxLength);
  const pProblems = profileProblems(clean);
  const uProblems = usernameProblems(user);
  const pwProblems = passwordProblems(password);
  const errors = tried ? toErrors(pProblems) : {};
  const ok = !Object.keys(pProblems).length && !uProblems.length && !pwProblems.length && password === repeat;

  const submit = async () => {
    setTried(true);
    if (busy || !ok) return;
    setBusy(true);
    setError(null);
    try {
      const fields: Record<string, string> = { ...clean, username: user, password: cleanPassword(password, PASSWORD_POLICY.maxLength), notes: cleanNotes(notes), locale };
      if (avatar) fields.avatar = await encodeAvatar(avatar);
      await register(fields);
      setSent(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (sent)
    return (
      <div className="register-sent stack" role="status">
        <Lottie name="done" size={5} />
        <p className="text-strong">{m.register.sent}</p>
        <p>{m.register.sentHint}</p>
        <button type="button" className="btn btn-filled self-start" onClick={onDone}>
          <Icon name="login" />
          {m.login.signIn}
        </button>
      </div>
    );

  return (
    <form
      className="register-form stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="note">{m.register.hint}</p>
      <ProfileFieldsForm value={profile} onChange={setProfile} errors={errors} idPrefix="register" />
      <AvatarPicker value={avatar} onChange={setAvatar} disabled={busy} optional />
      <TextField
        label={m.login.username}
        value={username}
        onChange={setUsername}
        autoComplete="username"
        maxLength={USERNAME_POLICY.maxLength}
        required
        hint={m.username.rules({ allowed: m.username.allowed, min: USERNAME_POLICY.minLength, max: USERNAME_POLICY.maxLength })}
        error={tried && uProblems.length ? m.username.invalid : null}
        spellCheck={false}
      />
      <TextField
        label={m.login.password}
        type={show ? 'text' : 'password'}
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        maxLength={PASSWORD_POLICY.maxLength}
        required
        trailing={
          <button type="button" className="icon-btn field-trailing" aria-pressed={show} aria-label={show ? m.login.hidePassword : m.login.showPassword} onClick={() => setShow((v) => !v)}>
            <Icon name={show ? 'visibilityOff' : 'visibility'} />
          </button>
        }
      />
      <TextField label={m.password.repeat} type={show ? 'text' : 'password'} value={repeat} onChange={setRepeat} autoComplete="new-password" required error={repeat && repeat !== password ? m.password.mismatch : null} />
      <PasswordRules value={password} />
      <TextArea label={`${m.register.notes} (${m.common.optional})`} hint={m.register.notesHint} value={notes} onChange={setNotes} rows={3} />
      {error && (
        <p className="login-error" role="alert">
          <Icon name="error" />
          {error}
        </p>
      )}
      <div className="login-actions">
        <button type="button" className="btn btn-text" onClick={onDone} disabled={busy}>
          {m.common.back}
        </button>
        <button type="submit" className="btn btn-filled" disabled={busy}>
          {busy ? <Busy /> : <Icon name="personAdd" />}
          {m.register.submit}
        </button>
      </div>
    </form>
  );
}
