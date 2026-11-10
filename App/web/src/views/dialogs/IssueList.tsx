import type { Issue } from '@plan/core';
import { showOnDiagram } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { isBlocking, issueText, issueWhere } from '../../lib/issues.ts';
import { Icon } from '../ui/Icon.tsx';

/** A list of problems: conflicts in red, warnings in amber, each with its place in the file */
export function IssueList({ issues, max, onShow, onDetails, className = '', showLinks = true }: { issues: readonly Issue[]; max?: number; onShow?: (nodeId: string) => void; onDetails?: (issue: Issue) => void; className?: string; showLinks?: boolean }) {
  const { m } = useI18n();
  const shown = max ? issues.slice(0, max) : issues;
  return (
    <ul className={`issue-list ${className}`}>
      {shown.map((i, n) => {
        const where = issueWhere(i);
        const blocking = isBlocking(i);
        return (
          <li key={`${i.code}-${n}`} className={blocking ? 'issue-error' : i.severity === 'warning' ? 'issue-warning' : 'issue-info'}>
            <Icon name={blocking ? 'error' : i.severity === 'warning' ? 'warning' : 'info'} />
            <span className="flex-1">
              {where && <span className="issue-where">{where}</span>}
              {i.existing && <span className="issue-where">{m.upload.existing}</span>}
              {issueText(i)}
              {onDetails ? (
                <button type="button" className="link-btn" onClick={() => onDetails(i)}>{m.common.view}</button>
              ) : i.nodeId && showLinks && (
                <button type="button" className="link-btn" onClick={() => (onShow ?? showOnDiagram)(i.nodeId ?? '')}>
                  {m.common.view}
                </button>
              )}
            </span>
          </li>
        );
      })}
      {max && issues.length > max && <li className="issue-more">{m.upload.more({ n: issues.length - max })}</li>}
    </ul>
  );
}
