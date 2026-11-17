import { ADMIN_UI, AUDIT_LOG } from '@plan/config';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { loadAudit } from '../../app/admin.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { activityLabel } from '../../lib/activity.ts';
import { dayTime } from '../../lib/format.ts';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';

/**
 * Activity log (REQ_LOG_ROLLING): the actions of the administration and the latest ones of every
 * account, together, newest first (text only). Long lists are drawn in pages so the screen stays light.
 */
export function LogPanel() {
  const { m } = useI18n();
  const entries = useStore((s) => s.admin?.audit ?? null);
  const keep = useStore((s) => s.admin?.auditKeep ?? null);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState<number>(ADMIN_UI.pageRows);
  const [loading, setLoading] = useState(false);
  const q = useDeferredValue(query.trim().toLowerCase());

  const refresh = async () => {
    setLoading(true);
    await loadAudit();
    setLoading(false);
  };
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => setShown(ADMIN_UI.pageRows), [q]);

  const list = useMemo(() => {
    if (!entries) return [];
    if (!q) return entries;
    return entries.filter((e) => [e.username ?? '', e.action, activityLabel(m, e.action), e.detail, e.ip ?? ''].join(' ').toLowerCase().includes(q));
  }, [entries, q, m]);

  return (
    <section className="admin-panel stack" aria-labelledby="admin-log-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-log-title" className="admin-panel-title">
            {m.accounts.views.log}
          </h2>
          <p className="muted small">{m.accounts.logHint({ admin: keep?.adminKeep ?? AUDIT_LOG.adminKeep, perUser: keep?.adminPerUser ?? AUDIT_LOG.adminPerUser })}</p>
        </div>
        <IconButton icon="refresh" label={m.common.reload} onClick={() => void refresh()} disabled={loading} />
      </div>
      <TextField label={m.common.search} type="search" value={query} onChange={setQuery} icon="search" spellCheck={false} />
      {!entries ? (
        <p className="admin-empty" role="status">
          <Busy /> {m.common.loading}
        </p>
      ) : !list.length ? (
        <p className="admin-empty">{entries.length ? m.admin.noMatches : m.settings.noHistory}</p>
      ) : (
        <>
          <p className="muted small" aria-live="polite">
            {m.accounts.entries({ n: list.length })}
          </p>
          <ol className="log-list">
            {list.slice(0, shown).map((e) => (
              <li key={e.id} className={`log-row ${e.action.startsWith('admin-') ? 'is-admin' : ''}`}>
                <time className="log-time" dateTime={e.at}>
                  {dayTime(e.at)}
                </time>
                <span className="log-user">
                  <Icon name="person" />
                  {e.username ?? '—'}
                </span>
                <span className="log-action">{activityLabel(m, e.action)}</span>
                {e.detail && <span className="log-detail">{e.detail}</span>}
                {e.ip && (
                  <span className="log-ip">
                    <Icon name="network" />
                    {e.ip}
                  </span>
                )}
              </li>
            ))}
          </ol>
          {shown < list.length && (
            <button type="button" className="btn btn-tonal self-center" onClick={() => setShown((n) => n + ADMIN_UI.pageRows)}>
              <Icon name="expandMore" />
              {m.accounts.showMore({ n: Math.min(ADMIN_UI.pageRows, list.length - shown) })}
            </button>
          )}
        </>
      )}
    </section>
  );
}
