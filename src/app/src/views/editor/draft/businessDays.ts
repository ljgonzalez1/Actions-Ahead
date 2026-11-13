import { addBusinessDays, isBusinessDay, makeCalendar, startOfDay, toISODate, type CompiledPlan, type Evaluation } from '@plan/core';
import { EMPTY_DATE, type DateValue } from '../model.ts';

/**
 * REQ_DATES_BUSINESS_DAYS_EDITOR: the rule «N business days after completing X» (`X.done + N bd`) of any
 * date of a step, edited in both modes with the same pieces: the requirement chosen by its uid (kept
 * as its key in the document), an integer N ≥ 0, the date of the step it computes, and a preview with
 * the working calendar of the plan (its workdays and holidays) from the real completion of X — or the
 * pending state while X is not done. Counting starts the day after the completion (N = 0: the day of
 * the completion itself). A reference to the step itself or to a step that comes after it would form
 * a circle and is refused.
 */

export type BusinessRuleProblem = 'step-missing' | 'step-unknown' | 'self' | 'cycle' | 'not-integer' | 'negative';

export interface BusinessRulePreview {
  /** pending: X is not done yet · computed: the date is known · invalid: see `problem` */
  status: 'pending' | 'computed' | 'invalid';
  problem: BusinessRuleProblem | null;
  /** When X was done (its effective completion) */
  anchor: Date | null;
  /** The resulting day */
  result: Date | null;
  /** Days that were not counted (weekends and holidays), YYYY-MM-DD */
  skipped: string[];
  /** Of those, the plan's holidays */
  holidays: string[];
}

/** The date is a business-day rule on the completion of another step */
export function isBusinessDayRule(v: DateValue): boolean {
  return v.mode === 'relative' && v.field === 'done' && v.unit === 'bd' && (v.sign === '+' || v.amount === '0' || v.amount === '');
}

/** A rule «N business days after completing `step`» */
export function makeBusinessDayRule(step: string, n: string): DateValue {
  return { ...EMPTY_DATE, mode: 'relative', step, field: 'done', sign: '+', amount: n, unit: 'bd' };
}

/** Steps that come after `id` (transitively, without loop returns): a date of `id` cannot wait for them */
export function listDescendants(plan: CompiledPlan, id: string): Set<string> {
  const out = new Set<string>();
  const queue = [id];
  while (queue.length) {
    const k = queue.shift() as string;
    for (const ei of plan.out[k] ?? []) {
      const e = plan.edges[ei];
      if (!e || e.back || e.implicit || e.kind === 'link') continue;
      if (!out.has(e.to)) {
        out.add(e.to);
        queue.push(e.to);
      }
    }
  }
  return out;
}

/** Reads N: an integer ≥ 0 written with digits only (no decimals, no sign) */
export function readBusinessDays(text: string): { ok: true; n: number } | { ok: false; problem: 'not-integer' | 'negative' } {
  const t = text.trim();
  if (/^-\s*\d+$/.test(t)) return { ok: false, problem: 'negative' };
  if (!/^\d{1,4}$/.test(t)) return { ok: false, problem: 'not-integer' };
  return { ok: true, n: Number(t) };
}

/** The preview of the rule of step `self` (its key; null for a step being created) */
export function previewBusinessDayRule(plan: CompiledPlan, ev: Evaluation | null, self: string | null, v: DateValue): BusinessRulePreview {
  const invalid = (problem: BusinessRuleProblem): BusinessRulePreview => ({ status: 'invalid', problem, anchor: null, result: null, skipped: [], holidays: [] });
  if (!v.step) return invalid('step-missing');
  if (!plan.nodes[v.step]) return invalid('step-unknown');
  if (self && v.step === self) return invalid('self');
  if (self && listDescendants(plan, self).has(v.step)) return invalid('cycle');
  const n = readBusinessDays(v.amount || '0');
  if (!n.ok) return invalid(n.problem);
  const ne = ev?.nodes[v.step];
  const doneAt = ne?.done ? (ne.record.doneAt ?? null) : null;
  if (!doneAt) return { status: 'pending', problem: null, anchor: null, result: null, skipped: [], holidays: [] };
  const anchor = new Date(doneAt);
  const cal = makeCalendar(plan.workdays, plan.holidays);
  const day = startOfDay(anchor);
  const result = addBusinessDays(day, n.n, cal);
  const skipped: string[] = [];
  const holidays: string[] = [];
  for (let d = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1); d.getTime() < result.getTime(); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    if (!isBusinessDay(d, cal)) {
      const iso = toISODate(d);
      skipped.push(iso);
      if (cal.holidays.has(iso)) holidays.push(iso);
    }
  }
  return { status: 'computed', problem: null, anchor, result, skipped, holidays };
}
