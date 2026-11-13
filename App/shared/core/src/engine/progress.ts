import type { Issue, IssueCode, IssueParams } from '../issues.ts';
import type { CompiledPlan, DeclaredState, NodeRecord, ReqExpr, SourcePath, StateMap } from '../model.ts';
import { conflictingOccupant } from './gates.ts';
import { evaluatePlan } from './evaluate.ts';
import { applyDecisionFields, decisionStateOf, hasConfirmedDecision, sameConfirmedOptions } from './decision.ts';

/**
 * Progress declared in a file («state» of the steps) that contradicts the plan or itself. They are
 * warnings (the file is accepted, and the progress applied as written), each one naming the step,
 * what is wrong and how to fix it:
 *  · progress-early      done (or decided) while a requirement is not done
 *  · progress-branch     done, but it belongs to an option of a decision that has another choice
 *  · progress-blocked    done while the step is blocked (by hand or by «blocked_if»)
 *  · progress-order      done before the date a requirement was done (state.at)
 *  · progress-future     done on a date that has not arrived yet
 *  · progress-at-pending a completion date (state.at) on a step that says it is pending
 *
 * The progress of the steps the file does not declare is the current one (`base`: the database,
 * by step uid), so a file that only marks the new steps is checked against what is already done.
 */

/** A completion date this far ahead is in the future (a time zone or a typo of minutes is not) */
const FUTURE_MARGIN_MS = 12 * 60 * 60 * 1000;

const EMPTY: NodeRecord = { checked: false, choice: null, value: null, iteration: 0, doneAt: null, failedAck: null, updatedAt: null };


/** The instant of a completion date: an ISO instant (as stored) or a plan date (YYYY-MM-DD[ HH:MM], local) */
function instant(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(iso);
  const t = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 12), Number(m[5] ?? 0)).getTime() : Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** A whole day is kept at noon (local): its time is not shown nor compared */
const isNoon = (t: number): boolean => {
  const d = new Date(t);
  return d.getHours() === 12 && d.getMinutes() === 0 && d.getSeconds() === 0;
};
const dayOf = (t: number): number => {
  const d = new Date(t);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
};

