import { HOUR_MS, MINUTE_MS } from '@plan/config';
import { atomsOf, usesToday, type CompiledPlan, type DateExpr, type DateUnit, type Evaluation, type PlanNode } from '@plan/core';

/**
 * The guided practice (an optional, repeatable exercise after the tour): the person builds by hand a
 * small plan of two lines, and this model looks at the plan to tell what is done and what comes next.
 *
 *   START → A → B → C → D (the goal of the first line)
 *   START → E → F → G     (the goal of the second line)
 *
 *  · A, B, D, E and F are normal activities (tasks);
 *  · B also needs F (a requirement from the other line);
 *  · C can start 1 hour after B is done and has 4 hours to be done (not before B.done + 1 h, hard
 *    deadline B.done + 5 h, or the start of C + 4 h);
 *  · G must be done within a week (a hard deadline at most a week after the practice started).
 *
 * Only lines created after the practice started count (the plan may have others). Nothing depends
 * on the names the person writes: the steps are recognised by how they are linked, so they can be
 * created in any order and with any titles; the stages are only the order in which the coach asks.
 */

export type PracticeStage = 'line1' | 'a' | 'b' | 'c' | 'd' | 'line2' | 'e' | 'f' | 'g' | 'cross' | 'window' | 'week';

export const PRACTICE_STAGES: readonly PracticeStage[] = ['line1', 'a', 'b', 'c', 'd', 'line2', 'e', 'f', 'g', 'cross', 'window', 'week'];

/** Why a stage is not done yet although something was written (the coach says how to fix it) */
export type PracticeHint =
  | 'not-task'
  | 'not-goal'
  | 'no-not-before'
  | 'not-before-wrong'
  | 'no-deadline'
  | 'soft-deadline'
  | 'deadline-wrong'
  | 'deadline-moves'
  | 'deadline-far';

export interface PracticeBinding {
  line1: string | null;
  line2: string | null;
  /** Keys (ids) of the steps found, by their letter */
  steps: Partial<Record<'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g', string>>;
}

export interface PracticeReport {
  done: Readonly<Record<PracticeStage, boolean>>;
  hints: Partial<Record<PracticeStage, PracticeHint>>;
  /** The first stage left (null: everything is done) */
  current: PracticeStage | null;
  completed: number;
  binding: PracticeBinding;
}

export interface PracticeStart {
  /** When it started (ms) */
  startedAt: number;
  /** Uids of the lines the plan had then */
  baseline: readonly string[];
}

/** One week, and the slack allowed for «within a week» (a day picked at the end of the seventh day) */
const WEEK_MS = 7 * 24 * HOUR_MS;
const WEEK_SLACK_MS = 24 * HOUR_MS;

const UNIT_MS: Partial<Record<DateUnit, number>> = { min: MINUTE_MS, h: HOUR_MS, d: 24 * HOUR_MS, w: 7 * 24 * HOUR_MS };

/** The offset of a date expression in ms (null when a unit has no fixed length: business days, months…) */
function offsetMs(e: DateExpr & { type: 'calc' }): number | null {
  let total = 0;
  for (const o of e.offsets) {
    const ms = UNIT_MS[o.unit];
    if (ms === undefined) return null;
    total += o.n * ms;
  }
  return total;
}

/** `expr` is «<id>.<field> + ms» */
function isRelative(expr: DateExpr | null, id: string, field: string, ms: number): boolean {
  if (!expr || expr.type !== 'calc' || expr.base.type !== 'ref') return false;
  return expr.base.id === id && expr.base.field === field && offsetMs(expr) === ms;
}

/** The steps of a line that can be part of the exercise (no notes, no start, no occurrences of a series) */
function stepsOf(plan: CompiledPlan, laneId: string): PlanNode[] {
  return Object.values(plan.nodes)
    .filter((n) => n.lane === laneId && n.kind !== 'note' && n.kind !== 'start' && !n.series)
    .sort((x, y) => x.topo - y.topo);
}

/** The steps of a line in a chain: the first needs nothing of its line, every next one needs the previous one */
function chainOf(plan: CompiledPlan, laneId: string, length: number): PlanNode[] {
  const own = stepsOf(plan, laneId);
  const ids = new Set(own.map((n) => n.id));
  const inLine = (n: PlanNode) => atomsOf(n.req).filter((a) => ids.has(a.id) && a.id !== n.id).map((a) => a.id);
  const chain: PlanNode[] = [];
  const first = own.find((n) => inLine(n).length === 0);
  if (!first) return chain;
  chain.push(first);
  while (chain.length < length) {
    const prev = chain[chain.length - 1]!;
    const next = own.find((n) => !chain.includes(n) && inLine(n).includes(prev.id));
    if (!next) break;
    chain.push(next);
  }
  return chain;
}

