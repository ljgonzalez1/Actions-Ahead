import type { NetworkSettingsSaveRequest, NetworkSettingsView } from '@plan/core';
import { useCallback, useEffect, useState } from 'react';
import { servicesApi } from '../../app/servicesApi.ts';
import { errorText, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { dayTime } from '../../lib/format.ts';
import { TextArea } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import '../../styles/services.css';

/**
 * The network settings of the administration (REQ_NETWORK_PANEL): the allowed addresses (ALLOWED_HOSTS),
 * the addresses of the API in the order the app tries them (PUBLIC_API_URL, REQ_API_CHAIN) and the
 * origins that may call the API (CORS_ORIGINS). A list saved here replaces the one of .env until
 * «Use the value of .env» restores it. The path of the API is only shown: it changes in .env alone.
 */

type ListKey = 'allowedHosts' | 'apiAddresses' | 'corsOrigins';
const LISTS: readonly ListKey[] = ['allowedHosts', 'apiAddresses', 'corsOrigins'];
const EMPTY: Record<ListKey, string> = { allowedHosts: '', apiAddresses: '', corsOrigins: '' };
const NO_RESTORE: Record<ListKey, boolean> = { allowedHosts: false, apiAddresses: false, corsOrigins: false };

/** The entries of a text: one per line (commas also separate them) */
const entriesOf = (text: string): string[] => [...new Set(text.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean))];

export function NetworkPanel() {
  const { m } = useI18n();
  const t = m.areas.admin.network;
  const [view, setView] = useState<NetworkSettingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<ListKey, string>>(EMPTY);
  const [restore, setRestore] = useState<Record<ListKey, boolean>>(NO_RESTORE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = (v: NetworkSettingsView) => {
    setView(v);
    setDrafts({ allowedHosts: v.allowedHosts.effective.join('\n'), apiAddresses: v.apiAddresses.effective.join('\n'), corsOrigins: v.corsOrigins.effective.join('\n') });
    setRestore(NO_RESTORE);
  };

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      apply(await servicesApi.network());
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!view)
    return (
      <section className="admin-panel stack" aria-labelledby="admin-network-title">
        <h2 id="admin-network-title" className="admin-panel-title">
          {t.title}
        </h2>
        {loadError ? (
          <div className="callout callout-error" role="alert">
            <Icon name="error" />
            <span>
              {t.loadFailed} {loadError}
            </span>
            <button type="button" className="btn btn-text btn-sm" onClick={() => void load()}>
              {m.common.retry}
            </button>
          </div>
        ) : (
          <p className="admin-empty" role="status">
            <Busy /> {m.common.loading}
          </p>
        )}
      </section>
    );

  const changed = (k: ListKey): boolean => restore[k] || entriesOf(drafts[k]).join('\n') !== view[k].effective.join('\n');
  const dirty = LISTS.some(changed);

  const save = async () => {
    const body: NetworkSettingsSaveRequest = {};
    for (const k of LISTS) {
      if (restore[k]) body[k] = null;
      else if (changed(k)) {
        const items = entriesOf(drafts[k]);
        if (!items.length) {
          setError(`${t[k]}: ${t.empty}`);
          return;
        }
        body[k] = items;
      }
    }
    if (!Object.keys(body).length) return;
    setBusy(true);
    setError(null);
    try {
      apply(await servicesApi.saveNetwork(body));
      showSnack(t.saved);
    } catch (e) {
      // What was typed stays in the form
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const hints: Record<ListKey, string> = { allowedHosts: t.allowedHostsHint, apiAddresses: t.apiAddressesHint, corsOrigins: t.corsOriginsHint };

  return (
    <section className="admin-panel stack" aria-labelledby="admin-network-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-network-title" className="admin-panel-title">
            {t.title}
          </h2>
          <p className="muted small">{t.hint}</p>
        </div>
      </div>
      <p className="callout callout-info" role="status">
        <Icon name="info" />
        {t.currentHost({ host: view.currentHost })}
      </p>
      <form
        className="card stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {LISTS.map((k) => {
          const list = view[k];
          const custom = restore[k] ? false : list.custom !== null;
          return (
            <div key={k} className="stack">
              <div className="admin-panel-head">
                <h3 className="form-section-title min-w-0">{t[k]}</h3>
                <span className={`tag tag-status ${custom ? 'tag-pending' : 'tag-active'}`}>{custom ? t.custom : t.fromEnv}</span>
              </div>
              <TextArea label={t[k]} hint={hints[k]} value={drafts[k]} onChange={(v) => setDrafts((d) => ({ ...d, [k]: v }))} rows={Math.min(10, Math.max(3, drafts[k].split('\n').length + 1))} spellCheck={false} autoCapitalize="off" />
              {custom && (
                <div className="row-wrap">
                  <p className="field-hint min-w-0">{t.envValue({ value: list.env.join(', ') })}</p>
                  <button
                    type="button"
                    className="btn btn-text btn-sm"
                    onClick={() => {
                      setRestore((r) => ({ ...r, [k]: true }));
                      setDrafts((d) => ({ ...d, [k]: list.env.join('\n') }));
                    }}
                    disabled={busy}
                  >
                    <Icon name="undo" />
                    {t.restore}
                  </button>
                </div>
              )}
            </div>
          );
        })}
        <div className="stack">
          <h3 className="form-section-title">{t.path}</h3>
          <p>
            <code>{view.apiBasePath}</code>
          </p>
          <p className="field-hint">{t.pathHint}</p>
        </div>
        {view.updatedAt && view.updatedBy && <p className="small muted">{t.updated({ when: dayTime(view.updatedAt), by: view.updatedBy })}</p>}
        {error && (
          <p className="callout callout-error" role="alert">
            <Icon name="error" />
            {error}
          </p>
        )}
        <div className="row-wrap">
          <button type="submit" className="btn btn-filled" disabled={busy || !dirty}>
            {busy ? <Busy /> : <Icon name="check" />}
            {busy ? t.saving : t.save}
          </button>
        </div>
      </form>
    </section>
  );
}
