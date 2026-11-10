import { MAIL } from '@plan/config';
import type { AdminMailReceipt, AdminMailSettings, AdminMailStatus } from '@plan/core';
import { accountMessages } from '@plan/i18n';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../app/api.ts';
import { newOpId } from '../../app/ops.ts';
import { useStore } from '../../app/store.ts';
import { errorText } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { SelectField, Switch, TextArea, TextField } from '../ui/Field.tsx';

const initial: AdminMailSettings = {
  enabled: false, host: MAIL.defaultHost, port: MAIL.defaultPort, security: 'starttls', authenticate: true, from: '', fromName: null,
};

export function MailPanel() {
  const { locale, m } = useI18n();
  const mail = accountMessages(locale).mail;
  const adminEmail = useStore((s) => s.session?.profile.email);
  const [status, setStatus] = useState<AdminMailStatus>();
  const [settings, setSettings] = useState(initial);
  const [port, setPort] = useState(String(initial.port));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [to, setTo] = useState(adminEmail ?? '');
  const [attempt, setAttempt] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [load, setLoad] = useState(0);

  const applyStatus = (next: AdminMailStatus) => {
    setStatus(next);
    setSettings(next.settings ?? initial);
    setPort(String(next.settings?.port ?? initial.port));
    setUsername('');
    setPassword('');
    setAttempt('');
    setCode('');
  };
  useEffect(() => {
    let mounted = true;
    void api.mailSettings().then((next) => { if (mounted) applyStatus(next); })
      .catch((err) => { if (mounted) setError(errorText(err)); });
    return () => { mounted = false; };
  }, [load]);

  const change = <K extends keyof AdminMailSettings>(key: K, value: AdminMailSettings[K]) => {
    setSaved(false);
    setSettings((prev) => ({ ...prev, [key]: value }));
  };
  const act = async (work: () => Promise<void>, describe = errorText) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };
  const draft = { ...settings, port: Number(port) };
  const dirty = !status?.settings || JSON.stringify(status.settings) !== JSON.stringify(draft) || !!username || !!password;
  const savedSettings = status?.settings;
  const newCredentials = !savedSettings?.authenticate || !!username || savedSettings.host !== draft.host ||
    savedSettings.port !== draft.port || savedSettings.security !== draft.security;
  const revision = status?.revision;
  return (
    <section className="stack">
      <h2 className="admin-panel-title">{mail.title}</h2>
      {error && <p className="field-error" role="alert">{error}</p>}
      {error && <button type="button" className="btn btn-text self-start" disabled={busy}
        onClick={() => { setError(null); setSaved(false); setLoad((value) => value + 1); }}>{m.common.reload}</button>}
      {!status && !error && <p role="status">{m.common.loading}</p>}
      {status && !status.canConfigure && <p>{mail.unavailable}</p>}
      {status?.canConfigure && <>
        <form className="stack" onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            applyStatus(await api.saveMailSettings({ ...draft, revision, username, password }));
            setSaved(true);
          });
        }}>
          <Switch label={mail.enabled} checked={settings.enabled} disabled={busy} onChange={(v) => change('enabled', v)} />
          <div className="grid-2">
            <TextField label={mail.host} value={settings.host} onChange={(v) => change('host', v)} required maxLength={253} />
            <TextField label={mail.port} value={port} onChange={(value) => { setSaved(false); setPort(value); }} required type="number" min={1} max={65535} />
            <SelectField<AdminMailSettings['security']> label={mail.security} value={settings.security} onChange={(v) => change('security', v)}
              options={[{ value: 'starttls', label: 'STARTTLS' }, { value: 'tls', label: 'TLS' }, { value: 'none', label: mail.plain }]} />
            <TextField label={mail.from} type="email" value={settings.from} onChange={(v) => change('from', v)} required />
            <TextField label={mail.fromName} value={settings.fromName ?? ''} onChange={(v) => change('fromName', v || null)} maxLength={MAIL.subjectMax} />
          </div>
          <Switch label={mail.authenticate} checked={settings.authenticate} disabled={busy} onChange={(v) => change('authenticate', v)} />
          {settings.authenticate && <div className="grid-2">
            <TextField label={mail.user} value={username} onChange={setUsername} required={!savedSettings?.authenticate} maxLength={256} autoComplete="off" />
            <TextField label={m.login.password} type="password" value={password} onChange={setPassword} maxLength={2048}
              autoComplete="new-password" required={newCredentials} hint={newCredentials ? undefined : mail.passwordHint} />
          </div>}
          <button type="submit" className="btn btn-filled self-start" disabled={busy || !dirty}>{m.common.save}</button>
          {saved && !dirty && <p role="status">{m.common.saved}</p>}
        </form>
        <div role="status" className="stack">
          {!status.settings?.enabled && <p>{mail.disabled}</p>}
          {status.settings && <p>{status.verifiedAt ? mail.verified : mail.needsCode}</p>}
        </div>
        {revision && <form className="admin-toolbar" onSubmit={(event) => {
          event.preventDefault();
          if (dirty) return;
          void act(async () => {
            const test = await api.sendMailCode(revision, to);
            setAttempt(test.attempt);
            setCode('');
          }, (err) => err instanceof ApiError && err.status === 503 ? mail.testFailed : errorText(err));
        }}>
          <TextField label={mail.recipient} type="email" value={to} onChange={setTo} required />
          <button type="submit" className="btn btn-tonal" disabled={busy || dirty}>{mail.test}</button>
        </form>}
        {revision && attempt && <form className="stack" onSubmit={(event) => {
          event.preventDefault();
          if (dirty) return;
          void act(async () => applyStatus(await api.verifyMailCode(revision, attempt, code)),
            (err) => err instanceof ApiError && err.status === 400 ? mail.codeInvalid : errorText(err));
        }}>
          <p role="status">{mail.codeSent}</p>
          <div className="admin-toolbar">
            <TextField label={mail.code} value={code} onChange={setCode} required pattern="[0-9]{6}" inputMode="numeric" autoComplete="one-time-code" maxLength={6} />
            <button type="submit" className="btn btn-tonal" disabled={busy || dirty}>{mail.verify}</button>
          </div>
        </form>}
        {revision && status.settings?.enabled && status.verifiedAt && <SendMessage revision={revision} disabled={dirty || busy} />}
      </>}
    </section>
  );
}

