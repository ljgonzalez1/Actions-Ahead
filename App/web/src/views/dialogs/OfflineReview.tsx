import { v8Messages } from '@plan/i18n';
import { useEffect, useState } from 'react';
import { copyPendingProgress, discardPendingProgress, readPendingReview } from '../../app/offlineProgress.ts';
import { useStore } from '../../app/store.ts';
import { closeDialog, openNode, showOnDiagram } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Modal } from '../ui/Modal.tsx';

type Review = NonNullable<Awaited<ReturnType<typeof readPendingReview>>>;

export function OfflineReview() {
  const { m, locale, fmt } = useI18n();
  const labels = v8Messages(locale).offline;
  const count = useStore((s) => s.offlineCount);
  const head = useStore((s) => s.head);
  const [review, setReview] = useState<Review | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setReview(null);
    void readPendingReview().then((value) => {
      if (active) setReview(value);
    }).catch(() => {
      if (active) setProblem(true);
    });
    return () => { active = false; };
  }, [count, head]);
  const discard = async () => {
    if (!review || busy) return;
    setBusy(true);
    setProblem(false);
    try {
      if (!(await discardPendingProgress(review.id))) setProblem(true);
      else if (review.remaining <= 1) closeDialog();
    } catch {
      setProblem(true);
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return <Modal title={labels.review} icon="cloudOff" size="lg" fullOnPhone onClose={closeDialog} locked={busy}>
    <div className="stack">
      {problem && <p role="alert" className="callout callout-error">{m.common.unknownError}</p>}
      {review ? <>
        <p role="status">{labels.pending} ({fmt.number(review.remaining)}) · {labels.reasons[review.reason]}</p>
        {review.step && <button type="button" className="btn btn-tonal self-start" onClick={() => {
          if (!review.step) return;
          closeDialog();
          showOnDiagram(review.step);
          openNode(review.step, { zoom: true });
        }}>{m.common.open} · {review.title ?? review.step}</button>}
        <dl className="stack">
          {[[labels.original, review.original], [labels.proposed, review.proposed], [labels.current, review.current]].map(([label, value]) =>
            <div key={String(label)}>
              <dt className="field-label">{String(label)}</dt>
              <dd><pre className="offline-review-value">{value === undefined || value === null ? m.common.none : JSON.stringify(value, null, 2)}</pre></dd>
            </div>)}
        </dl>
        {asking && <p role="alert">{labels.discardConfirm}</p>}
        <div className="row wrap">
          <button type="button" className="btn btn-tonal" disabled={busy} onClick={() => {
            setProblem(false);
            void copyPendingProgress().then(() => setCopied(true)).catch(() => setProblem(true));
          }}>{copied ? m.common.copied : m.common.copy}</button>
          {asking ? <>
            <button type="button" className="btn btn-text" disabled={busy} onClick={() => setAsking(false)}>{m.common.cancel}</button>
            <button type="button" className="btn btn-tonal" disabled={busy} onClick={() => void discard()}>{m.common.confirm}</button>
          </> : <button type="button" className="btn btn-text" onClick={() => setAsking(true)}>{labels.discard}</button>}
        </div>
      </> : !problem && <p role="status">{count ? m.common.loading : m.common.none}</p>}
    </div>
  </Modal>;
}
