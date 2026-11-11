import { PASSWORD_POLICY } from '@plan/config';
import { passwordProblems, type PasswordRule } from '@plan/core/policy';
import { useState } from 'react';
import type { Messages } from '@plan/i18n';
import { api } from '../../app/api.ts';
import { getState } from '../../app/store.ts';
import { closeDialog, errorText, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cleanPassword } from '../../lib/sanitize.ts';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';

/** The rules of a password, in the order they are shown */
export function passwordRules(m: Messages): Array<{ rule: PasswordRule; text: string }> {
  const P = PASSWORD_POLICY;
  const rules: Array<{ rule: PasswordRule; text: string }> = [{ rule: 'minLength', text: m.password.minLength({ n: P.minLength }) }];
  if (P.requireUppercase) rules.push({ rule: 'uppercase', text: m.password.uppercase });
  if (P.requireLowercase) rules.push({ rule: 'lowercase', text: m.password.lowercase });
  if (P.requireSymbol) rules.push({ rule: 'symbol', text: m.password.symbol });
  if (P.minDigits) rules.push({ rule: 'digits', text: m.password.digits({ n: P.minDigits }) });
  if (P.noSymbolAtEdges) rules.push({ rule: 'edges', text: m.password.edges });
  if (P.forbiddenChars.length) rules.push({ rule: 'forbidden', text: m.password.forbidden({ chars: P.forbiddenChars.join(' ') }) });
  rules.push({ rule: 'maxLength', text: m.password.maxLength({ n: P.maxLength }) });
  return rules;
}

/** Live checklist of the password rules */
export function PasswordRules({ value }: { value: string }) {
  const { m } = useI18n();
  const problems = new Set(passwordProblems(value));
  return (
    <div className="rules" aria-live="polite">
      <p className="field-label">{m.password.rules}</p>
      <ul>
        {passwordRules(m).map(({ rule, text }) => {
          const ok = value.length > 0 && !problems.has(rule);
          return (
            <li key={rule} className={ok ? 'rule-ok' : ''}>
              <Icon name={ok ? 'checkCircle' : 'radio'} />
              <span>{text}</span>
              <span className="sr-only">{ok ? m.common.done : ''}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Settings → Change password (the user's own: the rules apply) */
export function PasswordDialog() {
  const { m } = useI18n();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problems = passwordProblems(next);
  const mismatch = repeat.length > 0 && next !== repeat;
  const can = current.length > 0 && problems.length === 0 && next === repeat && !busy;

  const submit = async () => {
    if (!can) return;
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(cleanPassword(current, PASSWORD_POLICY.maxLength * 4), cleanPassword(next, PASSWORD_POLICY.maxLength));
      closeDialog();
      showSnack(m.password.changed);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const eye = <IconButton icon={show ? 'visibilityOff' : 'visibility'} label={show ? m.login.hidePassword : m.login.showPassword} aria-pressed={show} onClick={() => setShow((v) => !v)} className="field-trailing" />;
  return (
    <Modal
      title={m.password.change}
      icon="key"
      onClose={closeDialog}
      locked={busy}
      fullOnPhone
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={closeDialog} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="submit" form="password-form" className="btn btn-filled" disabled={!can}>
            {busy && <Busy />}
            {m.password.change}
          </button>
        </>
      }
    >
      <form
        id="password-form"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input type="text" name="username" autoComplete="username" value={getState().session?.username ?? ''} readOnly hidden />
        <TextField label={m.password.current} type={show ? 'text' : 'password'} value={current} onChange={setCurrent} autoComplete="current-password" autoFocus trailing={eye} required />
        <TextField label={m.password.new} type={show ? 'text' : 'password'} value={next} onChange={setNext} autoComplete="new-password" required maxLength={PASSWORD_POLICY.maxLength} />
        <TextField label={m.password.repeat} type={show ? 'text' : 'password'} value={repeat} onChange={setRepeat} autoComplete="new-password" required error={mismatch ? m.password.mismatch : null} />
        <PasswordRules value={next} />
        {error && (
          <p className="callout callout-error" role="alert">
            <Icon name="error" />
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
