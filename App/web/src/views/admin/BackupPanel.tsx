import { v8Messages } from '@plan/i18n';
import type { DatabaseBackupStatus } from '@plan/core';
import { useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
import { confirmAction, errorText } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';

type Status = Awaited<ReturnType<typeof api.backupStatus>>['backup'];

/** The worker owns the subscriber; this panel only reads status and requests state transitions. */
export function BackupPanel() {
  const { m } = useI18n();
  const [status, setStatus] = useState<Status | null>(null);
  const [emailVerified, setEmailVerified] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const response = await api.backupStatus();
      setStatus(response.backup);
      setEmailVerified(response.emailVerified);
      setError(null);
    } catch (cause) { setError(errorText(cause)); }
  };
  useEffect(() => { void refresh(); }, []);
  const change = (enabled: boolean) => confirmAction({
    title: enabled ? 'Reactivate PostgreSQL backup' : 'Disable PostgreSQL backup',
    message: enabled ? 'Reactivation reclones the separate backup database; confirm its destination and previous recovery copy before proceeding.' : 'No changes will be copied while disabled, and restoration will be unavailable.',
    confirm: enabled ? 'Reactivate' : 'Disable',
    danger: true,
    onConfirm: async () => {
      setBusy(true);
      try {
        setStatus((await api.backupToggle(enabled, status?.generation ?? 0)).backup);
        setError(null);
      } catch (cause) { setError(errorText(cause)); }
      finally { setBusy(false); }
    },
  });

  const requestCode = async () => {
    setBusy(true);
    try { await api.backupMailRequest(); setError(null); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  };
  const verifyCode = async () => {
    setBusy(true);
    try { await api.backupMailConfirm(code); setEmailVerified(true); setCode(''); setError(null); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  };

  return <section className="admin-panel stack" aria-labelledby="backup-status-title">
    <h2 className="admin-panel-title" id="backup-status-title">PostgreSQL backup</h2>
    <p className="muted small">Separate database · committed transactions · incremental logical replication</p>
    {error && <p role="alert">{error}</p>}
    <div className="card stack">
      <p>Administrator backup alerts (6-hour intervals): <strong>{emailVerified ? 'verified' : 'not verified'}</strong></p>
      {!emailVerified && <div className="row-wrap">
        <button type="button" className="btn btn-text" onClick={() => void requestCode()} disabled={busy}>Email verification code</button>
        <label htmlFor="backup-verification-code">Code</label>
        <input id="backup-verification-code" inputMode="numeric" pattern="[0-9]{8}" value={code} onChange={(event) => setCode(event.target.value)} maxLength={8} />
        <button type="button" className="btn btn-filled" onClick={() => void verifyCode()} disabled={busy || !/^[0-9]{8}$/.test(code)}>Verify</button>
      </div>}
    </div>
    {status && <div className="card stack" aria-live="polite">
      <p>State: <strong>{status.state}</strong> {status.configured ? `(generation ${status.generation})` : '(not configured)'}</p>
      <p>Last verified replication: {status.lastSuccessAt ?? 'Not yet available'}</p>
      {status.stalledSince && <p role="alert">Stalled since: {status.stalledSince}</p>}
      {status.errorCode && <p role="alert">Error code: {status.errorCode}</p>}
      {status.pendingBytes !== null && <p>WAL pending: {status.pendingBytes} bytes</p>}
      <div className="row-wrap">
        <button type="button" className="btn btn-text" onClick={() => void refresh()} disabled={busy}>{m.common.reload}</button>
        {status.configured && <button type="button" className="btn btn-filled" disabled={busy} onClick={() => change(!status.enabled)}>{status.enabled ? 'Disable backup' : 'Reactivate and reclone'}</button>}
      </div>
    </div>}
  </section>;
}
