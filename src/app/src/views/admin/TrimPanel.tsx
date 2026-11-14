import { MINUTE_MS, TRIM } from '@plan/config';
import type { TrimCategory } from '@plan/core';
import { useEffect, useState } from 'react';
import { applyTrim, clearTrim, previewTrim } from '../../app/admin.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy, Lottie } from '../ui/Lottie.tsx';

/**
 * Database trimming: first a check that lists what can be removed (things nothing uses any more,
 * old history), then, if the administrator agrees, the removal of exactly that list. The check
 * expires after a while; a new check is needed then.
 */
export function TrimPanel() {
  const { m, fmt } = useI18n();
  const preview = useStore((s) => s.admin?.trim ?? null);
  const [busy, setBusy] = useState<'check' | 'apply' | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const ttlMin = Math.round(TRIM.previewTtlMs / MINUTE_MS);
  const expired = checkedAt !== null && now - checkedAt > TRIM.previewTtlMs;

  useEffect(() => {
    if (!preview) return;
    const id = window.setInterval(() => setNow(Date.now()), MINUTE_MS / 4);
    return () => clearInterval(id);
  }, [preview]);
  // A check from another visit to this screen is not shown: it may be old
  useEffect(() => () => clearTrim(), []);

  const check = async () => {
    setBusy('check');
    await previewTrim();
    setCheckedAt(Date.now());
    setNow(Date.now());
    setBusy(null);
  };
  const cats: TrimCategory[] = preview?.categories.filter((c) => c.count > 0) ?? [];
  const total = cats.reduce((a, c) => a + c.count, 0);
  const bytes = cats.reduce((a, c) => a + c.bytes, 0);
  const apply = () =>
    confirmAction({
      title: m.trim.confirmTitle({ n: total }),
      message: m.trim.confirmHint,
      confirm: m.trim.apply,
      danger: true,
      onConfirm: async () => {
        setBusy('apply');
        await applyTrim();
        setBusy(null);
        setCheckedAt(null);
      },
    });

  return (
    <section className="admin-panel stack" aria-labelledby="admin-trim-title">
      <div className="admin-panel-head">
        <div className="min-w-0">
          <h2 id="admin-trim-title" className="admin-panel-title">
            {m.trim.title}
          </h2>
          <p className="muted small">{m.trim.hint}</p>
        </div>
      </div>
      <ul className="bullet-list small">
        <li>{m.trim.never}</li>
        <li>{m.trim.how({ minutes: ttlMin })}</li>
      </ul>
      <div className="row-wrap">
        <button type="button" className="btn btn-filled" onClick={() => void check()} disabled={busy !== null}>
          {busy === 'check' ? <Busy /> : <Icon name="search" />}
          {preview ? m.trim.checkAgain : m.trim.check}
        </button>
      </div>

      {preview && !expired && (
        <div className="card stack" aria-live="polite">
          {!cats.length ? (
            <div className="empty-state">
              <Lottie name="done" size={5} />
              <p>{m.trim.nothing}</p>
            </div>
          ) : (
            <>
              <p className="text-strong">{m.trim.found({ n: total, size: fmt.bytes(bytes) })}</p>
              <ul className="trim-list">
                {cats.map((c) => (
                  <li key={c.key} className="trim-row">
                    <details>
                      <summary>
                        <span className="trim-name">{m.trim.categories[c.key]}</span>
                        <span className="trim-count">{fmt.number(c.count)}</span>
                        {c.bytes > 0 && <span className="muted small">{fmt.bytes(c.bytes)}</span>}
                        <Icon name="expandMore" className="trim-chevron" />
                      </summary>
                      <p className="field-hint">{m.trim.explain[c.key]}</p>
                      {c.sample.length > 0 && (
                        <ul className="trim-sample mono small">
                          {c.sample.map((s, i) => (
                            <li key={`${i}-${s}`}>{s}</li>
                          ))}
                          {c.count > c.sample.length && <li className="muted">{m.trim.andMore({ n: c.count - c.sample.length })}</li>}
                        </ul>
                      )}
                    </details>
                  </li>
                ))}
              </ul>
              <div className="row-wrap">
                <button type="button" className="btn btn-danger" onClick={apply} disabled={busy !== null}>
                  {busy === 'apply' ? <Busy /> : <Icon name="broom" />}
                  {m.trim.applyCount({ n: total })}
                </button>
                <button type="button" className="btn btn-text" onClick={clearTrim} disabled={busy !== null}>
                  {m.common.cancel}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {preview && expired && (
        <p className="callout callout-warn" role="status">
          <Icon name="schedule" />
          {m.trim.expired}
        </p>
      )}
    </section>
  );
}
