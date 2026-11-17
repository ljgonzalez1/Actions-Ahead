import { YAML_IMPORT } from '@plan/config';
import type { Issue } from '@plan/core';
import { useEffect, useRef } from 'react';
import type { SourceExcerpt } from '../../../app/importSession.ts';
import type { ErrorInfo } from '../../../app/types.ts';
import { useI18n } from '../../../i18n/index.ts';
import { isBlocking, issueText, issuesAsText } from '../../../lib/issues.ts';
import { Icon } from '../../ui/Icon.tsx';
import { CopyBlock } from '../CopyBlock.tsx';
import { errorSentence } from '../errorSentence.ts';

/** Where a problem is: the file of a split plan, its line and its column (REQ_YAML_ERROR_MODAL) */
export function issuePlace(m: ReturnType<typeof useI18n>['m'], i: Pick<Issue, 'file' | 'line' | 'col'>): string {
  const t = m.areas.flows.importer;
  if (i.file && i.line) return t.whereFile({ file: i.file, line: i.line, col: i.col ?? 1 });
  if (i.line) return t.where({ line: i.line, col: i.col ?? 1 });
  if (i.file) return i.file;
  return '';
}

/**
 * The problems of a refused file, inside the import dialog: «View» shows the place of one problem
 * (its lines, read from the file on this device) and «View more» shows more problems — both are
 * buttons of the dialog (type=button: they never send nor close it). The files, the text and this
 * list stay while the person reads and corrects.
 */
export function IssuePanel({
  error,
  shown,
  focused,
  excerpt,
  onShowMore,
  onFocus,
  onCloseDetail,
}: {
  error: ErrorInfo;
  shown: number;
  focused: number | null;
  excerpt: SourceExcerpt | null;
  onShowMore: () => void;
  onFocus: (index: number) => void;
  onCloseDetail: () => void;
}) {
  const { m } = useI18n();
  const t = m.areas.flows.importer;
  const issues = (error.issues ?? []).filter((i) => i.code !== 'format-english');
  const english = (error.issues ?? []).some((i) => i.code === 'format-english');
  const detail = useRef<HTMLDivElement>(null);
  const text = errorSentence(m, error);
  const visible = issues.slice(0, shown);
  const focusedIssue = focused !== null ? (error.issues ?? [])[focused] : undefined;

  // The detail gets the focus when it opens (the keyboard and screen readers go there)
  useEffect(() => {
    if (focused !== null) detail.current?.focus({ preventScroll: false });
  }, [focused, excerpt]);

  return (
    <section className="import-issues stack-sm" aria-labelledby="import-issues-title" role="alert">
      <div className="callout callout-error">
        <Icon name="error" />
        <div className="min-w-0 flex-1">
          <p id="import-issues-title" className="text-strong">
            {text}
          </p>
          <p>{t.rejectedHint}</p>
        </div>
      </div>
      {english && (
        <p className="callout callout-warn">
          <Icon name="language" />
          {m.upload.englishHint}
        </p>
      )}
      {issues.length > 0 && (
        <ul className="issue-list import-issue-list" aria-label={t.problemsLabel({ n: issues.length })}>
          {visible.map((i) => {
            const index = (error.issues ?? []).indexOf(i);
            const where = issuePlace(m, i);
            const blocking = isBlocking(i);
            return (
              <li key={`${i.code}-${index}`} className={`${blocking ? 'issue-error' : i.severity === 'warning' ? 'issue-warning' : 'issue-info'} ${focused === index ? 'is-focused' : ''}`}>
                <Icon name={blocking ? 'error' : i.severity === 'warning' ? 'warning' : 'info'} />
                <span className="flex-1 min-w-0">
                  {where && <span className="issue-where">{where}</span>}
                  {issueText(i)}
                  {(i.line || i.file) && (
                    <button type="button" className="link-btn" aria-expanded={focused === index} onClick={() => (focused === index ? onCloseDetail() : onFocus(index))}>
                      {focused === index ? t.hide : m.common.view}
                    </button>
                  )}
                </span>
              </li>
            );
          })}
          {issues.length > shown && (
            <li className="issue-more">
              <button type="button" className="btn btn-text btn-sm" onClick={onShowMore}>
                <Icon name="expandMore" />
                {t.viewMore({ n: Math.min(issues.length - shown, YAML_IMPORT.issuesStep), more: issues.length - shown })}
              </button>
            </li>
          )}
        </ul>
      )}
      {focusedIssue && (
        <div ref={detail} className="issue-detail" tabIndex={-1} role="region" aria-label={t.detailLabel}>
          <div className="issue-detail-head">
            <Icon name="myLocation" />
            <p className="flex-1 text-strong">{issuePlace(m, focusedIssue) || t.noPlace}</p>
            <button type="button" className="btn btn-text btn-sm" onClick={onCloseDetail}>
              <Icon name="close" />
              {t.hide}
            </button>
          </div>
          <p>{issueText(focusedIssue)}</p>
          {excerpt && excerpt.lines.length > 0 ? (
            <pre className="pre issue-excerpt" aria-label={t.excerptLabel}>
              {excerpt.lines.map((l) => (
                <span key={l.n} className={l.here ? 'excerpt-here' : undefined}>
                  <span className="excerpt-n" aria-hidden="true">
                    {String(l.n).padStart(4, ' ')}
                  </span>
                  {` ${l.text}\n`}
                  {l.here && <span aria-hidden="true">{`${' '.repeat(4 + excerpt.col)}^\n`}</span>}
                </span>
              ))}
            </pre>
          ) : focusedIssue.line ? (
            <p className="note">{t.excerptMissing}</p>
          ) : null}
          <p className="note">{t.fixHint}</p>
        </div>
      )}
      {error.llm && <CopyBlock label={m.upload.copyForAssistant} text={error.llm} icon="smartToy" copiedMessage={m.upload.copied} />}
      {issues.length > 0 && <CopyBlock label={m.common.details} text={issuesAsText(issues)} icon="clipboard" />}
    </section>
  );
}
