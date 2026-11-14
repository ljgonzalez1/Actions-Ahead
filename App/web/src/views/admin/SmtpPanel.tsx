import { useEffect, useRef, useState } from 'react';
import type { AdminUser } from '@plan/core';
import { api } from '../../app/api.ts';
import type { SmtpDraft, SmtpStatus } from '../../app/smtpTypes.ts';
import { confirmAction, errorText } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { smtpLabels } from '../../lib/smtpLabels.ts';

const initial = (): SmtpDraft => ({ version: 0, enabled: false, host: '', port: 587, security: 'starttls', authentication: false, username: '', password: '', from: '', fromName: '' });
const draftOf = (s: SmtpStatus): SmtpDraft => ({ version: s.version, enabled: s.enabled, host: s.host, port: s.port, security: s.security, authentication: s.authentication, username: '', password: '', from: s.from, fromName: s.fromName });

/** Administrator-only SMTP settings, recipient challenge and idempotent messages. No secrets are read back. */
export function SmtpPanel() {
  const { locale } = useI18n();
  const l = smtpLabels(locale);
  const [status, setStatus] = useState<SmtpStatus | null>(null);
  const [draft, setDraft] = useState<SmtpDraft>(initial);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [recipient, setRecipient] = useState('');
  const [code, setCode] = useState('');
  const [userId, setUserId] = useState(0);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const chosen = users.find((u) => u.id === userId);
  const set = <K extends keyof SmtpDraft>(field: K, value: SmtpDraft[K]) => setDraft((old) => ({ ...old, [field]: value }));
  const refresh = async () => {
    const [s, u] = await Promise.all([api.smtpStatus(), api.users()]);
    setStatus(s.smtp); setDraft(draftOf(s.smtp)); setUsers(u.users); setError('');
  };
  useEffect(() => { void refresh().catch((cause: unknown) => setError(errorText(cause))); }, []);

  const guard = async (work: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await work(); } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  };
  const save = () => guard(async () => {
    const { smtp } = await api.smtpSave(draft);
    setStatus(smtp); setDraft(draftOf(smtp)); setCode(''); setResult(l.saved);
  });
  const test = () => guard(async () => {
    const response = await api.smtpRequestTest(recipient.trim());
    setCode(''); setResult(`${l.codeSent} ${recipient}. ${l.expires}: ${response.expiresAt}.`);
    setStatus((await api.smtpStatus()).smtp);
  });
  const verify = () => guard(async () => {
    const { smtp } = await api.smtpVerify(code, status?.version ?? -1);
    setStatus(smtp); setCode(''); setResult(l.verifiedMessage);
  });
  const resetMessage = () => { key.current = null; setResult(''); };
  const send = () => {
    if (!chosen?.profile.email || !subject.trim() || !message.trim()) return;
    const id = key.current ?? crypto.randomUUID();
    key.current = id;
    confirmAction({
      title: l.confirmTitle,
      message: `${l.recipient}: ${chosen.username} <${chosen.profile.email}>\n${l.subject}: ${subject}\n\n${message}`,
      confirm: l.confirm,
      onConfirm: async () => {
        await guard(async () => {
          const response = await api.smtpSend({ requestId: id, userId, recipientEmail: chosen.profile.email!, subject, text: message });
          setResult(response.status === 'sent' ? l.sent : `${l.outcome}: ${response.status}. ${l.unknown}`);
        });
      },
    });
  };

  return <section className="admin-panel stack" aria-labelledby="smtp-title">
    <h2 id="smtp-title" className="admin-panel-title">{l.title}</h2>
    <p className="muted small">{l.intro}</p>
    {error && <p role="alert" className="callout callout-error">{error}</p>}
    {!status?.keyConfigured && <p role="alert" className="callout callout-error">{l.keyMissing}</p>}
    <div className="card stack">
      <h3>{l.server}</h3>
      <p aria-live="polite">{l.state}: <strong>{status?.enabled ? (status.verified ? l.verified : l.unverified) : l.disabled}</strong> · {l.revision} {status?.version ?? 0}</p>
      <label><input type="checkbox" checked={draft.enabled} onChange={(e) => set('enabled', e.target.checked)} /> {l.enable}</label>
      <label>{l.host} <input value={draft.host} onChange={(e) => set('host', e.target.value)} required maxLength={253} placeholder="mail.smtp2go.com" autoComplete="off" /></label>
      <label>{l.port} <input type="number" min="1" max="65535" value={draft.port} onChange={(e) => set('port', Number(e.target.value))} /></label>
      <label>{l.security} <select value={draft.security} onChange={(e) => set('security', e.target.value as SmtpDraft['security'])}>
        <option value="starttls">{l.starttls}</option><option value="tls">{l.tls}</option><option value="none">{l.none}</option>
      </select></label>
      <label><input type="checkbox" checked={draft.authentication} onChange={(e) => set('authentication', e.target.checked)} /> {l.auth}</label>
      {draft.authentication && <>
        <p className="muted small">{l.existing}: {status?.hasCredentials ? l.yes : l.no}. {l.keep}</p>
        <label>{l.username} <input autoComplete="off" value={draft.username} onChange={(e) => set('username', e.target.value)} maxLength={255} /></label>
        <label>{l.password} <input type="password" autoComplete="new-password" value={draft.password} onChange={(e) => set('password', e.target.value)} maxLength={1024} /></label>
      </>}
      <label>{l.from} <input type="email" value={draft.from} onChange={(e) => set('from', e.target.value)} placeholder="noreply@example.com" /></label>
      <label>{l.fromName} <input value={draft.fromName} onChange={(e) => set('fromName', e.target.value)} maxLength={120} /></label>
      <button type="button" className="btn btn-filled" disabled={busy || !status?.keyConfigured} onClick={() => void save()}>{l.save}</button>
    </div>
    <div className="card stack">
      <h3>{l.testTitle}</h3>
      <p className="muted small">{l.testIntro}</p>
      <label>{l.testTo} <input type="email" value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="admin@example.com" /></label>
      <button type="button" className="btn btn-tonal" disabled={busy || !status?.keyConfigured || !status?.version || !recipient.includes('@')} onClick={() => void test()}>{l.sendCode}</button>
      {status?.challengeExpiresAt && <p className="muted small">{l.codeSent} {status.testRecipient} · {l.expires}: {status.challengeExpiresAt} · {l.attempts}: {status.attemptsRemaining}</p>}
      <label>{l.code} <input type="text" inputMode="numeric" pattern="[0-9]{8}" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} /></label>
      <button type="button" className="btn btn-filled" disabled={busy || !/^\d{8}$/.test(code)} onClick={() => void verify()}>{l.verify}</button>
    </div>
    <div className="card stack">
      <h3>{l.messageTitle}</h3>
      <label>{l.recipient} <select value={userId} onChange={(e) => { setUserId(Number(e.target.value)); resetMessage(); }}>
        <option value="0">{l.choose}</option>
        {users.filter((u) => u.role === 'user' && u.status === 'active' && !!u.profile.email).map((u) => <option key={u.id} value={u.id}>{u.username} — {u.profile.email}</option>)}
      </select></label>
      <label>{l.subject} <input maxLength={200} value={subject} onChange={(e) => { setSubject(e.target.value); resetMessage(); }} /></label>
      <label>{l.message} <textarea rows={7} maxLength={20000} value={message} onChange={(e) => { setMessage(e.target.value); resetMessage(); }} /></label>
      {chosen?.profile.email && <div className="stack" aria-label={l.preview}>
        <h4>{l.preview}</h4><p>{l.to}: <strong>{chosen.username} &lt;{chosen.profile.email}&gt;</strong></p><p>{l.from}: {status?.from}</p>
        <p>{l.subject}: {subject}</p><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message}</pre>
      </div>}
      <button type="button" className="btn btn-filled" disabled={busy || !status?.verified || !chosen?.profile.email || !subject.trim() || !message.trim()} onClick={send}>{l.send}</button>
      <p className="muted small">{l.idempotency}</p>
    </div>
    {result && <p role="status" aria-live="polite">{result}</p>}
    <button type="button" className="btn btn-text" disabled={busy} onClick={() => void guard(refresh)}>{l.reload}</button>
  </section>;
}