/** A completion date as a plan writes it (the interface formats it per language) */
function planText(iso: string | null | undefined): string {
  const t = instant(iso);
  if (t === null) return iso ?? '';
  const d = new Date(t);
  if (!isNoon(t)) return d.toISOString();
  const part = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${part(d.getMonth() + 1)}-${part(d.getDate())}`;
}

/** The steps an expression requires directly (every item of «and», the atoms themselves) */
function directAtoms(e: ReqExpr | null): Array<{ id: string; option: string | null }> {
  if (!e) return [];
  if (e.op === 'atom') return [{ id: e.atom.id, option: e.atom.option }];
  if (e.op === 'all') return e.items.flatMap(directAtoms);
  return [];
}

/** Every option of a decision an expression needs (also inside «or»: the first one that fails is reported) */
function optionAtoms(e: ReqExpr | null): Array<{ id: string; option: string }> {
  if (!e) return [];
  if (e.op === 'atom') return e.atom.option ? [{ id: e.atom.id, option: e.atom.option }] : [];
  if (e.op === 'not') return [];
  return e.items.flatMap(optionAtoms);
}

const isDone = (d: DeclaredState, kind: string): boolean => d.checked === true || (kind === 'decision' && hasConfirmedDecision(d));

export function checkDeclaredProgress(plan: CompiledPlan, base?: Readonly<Record<string, NodeRecord>>, now: Date = new Date()): Issue[] {
  const issues: Issue[] = [];
  const declaredIds = plan.topo.filter((id) => plan.nodes[id]?.declared);
  const needsEvaluation = declaredIds.length > 0 || !!plan.gates?.length;
  if (!needsEvaluation && !base) return issues;

  // The progress the plan will have: what the file declares over what is already there
  const state: Record<string, NodeRecord> = {};
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n) continue;
    const previous = base?.[n.uid];
    const prev = previous ?? EMPTY;
    const d = n.declared;
    const fields = d ? applyDecisionFields(prev, d) : prev;
    if (fields.decision || fields.choice) {
      const { confirmed, discarded } = decisionStateOf(fields);
      const marked = [...confirmed, ...discarded];
      const options = n.kind === 'decision' ? new Set(plan.decisions[id]?.map((option) => option.label)) : new Set<string>();
      const unknown = marked.filter((label) => !options.has(label));
      const tooMany = n.decisionMode !== 'many' && confirmed.length > 1;
      if (unknown.length || tooMany) {
        issues.push({
          severity: 'error', code: 'decision-state-conflict', params: { step: id, options: (unknown.length ? unknown : confirmed).join(', ') },
          nodeId: id, path: [...(n.src ?? []), d?.decision ? 'state' : tooMany ? 'decision_mode' : 'options'],
        });
      }
    }
    if (!d) {
      if (needsEvaluation && previous) state[id] = prev;
      continue;
    }
    const checked = d.checked ?? prev.checked;
    const done = checked || (n.kind === 'decision' && hasConfirmedDecision(fields));
    const completion = n.kind === 'decision' && !sameConfirmedOptions(prev, fields) ? now.toISOString() : prev.doneAt;
    const { decision: _previousDecision, ...rest } = prev;
    state[id] = { ...rest, ...fields, checked, phase: done ? null : d.phase !== undefined ? d.phase : prev.phase, exceptions: d.exceptions === undefined ? prev.exceptions : d.exceptions ?? undefined, timerPaused: !done && (d.timerPaused ?? prev.timerPaused), value: d.value !== undefined ? d.value : prev.value, doneAt: done ? (d.doneAt ?? completion) : null };
  }
  const conflict = conflictingOccupant(plan, state);
  if (conflict) {
    const node = plan.nodes[conflict];
    issues.push({ severity: 'error', code: 'state-invalid', params: { step: conflict, value: 'exclusive gate already occupied' },
      nodeId: conflict, path: [...(node?.src ?? []), 'state'] });
  }
  if (!declaredIds.length) return issues;
  const ev = evaluatePlan(plan, state as StateMap, now);
  const push = (code: IssueCode, params: IssueParams, id: string, path: SourcePath | null) =>
    issues.push({ severity: 'warning', code, params, nodeId: id, ...(path ? { path: [...path, 'state'] } : {}) });

  for (const id of declaredIds) {
    const n = plan.nodes[id];
    const d = n?.declared;
    const ne = ev.nodes[id];
    if (!n || !d || !ne) continue;
    const at = instant(d.doneAt);

    if (d.doneAt && (d.checked === false || n.kind === 'decision' && !hasConfirmedDecision(state[id]))) push('progress-at-pending', { step: id, date: planText(d.doneAt) }, id, n.src);
    if (at !== null && at > now.getTime() + FUTURE_MARGIN_MS) push('progress-future', { step: id, date: planText(d.doneAt) }, id, n.src);
    if (!isDone(d, n.kind)) continue;

    if (ne.status === 'excluded' && ne.excludedBy === 'route') {
      // The option it needs is not the one chosen
      const wrong = optionAtoms(n.req).find((a) => !ev.nodes[a.id]?.confirmedOptions?.includes(a.option));
      if (wrong) {
        push('progress-branch', { step: id, decision: wrong.id, option: wrong.option, chosen: ev.nodes[wrong.id]?.confirmedOptions?.join(', ') ?? '' }, id, n.src);
        continue;
      }
    }
    if (ne.blockReason) {
      push('progress-blocked', { step: id, reason: ne.blockReason.kind === 'manual' ? ne.blockReason.text : '', condition: ne.blockReason.kind === 'condition' ? 1 : 0 }, id, n.src);
      continue;
    }
    if (!ne.done && ne.waitingOn.length) {
      push('progress-early', { step: id, missing: ne.waitingOn.join(', '), count: ne.waitingOn.length }, id, n.src);
      continue;
    }
    // Dates: never before what it requires
    if (at !== null) {
      for (const a of directAtoms(n.req)) {
        const ref = state[a.id];
        const refAt = instant(ref?.doneAt);
        if (refAt === null) continue;
        // A later day; on the same day only when both have a time
        const exact = /T\d{2}:\d{2}:\d{2}/.test(d.doneAt ?? '') && /T\d{2}:\d{2}:\d{2}/.test(ref?.doneAt ?? '');
        const later = exact ? refAt > at : dayOf(refAt) > dayOf(at) || (dayOf(refAt) === dayOf(at) && !isNoon(at) && !isNoon(refAt) && refAt > at);
        if (later) {
          push('progress-order', { step: id, date: planText(d.doneAt), ref: a.id, refDate: planText(ref?.doneAt) }, id, n.src);
          break;
        }
      }
    }
  }
  return issues;
}