function SendMessage({ revision, disabled }: { revision: string; disabled: boolean }) {
  const { locale } = useI18n();
  const mail = accountMessages(locale).mail;
  const users = useStore((s) => s.admin?.users);
  const [id, setId] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<AdminMailReceipt>();
  const last = useRef<{ id: string; body: string } | null>(null);
  const user = users?.find((candidate) => String(candidate.id) === id);
  const to = user?.profile.email;
  const data = { revision, userId: user?.id, to, subject, message };
  const payload = JSON.stringify(data);
  const current = last.current?.body === payload ? receipt : undefined;
  const outstanding = current?.state === 'pending' || current?.state === 'sending';
  const retry = current?.state === 'failed' || current?.state === 'disabled';

  const send = async () => {
    if (busy || disabled || !user || !to) return;
    const request = !retry && last.current?.body === payload ? last.current : { id: newOpId(), body: payload };
    last.current = request;
    setBusy(true);
    setError(null);
    setReceipt(undefined);
    try {
      setReceipt(await api.sendAdminMessage({ id: request.id, revision, userId: user.id, to, subject, message }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!outstanding || !last.current) return;
    const request = last.current;
    const timer = window.setTimeout(() => {
      void api.adminMessageReceipt(request.id).then((next) => {
        if (last.current === request) setReceipt(next);
      }).catch((err) => { if (last.current === request) setError(errorText(err)); });
    }, 1_000);
    return () => window.clearTimeout(timer);
  }, [outstanding, receipt]);

  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <h3>{mail.message}</h3>
      <fieldset className="stack" disabled={busy || outstanding}>
        <SelectField label={mail.recipient} value={id} onChange={setId} options={[
          { value: '', label: '—', disabled: true },
          ...(users ?? []).flatMap((candidate) => candidate.profile.email ? [{ value: String(candidate.id), label: `${candidate.username} · ${candidate.profile.email}` }] : []),
        ]} />
        <TextField label={mail.subject} value={subject} onChange={setSubject} required maxLength={MAIL.subjectMax} />
        <TextArea label={mail.body} value={message} onChange={setMessage} required maxLength={10_000} rows={5} />
      </fieldset>
      {error && <p className="field-error" role="alert">{error}</p>}
      {current && <p role="status">{mail.delivery[current.state]}</p>}
      <button type="submit" className="btn btn-filled self-start" disabled={disabled || busy || (!!current && !retry) || !to || !subject.trim() || !message.trim()}>{mail.send}</button>
      {current && outstanding && error && <button type="button" className="btn btn-text self-start" onClick={() => { setError(null); setReceipt({ ...current }); }}>{mail.refresh}</button>}
    </form>
  );
}
