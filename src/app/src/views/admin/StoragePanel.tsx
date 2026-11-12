import { SECOND_MS } from '@plan/config';
import type { StorageDeletionEntry, StorageObjectState, StoragePurgePreview, StoragePurgeResult, StorageSummary } from '@plan/core';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../../app/api.ts';
import { servicesApi } from '../../app/servicesApi.ts';
import { confirmAction, errorText, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { dayTime } from '../../lib/format.ts';
import { previewExpired, purgeGroups, retryableDeletions } from '../../lib/servicesForms.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy, Lottie } from '../ui/Lottie.tsx';
import '../../styles/services.css';

/**
 * The file storage (AP2_S3_CONFIG, AP2_S3_REFERENCIAS, AP2_S3_RECORTAR): which store is used and
 * what it protects by itself, the catalog of objects by state, and the purge of what nothing uses.
 * A purge is first a check that lists the candidates; confirming deletes exactly those, each one
 * checked again by the server right before (an upload, a new profile picture or a restore in
 * between keeps it). Every deletion is logged; the ones that failed can be tried again.
 */

const STATES: readonly StorageObjectState[] = ['available', 'pending', 'review', 'deleting'];
const DELETION_TAGS: Record<StorageDeletionEntry['status'], string> = { deleted: 'tag-active', pending: 'tag-pending', skipped: 'tag-frozen', failed: 'tag-pending' };

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function DeletionList({ entries }: { entries: StorageDeletionEntry[] }) {
  const { m } = useI18n();
  const l = m.areas.admin.storage.log;
  if (!entries.length) return <p className="admin-empty">{l.empty}</p>;
  return (
    <ul className="svc-list">
      {entries.map((e) => (
        <li key={e.id} className="svc-row">
          <div className="svc-row-main">
            <p className="svc-key">{e.key}</p>
            <p className="small muted">
              {e.reason} · {dayTime(e.doneAt ?? e.createdAt)}
              {e.attempts > 1 ? ` · ${l.attempts({ n: e.attempts })}` : ''}
            </p>
            {e.detail && <p className="small field-hint">{e.detail}</p>}
          </div>
          <span className={`tag tag-status ${DELETION_TAGS[e.status]}`}>{l.status[e.status]}</span>
        </li>
      ))}
    </ul>
  );
}

export function StoragePanel() {
  const { m, fmt } = useI18n();
  const t = m.areas.admin.storage;
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<StoragePurgePreview | null>(null);
  const [result, setResult] = useState<StoragePurgeResult | null>(null);
  const [log, setLog] = useState<StorageDeletionEntry[] | null>(null);
  const [busy, setBusy] = useState<'check' | 'purge' | 'reconcile' | 'retry' | null>(null);
  const [reconciled, setReconciled] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const [s, d] = await Promise.all([servicesApi.storage(), servicesApi.deletions()]);
      setSummary(s);
      setLog(d.entries);
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  // The confirmation of a check expires: the button turns into «check again» in time
  useEffect(() => {
    if (!preview) return;
    const id = window.setInterval(() => setNow(Date.now()), 15 * SECOND_MS);
    return () => clearInterval(id);
  }, [preview]);

  const check = async () => {
    setBusy('check');
    setResult(null);
    try {
      setPreview(await servicesApi.purgePreview());
      setNow(Date.now());
    } catch (e) {
      showSnack(errorText(e), undefined, 'error');
    } finally {
      setBusy(null);
    }
  };

  const purge = () => {
    if (!preview) return;
    confirmAction({
      title: t.confirmTitle({ n: preview.total }),
      message: t.confirmHint,
      confirm: t.delete({ n: preview.total }),
      danger: true,
      onConfirm: async () => {
        setBusy('purge');
        try {
          const r = await servicesApi.purge(preview.token);
          setResult(r);
          setPreview(null);
          showSnack([t.deleted({ n: r.deleted }), r.skipped ? t.skipped({ n: r.skipped }) : '', r.failed ? t.failed({ n: r.failed }) : ''].filter(Boolean).join(' · '));
        } catch (e) {
          if (e instanceof ApiError && e.code === 'purge-token') setPreview(null);
          showSnack(errorText(e), undefined, 'error');
        } finally {
          setBusy(null);
          await load();
        }
      },
    });
  };

  const reconcile = async () => {
    setBusy('reconcile');
    try {
      const r = await servicesApi.reconcile();
      const parts = [
        r.incompleteRemoved ? t.reconciledRemoved({ n: r.incompleteRemoved }) : '',
        r.incompleteKept ? t.reconciledKept({ n: r.incompleteKept }) : '',
        r.orphansMarked ? t.reconciledOrphans({ n: r.orphansMarked }) : '',
        r.repaired ? t.reconciledRepaired({ n: r.repaired }) : '',
      ].filter(Boolean);
      setReconciled(parts.length ? parts.join(' · ') : t.reconciledNone);
    } catch (e) {
      showSnack(errorText(e), undefined, 'error');
    } finally {
      setBusy(null);
      await load();
    }
  };

  const retry = async () => {
    setBusy('retry');
    try {
      const r = await servicesApi.retryDeletions();
      setResult(r);
      showSnack(r.entries.length ? [t.deleted({ n: r.deleted }), r.failed ? t.failed({ n: r.failed }) : ''].filter(Boolean).join(' · ') : t.log.nothingToRetry);
    } catch (e) {
      showSnack(errorText(e), undefined, 'error');
    } finally {
      setBusy(null);
      await load();
    }
  };

  const working = busy !== null;
  const expired = preview ? previewExpired(preview, now) : false;
  const groups = preview ? purgeGroups(preview) : [];

  return (
    <section className="admin-panel stack" aria-labelledby="admin-storage-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-storage-title" className="admin-panel-title">
            {t.title}
          </h2>
          <p className="muted small">{t.hint}</p>
        </div>
      </div>

      {loadError && (
        <div className="callout callout-error" role="alert">
          <Icon name="error" />
          <span>
            {t.loadFailed} {loadError}
          </span>
          <button type="button" className="btn btn-text btn-sm" onClick={() => void load()}>
            {m.common.retry}
          </button>
        </div>
      )}
      {!summary && !loadError && <Busy />}

      {summary && (
        <div className="card stack">
          <h3 className="form-section-title">
            <Icon name="cloud" />
            {t.store}
          </h3>
          <dl className="account-meta">
            <Meta label={t.store}>{t.kinds[summary.store.kind]}</Meta>
            {summary.store.endpoint && <Meta label={t.endpoint}>{summary.store.endpoint}</Meta>}
            {summary.store.bucket && <Meta label={t.bucket}>{summary.store.bucket}</Meta>}
            {summary.store.prefix && <Meta label={t.prefix}>{summary.store.prefix}</Meta>}
            {summary.store.pathStyle !== null && <Meta label={t.addressing}>{summary.store.pathStyle ? t.pathStyle : t.virtualStyle}</Meta>}
          </dl>
          <p className="field-label">{t.protections}</p>
          <ul className="bullet-list small">
            <li>
              {t.conditionalWrite}: {summary.capabilities.conditionalWrite ? t.supported : t.unsupported}
            </li>
            <li>
              {t.conditionalDelete}: {summary.capabilities.conditionalDelete ? t.supported : t.unsupported}
            </li>
          </ul>
          <dl className="account-meta">
            {STATES.map((s) => (
              <Meta key={s} label={t.states[s]}>
                {fmt.number(summary.states[s].count)} · {fmt.bytes(summary.states[s].bytes)}
              </Meta>
            ))}
          </dl>
          {(summary.deletions.pending > 0 || summary.deletions.failed > 0) && (
            <p className="callout callout-warn" role="status">
              <Icon name="warning" />
              {[summary.deletions.pending ? t.pendingDeletions({ n: summary.deletions.pending }) : '', summary.deletions.failed ? t.failedDeletions({ n: summary.deletions.failed }) : ''].filter(Boolean).join(' · ')}
            </p>
          )}
          <p className="small muted">{summary.reconciledAt ? t.reconciledAt({ when: dayTime(summary.reconciledAt) }) : t.notReconciled}</p>
          <div className="row-wrap">
            <button type="button" className="btn btn-tonal" onClick={() => void reconcile()} disabled={working}>
              {busy === 'reconcile' ? <Busy /> : <Icon name="refresh" />}
              {busy === 'reconcile' ? t.reconciling : t.reconcile}
            </button>
          </div>
          {reconciled && (
            <p className="callout callout-info" role="status">
              <Icon name="info" />
              {reconciled}
            </p>
          )}
        </div>
      )}

      <div className="card stack">
        <div className="row-wrap">
          <button type="button" className="btn btn-filled" onClick={() => void check()} disabled={working}>
            {busy === 'check' ? <Busy /> : <Icon name="search" />}
            {busy === 'check' ? t.checking : preview || result ? t.checkAgain : t.check}
          </button>
        </div>
        {preview && expired && (
          <p className="callout callout-warn" role="status">
            <Icon name="schedule" />
            {t.expired}
          </p>
        )}
        {preview && !expired && (
          <div className="stack" aria-live="polite">
            {preview.total === 0 ? (
              <div className="empty-state">
                <Lottie name="done" size={5} />
                <p>{t.nothing}</p>
              </div>
            ) : (
              <>
                <p className="text-strong">{t.found({ n: preview.total, size: fmt.bytes(preview.bytes) })}</p>
                <ul className="bullet-list small">
                  {groups.map((g) => (
                    <li key={g.reason}>
                      {t.reasons[g.reason]}: {fmt.number(g.count)} · {fmt.bytes(g.bytes)}
                    </li>
                  ))}
                </ul>
                <ul className="svc-list">
                  {preview.candidates.map((c) => (
                    <li key={c.ref} className="svc-row">
                      <div className="svc-row-main">
                        <p className="svc-key">{c.key}</p>
                        <p className="small muted">
                          {t.objectKinds[c.kind]} · {t.reasons[c.reason]} · {t.owner}: {c.owner ?? t.ownerUnknown} · {t.since} {dayTime(c.since)}
                        </p>
                      </div>
                      <span className="small">{fmt.bytes(c.sizeBytes)}</span>
                    </li>
                  ))}
                </ul>
                {preview.truncated && <p className="small muted">{t.truncated({ n: preview.candidates.length, total: preview.total })}</p>}
              </>
            )}
            {preview.retained > 0 && <p className="small muted">{t.retained({ n: preview.retained })}</p>}
            {preview.total > 0 && (
              <div className="row-wrap">
                <button type="button" className="btn btn-danger" onClick={purge} disabled={working}>
                  {busy === 'purge' ? <Busy /> : <Icon name="broom" />}
                  {t.delete({ n: preview.total })}
                </button>
                <button type="button" className="btn btn-text" onClick={() => setPreview(null)} disabled={working}>
                  {m.common.cancel}
                </button>
              </div>
            )}
          </div>
        )}
        {result && (
          <div className="stack" aria-live="polite">
            <p className="text-strong">{[t.deleted({ n: result.deleted }), t.skipped({ n: result.skipped }), t.failed({ n: result.failed })].join(' · ')}</p>
            {result.entries.length > 0 && (
              <>
                <p className="field-label">{t.results}</p>
                <DeletionList entries={result.entries} />
              </>
            )}
          </div>
        )}
      </div>

      <section className="card stack" aria-labelledby="storage-log-title">
        <div className="admin-panel-head">
          <h3 id="storage-log-title" className="form-section-title min-w-0">
            <Icon name="history" />
            {t.log.title}
          </h3>
          <button type="button" className="btn btn-text btn-sm" onClick={() => void load()} disabled={working}>
            <Icon name="refresh" />
            {t.log.refresh}
          </button>
        </div>
        {log === null ? <Busy /> : <DeletionList entries={log} />}
        {((summary && summary.deletions.pending + summary.deletions.failed > 0) || (log && retryableDeletions(log) > 0)) && (
          <div className="row-wrap">
            <button type="button" className="btn btn-tonal" onClick={() => void retry()} disabled={working}>
              {busy === 'retry' ? <Busy /> : <Icon name="refresh" />}
              {busy === 'retry' ? t.log.retrying : t.log.retry}
            </button>
          </div>
        )}
      </section>
    </section>
  );
}
