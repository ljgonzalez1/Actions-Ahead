import { ADMIN_UI, PASSWORD_POLICY, PROFILE_POLICY, USERNAME_POLICY } from '@plan/config';
import type { AdminUser } from '@plan/core';
import { adminPasswordOk, adminUsernameProblems, cleanNotes, passwordProblems, profileProblems, type ProfileFields } from '@plan/core/policy';
import { useState, type ReactNode } from 'react';
import { createUser, deleteUser, setUserPassword, updateUser } from '../../app/admin.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { cleanLine, cleanPassword } from '../../lib/sanitize.ts';
import { cleanProfile, ProfileFieldsForm, useProfileErrors } from '../dialogs/ProfileDialog.tsx';
import { AvatarPhoto } from '../ui/Avatar.tsx';
import { Switch, TextArea, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';

/**
 * Forms of the administration: create or edit an account, set its password, delete it (or reject
 * a request). What is typed is cleaned and checked with the same rules as the server (which checks
 * it again); errors of the server are shown inside the form, which stays open.
 */

/** Characters of generated passwords (no look-alikes such as O/0 or l/1) */
const PW_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const PW_DIGITS = '23456789';
const PW_SYMBOLS = '!#$%&*+-=?@^_~';
const PW_ATTEMPTS = 50;

/** A random password that follows the rules people must follow (so it can be kept as it is) */
export function generatePassword(): string {
  const all = PW_LETTERS + PW_DIGITS + PW_SYMBOLS;
  const pick = (set: string) => set[crypto.getRandomValues(new Uint32Array(1))[0]! % set.length]!;
  let pw = '';
  for (let attempt = 0; attempt < PW_ATTEMPTS; attempt++) {
    pw = pick(PW_LETTERS);
    for (let i = 1; i < ADMIN_UI.generatedPasswordLength - 1; i++) pw += pick(all);
    pw += pick(PW_LETTERS);
    if (!passwordProblems(pw).length) return pw;
  }
  return pw;
}

/** The administrator may use any username nobody would be unable to type (the rules of requests do not apply) */
function useUsernameError(name: string, touched: boolean): string | null {
  const { m } = useI18n();
  if (!touched) return null;
  const p = adminUsernameProblems(name);
  if (p.includes('length')) return m.username.adminLength({ max: USERNAME_POLICY.maxLength });
  if (p.includes('chars')) return m.username.adminInvalid;
  return null;
}

function PasswordInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const { m } = useI18n();
  const [show, setShow] = useState(false);
  return (
    <TextField
      label={m.admin.password}
      type={show ? 'text' : 'password'}
      value={value}
      onChange={onChange}
      autoComplete="new-password"
      hint={m.admin.passwordHint}
      autoFocus={autoFocus}
      required
      spellCheck={false}
      maxLength={PASSWORD_POLICY.maxLength}
      trailing={
        <>
          <IconButton icon={show ? 'visibilityOff' : 'visibility'} label={show ? m.login.hidePassword : m.login.showPassword} aria-pressed={show} onClick={() => setShow((v) => !v)} className="field-trailing" />
          <button
            type="button"
            className="btn btn-text btn-sm"
            onClick={() => {
              onChange(generatePassword());
              setShow(true);
            }}
          >
            <Icon name="wand" />
            {m.admin.generate}
          </button>
        </>
      }
    />
  );
}

interface FormModalProps {
  title: string;
  icon: IconName;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: () => void;
  submit: string;
  danger?: boolean;
  disabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
  children: ReactNode;
}