interface Candidate {
  report: PracticeReport;
  score: number;
}

function evaluateWith(plan: CompiledPlan, ev: Evaluation | null, start: PracticeStart, line1: string | null, line2: string | null): Candidate {
  const lane1 = line1 ? plan.lanes.find((l) => l.uid === line1) : undefined;
  const lane2 = line2 ? plan.lanes.find((l) => l.uid === line2) : undefined;
  const [a, b, c, d] = lane1 ? chainOf(plan, lane1.id, 4) : [];
  const [e, f, g] = lane2 ? chainOf(plan, lane2.id, 3) : [];
  const task = (n: PlanNode | undefined) => !!n && n.kind === 'task';
  const hints: Partial<Record<PracticeStage, PracticeHint>> = {};

  const done: Record<PracticeStage, boolean> = {
    line1: !!lane1,
    a: task(a),
    b: task(b),
    c: !!c,
    d: task(d) && lane1?.objective === d?.id,
    line2: !!lane2,
    e: task(e),
    f: task(f),
    g: !!g,
    cross: !!b && !!f && atomsOf(b.req).some((x) => x.id === f.id),
    window: false,
    week: false,
  };
  for (const [stage, n] of [['a', a], ['b', b], ['d', d], ['e', e], ['f', f]] as const) if (n && !task(n)) hints[stage] = 'not-task';
  if (task(d) && lane1?.objective !== d?.id) hints.d = 'not-goal';

  // C: not before «B done + 1 h», a hard deadline 4 hours later
  if (b && c) {
    const t = c.timing;
    const notBefore = isRelative(t.notBefore, b.id, 'done', HOUR_MS);
    const hard = isRelative(t.hard, b.id, 'done', 5 * HOUR_MS) || isRelative(t.hard, c.id, 'notBefore', 4 * HOUR_MS);
    const soft = isRelative(t.due, b.id, 'done', 5 * HOUR_MS) || isRelative(t.due, c.id, 'notBefore', 4 * HOUR_MS);
    done.window = notBefore && hard;
    if (!t.notBefore) hints.window = 'no-not-before';
    else if (!notBefore) hints.window = 'not-before-wrong';
    else if (!t.hard) hints.window = soft ? 'soft-deadline' : 'no-deadline';
    else if (!hard) hints.window = 'deadline-wrong';
  }

  // G: a hard deadline within a week of the start of the practice (a fixed one: «today» moves)
  if (g) {
    const expr = g.timing.hard;
    const at = ev?.nodes[g.id]?.timing.hard?.date.getTime() ?? null;
    const dayStart = new Date(start.startedAt);
    dayStart.setHours(0, 0, 0, 0);
    if (!expr) hints.week = g.timing.due ? 'soft-deadline' : 'no-deadline';
    else if (usesToday(expr)) hints.week = 'deadline-moves';
    else if (at === null || at < dayStart.getTime() || at > start.startedAt + WEEK_MS + WEEK_SLACK_MS) hints.week = 'deadline-far';
    else done.week = true;
  }

  const completed = PRACTICE_STAGES.filter((s) => done[s]).length;
  const current = PRACTICE_STAGES.find((s) => !done[s]) ?? null;
  const steps: PracticeBinding['steps'] = {};
  for (const [k, n] of [['a', a], ['b', b], ['c', c], ['d', d], ['e', e], ['f', f], ['g', g]] as const) if (n) steps[k] = n.id;
  return { report: { done, hints, current, completed, binding: { line1: lane1?.uid ?? null, line2: lane2?.uid ?? null, steps } }, score: completed };
}

/**
 * What the person has done of the exercise. The new lines are tried in every order (the first one
 * created is usually the first line, but not necessarily): the order that fits best wins, the first
 * new line first on a tie.
 */
export function practiceReport(plan: CompiledPlan, ev: Evaluation | null, start: PracticeStart): PracticeReport {
  const baseline = new Set(start.baseline);
  const fresh = plan.lanes.filter((l) => !l.synthetic && !l.archived && !baseline.has(l.uid)).sort((x, y) => x.order - y.order);
  let best = evaluateWith(plan, ev, start, fresh[0]?.uid ?? null, fresh[1]?.uid ?? null);
  for (const x of fresh)
    for (const y of [null, ...fresh]) {
      if (y && y.uid === x.uid) continue;
      const c = evaluateWith(plan, ev, start, x.uid, y?.uid ?? null);
      if (c.score > best.score) best = c;
    }
  return best.report;
}

/** The lines made in the practice (to remove them at the end, if the person wants) */
export function practiceLines(plan: CompiledPlan, start: PracticeStart): string[] {
  const baseline = new Set(start.baseline);
  return plan.lanes.filter((l) => !l.synthetic && !baseline.has(l.uid)).map((l) => l.uid);
}
