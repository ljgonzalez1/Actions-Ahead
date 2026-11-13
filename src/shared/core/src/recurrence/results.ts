import { expandOccurrences, getEarliestStart, resolveOccurrence, type Occurrence, type RecurrenceRule } from './series.ts';
import { getLocalDateKey } from './zone.ts';

/**
 * Progress of every occurrence of a series (REQ_RECURRENCE_COMPLETION, REQ_LOOP_RECURRING): one
 * result per occurrence key, so two occurrences can end differently (one done, the next
 * cancelled) without duplicating the node. Recording a result again for the same key updates the
 * same record (a retry or a sync never creates a second one); undoing sets it back to pending.
 * The server stores the same map with a unique (account, series uid, occurrence key) row.
 */

export type OccurrenceStatus = 'pending' | 'doing' | 'done' | 'failed' | 'cancelled';
export const OCCURRENCE_STATUSES: readonly OccurrenceStatus[] = ['pending', 'doing', 'done', 'failed', 'cancelled'];

export interface OccurrenceResult {
  status: OccurrenceStatus;
  /** Effective instant of the result (ISO, UTC): when it was done, failed or cancelled; null while pending */
  at: string | null;
  updatedAt?: string;
}

export type OccurrenceResults = Readonly<Record<string, OccurrenceResult>>;

/** An occurrence key: «YYYY-MM-DD» or «YYYY-MM-DDTHH:mm» (anything else is never stored as a key) */
export const OCCURRENCE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/;

export type RecordOccurrenceOutcome = { ok: true; results: OccurrenceResults; changed: boolean } | { ok: false; results: OccurrenceResults; code: 'occurrence-key-invalid' | 'occurrence-status-invalid' };

/**
 * Records the result of one occurrence (idempotent): the same key always maps to one record; the
 * same result again changes nothing (`changed: false`, same object back).
 */
export function recordOccurrenceResult(results: OccurrenceResults, key: string, result: OccurrenceResult): RecordOccurrenceOutcome {
  if (typeof key !== 'string' || !OCCURRENCE_KEY_PATTERN.test(key)) return { ok: false, results, code: 'occurrence-key-invalid' };
  if (!OCCURRENCE_STATUSES.includes(result.status)) return { ok: false, results, code: 'occurrence-status-invalid' };
  const at = result.status === 'pending' ? null : (result.at ?? null);
  const prev = Object.hasOwn(results, key) ? results[key] : undefined;
  if (prev && prev.status === result.status && prev.at === at) return { ok: true, results, changed: false };
  const next: Record<string, OccurrenceResult> = { ...results };
  next[key] = { status: result.status, at, ...(result.updatedAt ? { updatedAt: result.updatedAt } : {}) };
  return { ok: true, results: next, changed: true };
}

/** The result of an occurrence (pending when nothing was recorded) */
export function getOccurrenceResult(results: OccurrenceResults, key: string): OccurrenceResult {
  return (Object.hasOwn(results, key) ? results[key] : undefined) ?? { status: 'pending', at: null };
}

export interface OccurrenceSummary {
  /** Occurrences that started up to now (cancelled exceptions excluded) */
  past: number;
  done: number;
  failed: number;
  /** Cancelled by the person (the result), not the cancelled exceptions of the rule */
  cancelled: number;
  doing: number;
  /** Past occurrences without a final result */
  pending: number;
  /** First occurrence from now on without a final result */
  next: Occurrence | null;
  /** The series has more past occurrences than one query lists: counts cover the first ones */
  truncated: boolean;
}

const FINAL: ReadonlySet<OccurrenceStatus> = new Set(['done', 'failed', 'cancelled']);

/** Occurrences ahead looked at to find the next one without a final result (bounded work per evaluation) */
const NEXT_LOOKAHEAD = 64;

/** Counts of the results of the occurrences that already started, and the next one to do */
export function summarizeOccurrences(rule: RecurrenceRule, results: OccurrenceResults, now: Date): OccurrenceSummary {
  const all = expandOccurrences(rule, getEarliestStart(rule), new Date(now.getTime() + 1));
  const summary: OccurrenceSummary = { past: 0, done: 0, failed: 0, cancelled: 0, doing: 0, pending: 0, next: null, truncated: all.truncated };
  for (const o of all.occurrences) {
    if (o.start.getTime() > now.getTime()) continue;
    summary.past++;
    const r = getOccurrenceResult(results, o.key);
    if (r.status === 'done') summary.done++;
    else if (r.status === 'failed') summary.failed++;
    else if (r.status === 'cancelled') summary.cancelled++;
    else if (r.status === 'doing') summary.doing++;
    else summary.pending++;
  }
  // The next occurrence to do: looked for among the next NEXT_LOOKAHEAD ones (bounded work per evaluation)
  const ahead = expandOccurrences(rule, now, new Date(MAX_INSTANT_MS), { limit: NEXT_LOOKAHEAD });
  summary.next = ahead.occurrences.find((o) => !FINAL.has(getOccurrenceResult(results, o.key).status)) ?? null;
  return summary;
}

const MAX_INSTANT_MS = 8.64e15;

/**
 * Successes counted with a daily quota: at most ONE success per local date of the series zone
 * (the effective date of the occurrence, after its exception), so two occurrences moved to the same
 * day count once. Keys that are not occurrences of the rule (or were cancelled) are ignored.
 */
export function countSuccessesByLocalDay(rule: RecurrenceRule, results: OccurrenceResults): { successes: number; days: string[]; ignored: string[] } {
  const days = new Set<string>();
  const ignored: string[] = [];
  for (const [key, r] of Object.entries(results)) {
    if (r.status !== 'done') continue;
    const occ = resolveOccurrence(rule, key);
    if (!occ) {
      ignored.push(key);
      continue;
    }
    const day = getLocalDateKey(occ.start, rule.zone);
    if (days.has(day)) ignored.push(key);
    else days.add(day);
  }
  return { successes: days.size, days: [...days].sort(), ignored: ignored.sort() };
}
