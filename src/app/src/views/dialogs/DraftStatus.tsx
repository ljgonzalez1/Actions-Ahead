import { useSyncExternalStore } from 'react';
import type { DraftController } from '../../app/drafts.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { errorSentence } from './errorSentence.ts';

/** Where the draft is: written and pending, being saved, saved, kept only on this device… (AP2_DOC_BORRADORES) */
export function DraftStatusLine({ draft, id }: { draft: DraftController; id?: string }) {
  const { m, fmt } = useI18n();
  const t = m.areas.flows.draft;
  const d = useSyncExternalStore(draft.subscribe, draft.getState);
  const text =
    d.status === 'loading'
      ? t.loading
      : d.status === 'saving'
        ? t.saving
        : d.status === 'pending'
          ? t.pending
          : d.status === 'saved'
            ? d.savedAt
              ? t.savedAt({ time: fmt.dateTime(new Date(d.savedAt)) })
              : t.saved
            : d.status === 'local'
              ? t.local
              : d.status === 'conflict'
                ? t.conflict
                : d.status === 'error'
                  ? `${t.error} ${d.error && d.error.code !== 'unknown' ? errorSentence(m, d.error) : ''}`.trim()
                  : t.empty;
  return (
    <p id={id} className={`field-hint draft-status draft-${d.status}`} aria-live="polite">
      {d.status === 'saving' || d.status === 'loading' ? <Busy /> : <Icon name={d.status === 'saved' ? 'cloud' : d.status === 'local' ? 'cloudOff' : d.status === 'error' || d.status === 'conflict' ? 'warning' : 'save'} />}
      <span>{text}</span>
      {d.status === 'error' && (
        <button type="button" className="link-btn" onClick={() => draft.retryNow()}>
          {m.common.retry}
        </button>
      )}
    </p>
  );
}

/** Both versions of a draft that changed here and elsewhere: the person keeps one (nothing is overwritten silently) */
export function DraftConflict({ draft }: { draft: DraftController }) {
  const { m } = useI18n();
  const t = m.areas.flows.draft;
  const d = useSyncExternalStore(draft.subscribe, draft.getState);
  if (d.status !== 'conflict' || !d.conflict) return null;
  return (
    <section className="callout callout-warn draft-conflict" role="alert" aria-labelledby="draft-conflict-title">
      <Icon name="swapHoriz" />
      <div className="min-w-0 flex-1 stack-sm">
        <p id="draft-conflict-title" className="text-strong">
          {t.conflictTitle}
        </p>
        <p>{t.conflictBody}</p>
        <div className="draft-versions">
          <figure>
            <figcaption className="text-strong">{t.serverVersion}</figcaption>
            <pre className="pre">{d.conflict.server.text || t.emptyVersion}</pre>
            <button type="button" className="btn btn-tonal btn-sm" onClick={() => draft.resolveConflict('server')}>
              {t.keepServer}
            </button>
          </figure>
          <figure>
            <figcaption className="text-strong">{t.localVersion}</figcaption>
            <pre className="pre">{d.conflict.local || t.emptyVersion}</pre>
            <button type="button" className="btn btn-tonal btn-sm" onClick={() => draft.resolveConflict('local')}>
              {t.keepLocal}
            </button>
          </figure>
        </div>
      </div>
    </section>
  );
}
