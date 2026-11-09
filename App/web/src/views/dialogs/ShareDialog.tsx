import { SHARES } from '@plan/config';
import type { ShareInfo } from '@plan/core';
import { useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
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

/**
 * Shared links (APP_COMPARTIR, APP_REVOCAR): the tabs to show are chosen one by one (or the whole
 * plan); the link may expire; it can be blocked at once. Whoever has it sees those tabs and their
 * progress, read only — nothing of the other tabs, not even what the shared lines depend on.
 */
export function ShareDialog({ tab }: { tab: string | null }) {
  const { m, fmt } = useI18n();
  const s = m.shareDialog;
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
    setProblem(info.code === 'unknown' ? m.common.unknownError : m.errors[info.code](info.params));
  };
  // A link being prepared is not lost by leaving by mistake (APP_CIERRE)
  useHoldLeave(busy || chosen.length > 0 || !!label.trim() || !!expires, 'edit');

  useEffect(() => {
    let live = true;
    api
      .shares()
      .then((r) => live && setList(r.shares))
      .catch((e: unknown) => {
        if (!live) return;
        setList([]);
        say(e);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the dialog opens
  }, []);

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
      const r = await api.revokeShare(sh.id);
      setList((l) => (l ?? []).map((x) => (x.id === sh.id ? r.share : x)));
      showSnack(s.revoked);
    } catch (e) {
      say(e);
    }
  };
  const remove = async (sh: ShareInfo) => {
    try {
      await api.deleteShare(sh.id);
      setList((l) => (l ?? []).filter((x) => x.id !== sh.id));
    } catch (e) {
      say(e);
    }
  };
  const copy = async (token: string) => {
    if (await copyText(shareLink(token))) showSnack(s.copied);
  };
  const tabNames = (sh: ShareInfo) => (sh.tabs.includes(SHARES.allTabs) ? s.wholePlan : sh.tabs.map((u) => tabs.find((x) => x.uid === u)?.name ?? s.deletedTab).join(', '));
  const state = (sh: ShareInfo): 'active' | 'revoked' | 'expired' => (sh.revokedAt ? 'revoked' : sh.expiresAt && Date.parse(sh.expiresAt) <= Date.now() ? 'expired' : 'active');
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
              <p className="share-link">{shareLink(fresh.token)}</p>
            </div>
            <button type="button" className="btn btn-tonal btn-sm" data-share-copy onClick={() => void copy(fresh.token)}>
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

        <section className="stack-sm" aria-label={s.listTitle}>
          <h3 className="section-title">{s.listTitle}</h3>
          {list === null ? (
            <Busy />
          ) : list.length === 0 ? (
            <p className="muted small">{s.none}</p>
          ) : (
            <ul className="share-list">
              {list.map((sh) => {
                const st = state(sh);
                return (
                  <li key={sh.id} className={`share-row is-${st}`}>
                    <div className="min-w-0 flex-1">
                      <p className="text-strong">{sh.label ?? tabNames(sh)}</p>
                      {sh.label && <p className="small muted">{tabNames(sh)}</p>}
                      <p className="small muted">
                        {s.status[st]} · {s.createdAt({ date: fmt.dateTime(sh.createdAt) })}
                        {sh.expiresAt ? ` · ${s.expiresAt({ date: fmt.dateTime(sh.expiresAt) })}` : ` · ${s.noExpiry}`}
                        {sh.lastSeenAt ? ` · ${s.lastSeen({ date: fmt.dateTime(sh.lastSeenAt) })}` : ''}
                      </p>
                      {st === 'active' && <p className="share-link small">{shareLink(sh.token)}</p>}
                    </div>
                    {st === 'active' && asking === sh.id ? (
                      <div className="share-ask" role="group" aria-label={s.revokeTitle}>
                        <p className="small">{s.revokeHint}</p>
                        <button type="button" className="btn btn-text btn-sm" onClick={() => setAsking(null)}>
                          {m.common.cancel}
                        </button>
                        <button type="button" className="btn btn-filled btn-sm btn-danger" onClick={() => void revoke(sh)}>
                          {s.revoke}
                        </button>
                      </div>
                    ) : st === 'active' ? (
                      <>
                        <IconButton icon="contentCopy" label={s.copy} onClick={() => void copy(sh.token)} />
                        <button type="button" className="btn btn-text btn-sm text-error" onClick={() => setAsking(sh.id)}>
                          {s.revoke}
                        </button>
                      </>
                    ) : (
                      <IconButton icon="del" label={s.remove} onClick={() => void remove(sh)} />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </Modal>
  );
}
