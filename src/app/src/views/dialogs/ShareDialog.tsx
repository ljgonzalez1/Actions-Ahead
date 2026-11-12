import { SHARES } from '@plan/config';
import type { ShareInfo } from '@plan/core';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
import { flowsApi } from '../../app/flowsApi.ts';
import { countShares, filterShares, replaceShare, SHARE_FILTERS, shareStatusOf, type ShareFilter } from '../../app/sharesList.ts';
import { useHoldLeave } from '../../app/leave.ts';
import { shareLink } from '../../app/share.ts';
import { useStore } from '../../app/store.ts';
import { closeDialog, errorInfo, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { copyText } from '../../lib/files.ts';
import { isIconName } from '../../lib/icons.ts';
import { cleanLine } from '../../lib/sanitize.ts';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { errorSentence } from './errorSentence.ts';

/**
 * Shared links (APP_COMPARTIR, APP_REVOCAR): the tabs to show are chosen one by one (or the whole
 * plan); the link may expire; it can be blocked at once. Whoever has it sees those tabs and their
 * progress, read only — nothing of the other tabs, not even what the shared lines depend on.
 */
export function ShareDialog({ tab }: { tab: string | null }) {
  const { m, fmt } = useI18n();
  const s = m.shareDialog;
  const h = m.areas.flows.shares;
  const tabs = useStore((st) => st.tabs);
  const [list, setList] = useState<ShareInfo[] | null>(null);
  const [chosen, setChosen] = useState<string[]>(tab ? [tab] : []);
  const [label, setLabel] = useState('');
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<ShareInfo | null>(null);
  // Problems are said here (an error dialog would close this one)
  const [problem, setProblem] = useState<string | null>(null);
  const say = (e: unknown) => {
    const info = errorInfo(e);
    setProblem(errorSentence(m, info));
  };
  // A link being prepared is not lost by leaving by mistake (APP_CIERRE)
  useHoldLeave(busy || chosen.length > 0 || !!label.trim() || !!expires, 'edit');

  const [loadFailed, setLoadFailed] = useState(false);
  const [filter, setFilter] = useState<ShareFilter>('all');
  const load = useCallback(() => {
    let live = true;
    setLoadFailed(false);
    flowsApi
      .shares()
      .then((r) => live && setList(r.shares))
      .catch(() => {
        if (!live) return;
        setLoadFailed(true);
        setList((l) => l ?? []);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => load(), [load]);

  const toggle = (uid: string) => setChosen((c) => (uid === SHARES.allTabs ? (c.includes(uid) ? [] : [uid]) : c.includes(uid) ? c.filter((x) => x !== uid) : [...c.filter((x) => x !== SHARES.allTabs), uid]));
  const expiresAt = expires ? new Date(expires) : null;
  const expiryBad = !!expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now());

  const create = async () => {
    if (!chosen.length || expiryBad) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.createShare({ tabs: chosen, label: cleanLine(label, SHARES.labelMax) || null, expiresAt: expiresAt ? expiresAt.toISOString() : null });
      setFresh(r.share);
      setList((l) => [r.share, ...(l ?? [])]);
      // The next thing to do: copy it (the create button is disabled now and would lose the focus)
      window.setTimeout(() => document.querySelector<HTMLElement>('[data-share-copy]')?.focus(), 0);
      setChosen([]);
      setLabel('');
      setExpires('');
    } catch (e) {
      say(e);
    } finally {
      setBusy(false);
    }
  };
  // Revoking asks here, in the row (a confirmation dialog would close this one)
  const [asking, setAsking] = useState<number | null>(null);
  const revoke = async (sh: ShareInfo) => {
    setAsking(null);
    try {
      const r = await flowsApi.revokeShare(sh.id);
      // It stays in the history, now revoked
      setList((l) => replaceShare(l ?? [], r.share.status || r.share.revokedAt ? r.share : { ...r.share, revokedAt: new Date().toISOString(), status: 'revoked' }));
      showSnack(s.revoked);
    } catch (e) {
      say(e);
    }
  };
  const copy = async (token: string, url: string = shareLink(token), active = true) => {
    if (await copyText(url)) showSnack(active ? s.copied : h.copiedInactive);
    else showSnack(m.common.unknownError, undefined, 'error');
  };
  const tabNames = (sh: ShareInfo) => (sh.tabs.includes(SHARES.allTabs) ? s.wholePlan : sh.tabs.map((u) => tabs.find((x) => x.uid === u)?.name ?? s.deletedTab).join(', '));
  const now = Date.now();
  const counts = countShares(list ?? [], now);
  const shown = filterShares(list ?? [], filter, now);
  const minDate = new Date(Date.now() + 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const minLocal = `${minDate.getFullYear()}-${pad(minDate.getMonth() + 1)}-${pad(minDate.getDate())}T${pad(minDate.getHours())}:${pad(minDate.getMinutes())}`;

  return (
    <Modal title={s.title} icon="share" size="lg" fullOnPhone onClose={closeDialog} locked={busy}>
      <div className="stack">
        <p className="note">{s.intro}</p>
        {problem && (
          <p className="callout callout-error" role="alert">
            <Icon name="error" />
            <span>{problem}</span>
          </p>
        )}
        {fresh && (
          <div className="callout share-fresh" role="status">
            <Icon name="checkCircle" />
            <div className="min-w-0 flex-1">
              <p className="text-strong">{s.created}</p>
              <p className="share-link">{fresh.url ?? shareLink(fresh.token)}</p>
            </div>
            <button type="button" className="btn btn-tonal btn-sm" data-share-copy onClick={() => void copy(fresh.token, fresh.url ?? shareLink(fresh.token))}>
              <Icon name="contentCopy" />
              {s.copy}
            </button>
          </div>
        )}
        <fieldset>
          <legend className="field-label">{s.tabsQuestion}</legend>
          <p className="field-hint">{s.tabsHint}</p>
          <ul className="share-tabs">
            <li>
              <label className="check-row">
                <input type="checkbox" checked={chosen.includes(SHARES.allTabs)} onChange={() => toggle(SHARES.allTabs)} />
                <Icon name="layers" />
                <span className="flex-1">{s.wholePlan}</span>
              </label>
            </li>
            {tabs.map((t) => (
              <li key={t.uid}>
                <label className="check-row">
                  <input type="checkbox" checked={chosen.includes(t.uid)} disabled={chosen.includes(SHARES.allTabs)} onChange={() => toggle(t.uid)} />
                  <Icon name={isIconName(t.icon) ? t.icon : 'folder'} />
                  <span className="flex-1">{t.name}</span>
                </label>
              </li>
            ))}
          </ul>
          {!tabs.length && <p className="muted small">{s.noTabs}</p>}
        </fieldset>
        <div className="grid-2">
          <TextField label={`${s.label} (${m.common.optional})`} value={label} onChange={setLabel} maxLength={SHARES.labelMax} placeholder={s.labelPlaceholder} />
          <TextField label={`${s.expires} (${m.common.optional})`} type="datetime-local" value={expires} onChange={setExpires} min={minLocal} hint={s.expiresHint} error={expiryBad ? s.expiresPast : null} />
        </div>
        <button type="button" className="btn btn-filled self-start" disabled={busy || !chosen.length || expiryBad} onClick={() => void create()}>
          {busy ? <Busy /> : <Icon name="link" />}
          {s.create}
        </button>

        <section className="stack-sm share-history" aria-labelledby="share-history-title">
          <h3 id="share-history-title" className="section-title">
            {s.listTitle}
          </h3>
          <p className="note">{h.hint}</p>
          {loadFailed && (
            <div className="callout callout-error" role="alert">
              <Icon name="error" />
              <span className="flex-1">{h.loadFailed}</span>
              <button type="button" className="btn btn-text btn-sm" onClick={() => load()}>
                {m.common.retry}
              </button>
            </div>
          )}
          {list === null ? (
            <Busy />
          ) : list.length === 0 ? (
            !loadFailed && <p className="muted small">{s.none}</p>
          ) : (
            <>
              <div className="seg share-filters" role="radiogroup" aria-label={h.filterLabel}>
                {SHARE_FILTERS.map((f) => (
                  <button key={f} type="button" role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}>
                    <span>{h.filters[f]}</span>
                    <span className="share-count">{fmt.number(counts[f])}</span>
                  </button>
                ))}
              </div>
              {shown.length === 0 ? (
                <p className="muted small">{h.noneOfKind}</p>
              ) : (
                <ul className="share-list" aria-label={h.listLabel({ n: shown.length })}>
                  {shown.map((sh) => {
                    const st = shareStatusOf(sh, now);
                    const url = sh.url ?? shareLink(sh.token);
                    return (
                      <li key={sh.id} className={`share-row is-${st}`}>
                        <div className="min-w-0 flex-1 stack-xs">
                          <p className="share-row-head">
                            <span className={`share-status share-status-${st}`}>
                              <Icon name={st === 'active' ? 'link' : st === 'expired' ? 'hourglass' : 'block'} />
                              {s.status[st]}
                            </span>
                            <span className="text-strong min-w-0">{sh.label ?? tabNames(sh)}</span>
                          </p>
                          {sh.label && <p className="small muted">{tabNames(sh)}</p>}
                          <p className="small muted">
                            {s.createdAt({ date: fmt.dateTime(sh.createdAt) })}
                            {st === 'revoked' && sh.revokedAt ? ` · ${h.revokedAt({ date: fmt.dateTime(sh.revokedAt) })}` : ''}
                            {st === 'expired' && sh.expiresAt ? ` · ${h.expiredAt({ date: fmt.dateTime(sh.expiresAt) })}` : ''}
                            {st === 'active' ? (sh.expiresAt ? ` · ${s.expiresAt({ date: fmt.dateTime(sh.expiresAt) })}` : ` · ${s.noExpiry}`) : ''}
                            {sh.lastSeenAt ? ` · ${s.lastSeen({ date: fmt.dateTime(sh.lastSeenAt) })}` : ''}
                          </p>
                          <p className={`share-link small ${st === 'active' ? '' : 'is-dead'}`}>{url}</p>
                          {st !== 'active' && <p className="small muted">{h.inactive}</p>}
                        </div>
                        {st === 'active' && asking === sh.id ? (
                          <div className="share-ask" role="group" aria-label={s.revokeTitle}>
                            <p className="small">{s.revokeHint}</p>
                            <button type="button" className="btn btn-text btn-sm" onClick={() => setAsking(null)} data-autofocus>
                              {m.common.cancel}
                            </button>
                            <button type="button" className="btn btn-filled btn-sm btn-danger" onClick={() => void revoke(sh)}>
                              {s.revoke}
                            </button>
                          </div>
                        ) : (
                          <div className="share-actions">
                            <IconButton icon="contentCopy" label={st === 'active' ? s.copy : h.copyInactive} onClick={() => void copy(sh.token, url, st === 'active')} />
                            {st === 'active' && (
                              <button type="button" className="btn btn-text btn-sm text-error" onClick={() => setAsking(sh.id)}>
                                {s.revoke}
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}
