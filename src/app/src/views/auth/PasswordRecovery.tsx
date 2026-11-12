import { PASSWORD_POLICY, PASSWORD_RESET, PROFILE_POLICY } from '@plan/config';
import { resetTokenFromHash } from '@plan/core';
import { cleanProfileText, passwordProblems } from '@plan/core/policy';
import { useEffect, useState } from 'react';
import { ApiError } from '../../app/api.ts';
import { servicesApi } from '../../app/servicesApi.ts';
import { errorText } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cleanPassword } from '../../lib/sanitize.ts';
import { PasswordRules } from '../dialogs/PasswordDialog.tsx';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy, Lottie } from '../ui/Lottie.tsx';

/**
 * Password recovery by e-mail (AP2_RECUPERAR_CONTRASENA). The sign-in screen only offers it when
 * the server says the mail is on and verified (and checks it again on every request). Asking for
 * a link always answers the same, whether the address has an account or not; the link
 * («…/#reset=<token>», a fragment that never reaches a server) works once and for a while.
 */

let taken: string | null | undefined;

/**
 * The token of a link in the address of the page, read once and removed from it (it is never kept
 * in the history); later calls give the same token until it is forgotten.
 */
export function takeResetToken(): string | null {
  if (taken !== undefined) return taken;
  try {
    taken = resetTokenFromHash(location.hash);
    if (taken) history.replaceState(null, '', `${location.pathname}${location.search}`);
  } catch {
    taken = null;
  }
  return taken;
}

/** The link was used (or left): it does not come back */
export function forgetResetToken(): void {
  taken = null;
}

/** «Forgot your password?»: the e-mail of the account */
export function RecoverRequestForm({ onDone }: { onDone: () => void }) {
  const { m } = useI18n();
  const r = m.areas.services.recovery;
  const [email, setEmail] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const clean = cleanProfileText(email);
  const valid = !!clean && clean.length <= PROFILE_POLICY.emailMax && PROFILE_POLICY.emailPattern.test(clean);

  const submit = async () => {
    setTried(true);
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await servicesApi.requestReset(clean);
      setSent(true);
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'feature-disabled' ? r.unavailable : errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (sent)
    return (
      <div className="register-sent stack" role="status">
        <Lottie name="done" size={5} />
        <p>{r.sent({ minutes: PASSWORD_RESET.ttlMinutes })}</p>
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
      <p className="note">{r.hint}</p>
      <TextField label={m.profile.email} type="email" inputMode="email" autoComplete="email" autoFocus value={email} onChange={setEmail} maxLength={PROFILE_POLICY.emailMax} required error={tried && !valid ? r.emailInvalid : null} />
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
          {busy ? <Busy /> : <Icon name="mail" />}
          {busy ? r.sending : r.send}
        </button>
      </div>
    </form>
  );
}

/** The page of a recovery link: the link is checked, then the new password (twice, with the rules) */
export function ResetPasswordForm({ token, onDone, onAskNew }: { token: string; onDone: () => void; onAskNew: () => void }) {
  const { m } = useI18n();
  const r = m.areas.services.recovery;
  const [state, setState] = useState<'checking' | 'valid' | 'invalid' | 'unavailable' | 'done'>('checking');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    servicesApi.checkReset(token).then(
      (res) => alive && setState(res.valid ? 'valid' : 'invalid'),
      (e: unknown) => {
        if (!alive) return;
        if (e instanceof ApiError && e.code === 'feature-disabled') setState('unavailable');
        else if (e instanceof ApiError && e.code === 'reset-invalid') setState('invalid');
        // No answer (connection): the form is offered, the server checks the link when saving
        else setState('valid');
      },
    );
    return () => {
      alive = false;
    };
  }, [token]);

  const ok = !passwordProblems(password).length && password === repeat;
  const submit = async () => {
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await servicesApi.confirmReset(token, cleanPassword(password, PASSWORD_POLICY.maxLength));
      setState('done');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'reset-invalid') setState('invalid');
      else if (e instanceof ApiError && e.code === 'feature-disabled') setState('unavailable');
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (state === 'checking')
    return (
      <p className="viewer-loading" role="status">
        <Busy /> {r.checking}
      </p>
    );
  if (state === 'done')
    return (
      <div className="register-sent stack" role="status">
        <Lottie name="done" size={5} />
        <p className="text-strong">{r.done}</p>
        <button type="button" className="btn btn-filled self-start" onClick={onDone} data-autofocus>
          <Icon name="login" />
          {m.login.signIn}
        </button>
      </div>
    );
  if (state === 'invalid' || state === 'unavailable')
    return (
      <div className="stack" role="alert">
        <p className="callout callout-warn">
          <Icon name="warning" />
          {state === 'invalid' ? m.errors['reset-invalid']({}) : r.unavailable}
        </p>
        <div className="login-actions">
          <button type="button" className="btn btn-text" onClick={onDone}>
            {m.common.back}
          </button>
          {state === 'invalid' && (
            <button type="button" className="btn btn-filled" onClick={onAskNew}>
              <Icon name="mail" />
              {r.askNew}
            </button>
          )}
        </div>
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
      <p className="note">{r.resetHint}</p>
      <TextField
        label={m.password.new}
        type={show ? 'text' : 'password'}
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        autoFocus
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
        <button type="submit" className="btn btn-filled" disabled={busy || !ok}>
          {busy ? <Busy /> : <Icon name="key" />}
          {busy ? r.saving : r.save}
        </button>
      </div>
    </form>
  );
}
