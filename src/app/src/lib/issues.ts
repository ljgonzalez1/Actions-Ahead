import { ISSUE_LIST_MAX } from '@plan/config';
import type { Issue } from '@plan/core';
import { t } from '../i18n/index.ts';
import { planOf } from '../app/plan.ts';
import { getState } from '../app/store.ts';

/** Problems of a plan in the user's language (with the line of the file when there is one) */

/** Parameters that name steps: their keys are shown as the titles people know */
const STEP_PARAMS = new Set(['step', 'by', 'requires', 'cause', 'target', 'from', 'to', 'a', 'b', 'goal', 'other', 'ref', 'owner', 'decision']);
const KEY = /\b[A-Z][A-Z0-9_]*\b/g;

/** Keys of steps → titles; `extra`: titles of steps that are not in the plan yet (the wizard's) */
function humanize(params: Issue['params'], extra: Readonly<Record<string, string>> = {}): Issue['params'] {
  const plan = planOf(getState());
  const title = (k: string): string | null => extra[k] ?? plan?.nodes[k]?.title ?? null;
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(params)) {
    if (typeof v !== 'string') out[k] = v;
    else if (k === 'cycle' || k === 'steps') out[k] = v.replace(KEY, (key) => title(key) ?? key);
    else out[k] = STEP_PARAMS.has(k) ? (title(v) ?? v) : v;
  }
  return out;
}

export function issueText(i: Issue, extra?: Readonly<Record<string, string>>): string {
  const m = t();
  const fn = m.issues[i.code] as ((p: Issue['params']) => string) | undefined;
  return fn ? fn(humanize(i.params, extra)) : i.code;
}

export function issueWhere(i: Issue): string {
  return i.line ? t().upload.at({ line: i.line, col: i.col ?? 1 }) : '';
}

export const isBlocking = (i: Issue): boolean => i.severity === 'error' || i.severity === 'fatal';

/** Plain text of a list of problems (to copy for an assistant or for support) */
export function issuesAsText(list: readonly Issue[]): string {
  return list
    .slice(0, ISSUE_LIST_MAX)
    .map((i, n) => {
      const where = issueWhere(i);
      return `${n + 1}. ${where ? `[${where}] ` : ''}${issueText(i)} (${i.code})`;
    })
    .join('\n');
}
