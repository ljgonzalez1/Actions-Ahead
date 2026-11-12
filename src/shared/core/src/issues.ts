import { SUGGEST_DISTANCE_RATIO, TYPO_DISTANCE } from '@plan/config';
import type { SourcePath } from './model.ts';

/**
 * Problems found in a plan (uploaded YAML, stored document or an edit).
 *  fatal   → the document cannot be read at all
 *  error   → a real inconsistency: the upload or the edit is rejected
 *  warning → something was fixed automatically (or will probably not work as intended)
 *  info    → information
 *
 * Issues carry a stable `code` and `params`; the interface turns them into a localized sentence
 * (messages → issues.<code>). Codes are listed in IssueCode.
 */
export type IssueSeverity = 'fatal' | 'error' | 'warning' | 'info';

export type IssueParams = Readonly<Record<string, string | number>>;

export interface Issue {
  severity: IssueSeverity;
  code: IssueCode;
  params: IssueParams;
  path?: SourcePath;
  line?: number;
  col?: number;
  endLine?: number;
  endCol?: number;
  /** Related step (to jump to it in the diagram or the editor) */
  nodeId?: string;
  /** Found in the part of the plan an upload of some lines does not change (not in the file) */
  existing?: boolean;
  /** File of a plan delivered in several files where the problem is (line and column are of that file) */
  file?: string;
}

/** Every issue code (each one has a sentence in every messages file) */
export const ISSUE_CODES = [
  // reading
  'yaml-syntax', 'yaml-alias', 'documents-merged', 'text-cleaned', 'file-empty', 'file-not-mapping', 'format-missing', 'format-unsupported',
  'key-unknown', 'key-renamed', 'value-dropped', 'value-coerced', 'text-truncated', 'limit-exceeded',
  // format 8: keys, fixed values and expressions are written in English, exactly as specified
  'key-not-canonical', 'value-not-canonical', 'value-not-allowed', 'expr-not-canonical', 'format-english',
  // tabs
  'tab-unknown', 'tab-icon-unknown',
  // identity
  'uid-assigned', 'uid-invalid', 'uid-duplicate', 'uid-recovered', 'id-generated', 'id-fixed', 'id-reserved', 'id-duplicate', 'line-id-duplicate',
  // references
  'ref-unknown', 'ref-fixed', 'ref-line', 'requires-self', 'requires-note', 'requires-start', 'restarts-invalid', 'note-orphan',
  'goal-inferred', 'goal-ambiguous', 'goal-invalid', 'goal-other-line', 'shared-unknown',
  // requirements
  'requires-invalid', 'requires-fixed', 'requires-not-lifted', 'requires-not-in-any', 'cycle', 'block-cycle',
  // decisions
  'decision-inferred', 'decision-no-options', 'option-duplicate', 'option-unknown', 'option-fixed', 'option-not-decision', 'option-unused', 'option-empty',
  // dates
  'date-invalid', 'date-fixed-expected', 'date-field-missing', 'date-cycle', 'duration-invalid', 'range-incomplete', 'range-reversed',
  'window-impossible', 'date-before-not-before', 'date-after-deadline', 'date-before-requirement', 'due-after-deadline', 'deadline-unreachable',
  'expected-reversed', 'input-range-reversed',
  // other fields
  'line-remove-unknown', 'line-remove-kept', 'state-invalid', 'state-ignored', 'repeat-invalid', 'link-invalid', 'link-fixed', 'color-invalid', 'color-reserved', 'checklist-empty', 'checklist-ignored', 'title-missing', 'type-inferred', 'lines-empty', 'line-empty',
  // declared progress that contradicts the plan (warnings, each with its fix)
  'progress-early', 'progress-branch', 'progress-blocked', 'progress-order', 'progress-future', 'progress-at-pending',
  // plans in several files (the problem names both files)
  'part-conflict', 'part-duplicate',
  // edits
  'edit-not-found', 'edit-key-taken', 'edit-referenced', 'edit-line-not-empty', 'edit-invalid', 'edit-required', 'edit-field-unknown', 'edit-conflict',
  // v0.8.1 · files, parts and limits (AP2_LIMITE_NODOS, AP2_LIMITE_YAML, AP2_YAML_PARTES_FORMATO, AP2_YAML_PARTES_IMPORTAR)
  'yaml-bytes-exceeded', 'file-nodes-exceeded', 'plan-nodes-exceeded',
  'part-header-missing', 'part-header-invalid', 'part-footer-missing', 'part-footer-mismatch', 'part-foreign', 'part-missing', 'part-repeated', 'part-name-mismatch', 'part-version-mixed', 'part-count-mismatch',
  // v0.8.1 · updates never delete by absence (AP2_ACTUALIZAR_SIN_BORRAR)
  'delete-unknown', 'delete-kept', 'delete-mode',
  // v0.8.1 · fields of format 8
  'zone-invalid', 'state-not-allowed', 'decision-selection-incompatible', 'decision-discard-overlap',
  'quantity-invalid', 'money-invalid', 'money-currency-mismatch', 'requires-threshold-invalid',
  'recurrence-invalid', 'count-goal-invalid',
  'retry-exit-missing', 'retry-exit-unreachable',
  'block-rule-cycle', 'block-window-missing', 'exclusive-overlap',
  'group-unknown', 'group-cycle', 'group-depth',
  'private-invalid',
] as const;

export type IssueCode = (typeof ISSUE_CODES)[number];

export function pathToString(path: SourcePath | undefined): string {
  if (!path?.length) return '';
  let out = '';
  for (const p of path) out += typeof p === 'number' ? `[${p}]` : out ? `.${p}` : p;
  return out;
}

export const SEVERITY_ORDER: Readonly<Record<IssueSeverity, number>> = { fatal: 0, error: 1, warning: 2, info: 3 };

export function sortIssues(list: Issue[]): Issue[] {
  return [...list].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (a.line ?? Number.POSITIVE_INFINITY) - (b.line ?? Number.POSITIVE_INFINITY) ||
      (a.col ?? 0) - (b.col ?? 0),
  );
}

export function hasFatal(list: readonly Issue[]): boolean {
  return list.some((i) => i.severity === 'fatal');
}

/** Errors and fatals block an upload or an edit */
export function blockingIssues(list: readonly Issue[]): Issue[] {
  return list.filter((i) => i.severity === 'fatal' || i.severity === 'error');
}

/** Edit distance (for «did you mean…?») */
export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = cur;
  }
  return prev[n] ?? 0;
}

/** Edit distance tolerated for a word of this length (0 = exact match only) */
export function typoDistance(length: number): number {
  return TYPO_DISTANCE.find((t) => length >= t.minLength)?.distance ?? 0;
}

/** The most similar candidate, when it is close enough */
export function suggest(word: string, candidates: readonly string[]): string | null {
  const w = word.toLowerCase();
  const limit = Math.max(1, Math.floor(w.length / SUGGEST_DISTANCE_RATIO));
  let best: string | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    const d = levenshtein(w, c.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best !== null && bestD <= limit ? best : null;
}
