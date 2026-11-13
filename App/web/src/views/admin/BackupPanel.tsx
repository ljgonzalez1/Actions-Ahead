import { v8Messages } from '@plan/i18n';
import type { DatabaseBackupStatus } from '@plan/core';
import { useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
import { changeFailed, confirmAction } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';

export function BackupPanel() {
  const { locale, m, fmt } = useI18n();
  const copy = v8Messages(locale).backup;
  const [status, setStatus] = useState<DatabaseBackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    const load = () => void api.backupStatus().then((value) => { if (active) setStatus(value); }).catch(() => undefined);
    load();
    const timer = window.setInterval(load, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  const verbs = { disable: copy.disable, enable: copy.enable, reclone: copy.reclone };
  const perform = (action: keyof typeof verbs) => {
    if (!status || status.state === 'unconfigured') return;
    const { target, generation } = status;
    confirmAction({
      title: verbs[action],
      message: action === 'disable' ? copy.pause(target) : copy.replace(target),
      confirm: verbs[action],
      danger: true,
      onConfirm: async () => {
        setBusy(true);
        try { setStatus(await api.changeBackup(action, target, generation)); }
        catch (error) { changeFailed(error, m.sync.saveFailed); }
        finally { setBusy(false); }
      },
    });
  };
  return (
    <section className="admin-panel stack" aria-labelledby="admin-backup-title">
      <h2 id="admin-backup-title" className="admin-panel-title">{copy.title}</h2>
      <p role="status">{status ? copy[status.state] : m.common.loading}</p>
      {status && status.state !== 'unconfigured' && (
        <>
          <p className="small">{status.target} · #{status.checkpoint} · {fmt.number(status.pending)} {copy.pending}</p>
          {status.lastSuccess && <p className="small">{fmt.dateTime(new Date(status.lastSuccess))}</p>}
          {status.failure && <p className="callout callout-warn">{status.failure.reason} · #{status.failure.batch ?? '–'}{status.failure.since && ` · ${fmt.dateTime(new Date(status.failure.since))}`}</p>}
          <div className="row-wrap">
            {status.state === 'disabled'
              ? <button type="button" className="btn btn-filled" disabled={busy} onClick={() => perform('enable')}>{verbs.enable}</button>
              : <>
                  <button type="button" className="btn btn-outline" disabled={busy} onClick={() => perform('disable')}>{verbs.disable}</button>
                  <button type="button" className="btn btn-outline" disabled={busy} onClick={() => perform('reclone')}>{verbs.reclone}</button>
                </>}
          </div>
        </>
      )}
    </section>
  );
}
