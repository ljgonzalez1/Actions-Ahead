import type { Issue, IssueCode, IssueParams, IssueSeverity } from '../issues.ts';
import type { SourcePath } from '../model.ts';

/** Reading context: collects the problems found (with their path in the document) */

export interface IssueExtra {
  nodeId?: string;
  /** Offset inside the value (errors inside an expression) */
  offset?: number;
  line?: number;
  col?: number;
}

export interface Ctx {
  issues: Issue[];
  offsets: WeakMap<Issue, number>;
  issue(severity: IssueSeverity, code: IssueCode, params?: IssueParams, path?: SourcePath, extra?: IssueExtra): Issue;
  /**
   * A problem that can repeat many times (the same misspelled key in 100 steps): reported once, at
   * the first place, with the number of times in params.count.
   */
  once(key: string, severity: IssueSeverity, code: IssueCode, params?: IssueParams, path?: SourcePath, extra?: IssueExtra): void;
  /** Closes the grouped problems */
  finish(): void;
}

export function makeCtx(): Ctx {
  const issues: Issue[] = [];
  const offsets = new WeakMap<Issue, number>();
  const groups = new Map<string, { issue: Issue; count: number }>();
  const issue: Ctx['issue'] = (severity, code, params = {}, path, extra = {}) => {
    const it: Issue = { severity, code, params, path, nodeId: extra.nodeId };
    if (extra.line !== undefined) {
      it.line = extra.line;
      it.col = extra.col;
    }
    if (extra.offset !== undefined) offsets.set(it, extra.offset);
    issues.push(it);
    return it;
  };
  return {
    issues,
    offsets,
    issue,
    once(key, severity, code, params, path, extra) {
      const g = groups.get(key);
      if (g) {
        g.count++;
        return;
      }
      groups.set(key, { issue: issue(severity, code, params, path, extra), count: 1 });
    },
    finish() {
      for (const g of groups.values()) if (g.count > 1) g.issue.params = { ...g.issue.params, count: g.count };
      groups.clear();
    },
  };
}