function FormModal({ title, icon, busy, error, onClose, onSubmit, submit, danger, disabled, size = 'sm', children }: FormModalProps) {
  const { m } = useI18n();
  return (
    <Modal
      title={title}
      icon={icon}
      tone={danger ? 'danger' : 'default'}
      size={size}
      fullOnPhone={size !== 'sm'}
      onClose={onClose}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={onClose} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="submit" form="admin-form" className={`btn ${danger ? 'btn-danger' : 'btn-filled'}`} disabled={busy || disabled}>
            {busy ? <Busy /> : <Icon name={danger ? 'del' : 'check'} />}
            {submit}
          </button>
        </>
      }
    >
      <form
        id="admin-form"
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        {children}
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

const profileOf = (u: AdminUser | null): ProfileFields => ({
  firstNames: u?.profile.firstNames ?? '',
  lastNames: u?.profile.lastNames ?? '',
  birthDate: u?.profile.birthDate ?? '',
  phone: u?.profile.phone ?? '',
  email: u?.profile.email ?? '',
});

/**
 * A new account (active at once) or the data of one. Only the username and the password are
 * needed: every field of the profile may stay empty (the person can fill them in later). The
 * username cannot be changed once the account exists.
 */
export function AccountForm({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const { m } = useI18n();
  const [profile, setProfile] = useState<ProfileFields>(() => profileOf(user));
  const [name, setName] = useState(user?.username ?? '');
  const [password, setPassword] = useState('');
  const [apiAccess, setApiAccess] = useState(user?.apiAccess ?? false);
  const [notes, setNotes] = useState(user?.notes ?? '');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toErrors = useProfileErrors();

  const clean = cleanProfile(profile);
  const problems = profileProblems(clean);
  // Empty fields are allowed here; filled ones must be valid
  for (const k of Object.keys(clean) as Array<keyof ProfileFields>) if (!clean[k]) delete problems[k];
  // The same cleaning as the sign-in form, so the name can always be typed there
  const username = user ? user.username : cleanLine(name, USERNAME_POLICY.maxLength);
  const nameError = useUsernameError(username, !user && (tried || username !== ''));
  const nameOk = user !== null || !adminUsernameProblems(username).length;
  const passwordOk = user !== null || adminPasswordOk(password);
  const valid = nameOk && passwordOk && !Object.keys(problems).length;
  const errors = tried ? toErrors(problems) : {};

  const submit = async () => {
    setTried(true);
    if (!valid) return;
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = { ...clean, apiAccess, notes: cleanNotes(notes) };
    if (!user) body['username'] = username;
    const failed = user ? await updateUser(user.id, body) : await createUser({ ...body, password: cleanPassword(password, PASSWORD_POLICY.maxLength) });
    setBusy(false);
    if (failed) setError(failed);
    else onClose();
  };

  return (
    <FormModal
      title={user ? m.accounts.editTitle({ name: user.username }) : m.admin.newUser}
      icon={user ? 'edit' : 'personAdd'}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
      submit={user ? m.common.save : m.admin.create}
      size="md"
    >
      {!user && <p className="note">{m.accounts.createHint}</p>}
      <TextField
        label={m.admin.username}
        value={user ? user.username : name}
        onChange={setName}
        autoComplete="off"
        autoFocus={!user}
        required={!user}
        readOnly={!!user}
        disabled={!!user}
        spellCheck={false}
        maxLength={USERNAME_POLICY.maxLength}
        hint={user ? m.accounts.usernameFixed : m.accounts.adminNameHint({ max: USERNAME_POLICY.maxLength })}
        error={nameError ?? (tried && !nameOk ? m.username.adminInvalid : null)}
      />
      {!user && <PasswordInput value={password} onChange={setPassword} />}
      <fieldset className="fieldset">
        <legend className="fieldset-legend">{m.profile.title}</legend>
        {user?.profile.avatarVersion && <AvatarPhoto version={user.profile.avatarVersion} userId={user.id} />}
        <p className="field-hint">{m.accounts.profileHint}</p>
        <ProfileFieldsForm value={profile} onChange={setProfile} errors={errors} idPrefix="admin-profile" optional />
      </fieldset>
      <Switch label={m.accounts.apps} hint={m.accounts.appsHint} checked={apiAccess} onChange={setApiAccess} />
      <TextArea label={`${m.accounts.notes} (${m.common.optional})`} hint={m.accounts.notesHint} value={notes} onChange={setNotes} rows={3} maxLength={PROFILE_POLICY.notesMax} />
    </FormModal>
  );
}

/** A new password for an account (the rules people follow do not apply here) */
export function PasswordForm({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const { m } = useI18n();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = adminPasswordOk(password);
  return (
    <FormModal
      title={m.admin.setPasswordTitle({ name: user.username })}
      icon="key"
      busy={busy}
      error={error}
      onClose={onClose}
      submit={m.admin.setPassword}
      disabled={!ok}
      onSubmit={async () => {
        if (!ok) return;
        setBusy(true);
        setError(null);
        const failed = await setUserPassword(user.id, user.username, cleanPassword(password, PASSWORD_POLICY.maxLength));
        setBusy(false);
        if (failed) setError(failed);
        else onClose();
      }}
    >
      <p className="note">{m.accounts.passwordNote}</p>
      <PasswordInput value={password} onChange={setPassword} autoFocus />
    </FormModal>
  );
}

/**
 * Deletes an account and everything it owns (plan, progress, tabs, files, tokens, sessions), or
 * rejects a request for one. The username must be typed to confirm.
 */
export function DeleteForm({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const { m, fmt } = useI18n();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = user.status === 'pending';
  const ok = typed.trim().toLowerCase() === user.username.toLowerCase();
  return (
    <FormModal
      title={request ? m.accounts.rejectTitle({ name: user.username }) : m.admin.confirmDelete({ name: user.username })}
      icon="del"
      danger
      busy={busy}
      error={error}
      onClose={onClose}
      submit={request ? m.accounts.reject : m.admin.delete}
      disabled={!ok}
      onSubmit={async () => {
        if (!ok) return;
        setBusy(true);
        setError(null);
        const failed = await deleteUser(user);
        setBusy(false);
        if (failed) setError(failed);
        else onClose();
      }}
    >
      <p>{request ? m.accounts.rejectWarning : m.accounts.deleteWarning}</p>
      {!request && (
        <ul className="bullet-list">
          <li>{m.accounts.deletePlan({ steps: user.steps })}</li>
          <li>{m.accounts.deleteFiles({ size: fmt.bytes(user.storageBytes) })}</li>
          <li>{m.accounts.deleteRest}</li>
        </ul>
      )}
      <TextField label={m.admin.typeToConfirm({ name: user.username })} value={typed} onChange={setTyped} autoComplete="off" autoFocus spellCheck={false} />
    </FormModal>
  );
}
