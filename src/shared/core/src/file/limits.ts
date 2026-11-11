import { FILE_LIMITS, PLAN_LIMITS } from '@plan/config';
import { isPlainObject } from './normalize.ts';

/**
 * The one node counter of format 8 (AP2_LIMITE_NODOS), used by every validator (browser, API,
 * parts, edits) so the same file is counted the same everywhere.
 *
 * What a node is: every entry under «steps» of every line, and every group (box) of «groups».
 * Lines and tabs are containers with their own limits (PLAN_LIMITS.lines, TAB_LIMITS.tabs) and are
 * not nodes; the occurrences of a recurrence are derived on demand and are not nodes either.
 *
 *   · per file (and per part): the DECLARED nodes: step entries + groups, without expanding
 *     «repeat» (FILE_LIMITS.nodesPerFile = 16 384, inclusive);
 *   · per plan (after joining the parts): the EFFECTIVE nodes: a step with «repeat: n» counts n
 *     instances plus the milestone that keeps its key (n + 1), every other step 1, plus the groups
 *     (FILE_LIMITS.planNodes = 1 048 576, inclusive, or the server's PLAN_STEPS_MAX).
 * Expansions are counted from the numbers written in the file, before anything is built, so a file
 * far over the limit is refused without taking the memory it would need.
 */

/** Kinds of step that are never repeated (a «repeat» on them is ignored) */
const NOT_REPEATED = new Set(['decision', 'note', 'junction']);

/** Effective nodes of one entry of «steps»: 1, or the instances of its «repeat» plus its milestone */
export function countEntryNodes(entry: unknown): number {
  if (!isPlainObject(entry)) return 0;
  const r = entry['repeat'];
  const raw = typeof r === 'number' ? r : isPlainObject(r) ? Number(r['times']) : Number.NaN;
  if (!Number.isFinite(raw) || raw < 1 || NOT_REPEATED.has(String(entry['type'] ?? ''))) return 1;
  return Math.min(PLAN_LIMITS.repeatTimes, Math.round(raw)) + 1;
}

const stepLists = (doc: Record<string, unknown>): unknown[][] => (Array.isArray(doc['lines']) ? doc['lines'] : []).filter(isPlainObject).map((l) => (Array.isArray(l['steps']) ? l['steps'] : []));

const groupCount = (doc: Record<string, unknown>): number => (Array.isArray(doc['groups']) ? doc['groups'].length : 0);

export interface DeclaredCount {
  steps: number;
  groups: number;
  /** steps + groups: what FILE_LIMITS.nodesPerFile limits */
  nodes: number;
  lines: number;
}

/** Declared nodes of one file or part (no expansion) */
export function countDeclaredNodes(doc: Record<string, unknown>): DeclaredCount {
  const steps = stepLists(doc).reduce((n, list) => n + list.length, 0);
  const groups = groupCount(doc);
  const lines = Array.isArray(doc['lines']) ? doc['lines'].length : 0;
  return { steps, groups, nodes: steps + groups, lines };
}

/** Effective nodes of a whole plan (expansions included) */
export function countPlanNodes(doc: Record<string, unknown>): number {
  let n = groupCount(doc);
  for (const list of stepLists(doc)) for (const entry of list) n += countEntryNodes(entry);
  return n;
}

export interface NodeLimitCheck {
  ok: boolean;
  count: number;
  max: number;
}

/** Per-file admission limit (inclusive): exactly the maximum is accepted, one more is refused */
export function checkFileNodeLimit(doc: Record<string, unknown>, max: number = FILE_LIMITS.nodesPerFile): NodeLimitCheck {
  const count = countDeclaredNodes(doc).nodes;
  return { ok: count <= max, count, max };
}

/** Combined plan limit (inclusive) */
export function checkPlanNodeLimit(doc: Record<string, unknown>, max: number = FILE_LIMITS.planNodes): NodeLimitCheck {
  const count = countPlanNodes(doc);
  return { ok: count <= max, count, max };
}
