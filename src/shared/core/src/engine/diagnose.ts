import { endOfDay, startOfDay, type ResolvedDate } from '../dates.ts';
import { formatReq } from '../expr/req.ts';
import type { CompiledPlan, ReqAtom, ReqExpr } from '../model.ts';
import type { Evaluation, NodeEval } from './evaluate.ts';

/**
 * Why a step cannot be done, and how to get there (AP2_ANALIZAR_REQUISITOS, AP2_EXPLICAR_BLOQUEOS).
 *
 * analyzeRequirements walks the requirements upstream from the step to the original causes, with
 * the real semantics of the evaluator: «all» gathers the causes of every part still missing; «any»
 * keeps every alternative apart, with whether it is still viable; a chosen, discarded or open option
 * of a decision, waits and timers, «not before», blocking events, occupied XOR groups, partial
 * quantities and payments, failed and overdue steps, cancelled lines and steps. Every ancestor is
 * analysed once (memoized by step), shared ancestors are not repeated, and a cycle (which the
 * compiler normally rejects) cuts the walk with a «cycle» cause instead of looping.
 *
 * explainBlock turns the analysis into a plan of actions in stages (a topological order): every
 * cause is a first-stage action (the ones in the same stage can be done in parallel), then each step
 * that waited only for them, and the requested step last. A wait with a known end is flagged in its
 * stage. Example (the one of the spec): A requires B, B requires C and D, D's deadline passed →
 *   causes: D overdue (A → B → D: reschedule, or confirm the exception) and C pending (A → B → C)
 *   stages: [C complete ‖ D reschedule | confirm-exception] → [B complete] → [A complete]
 */

export type CauseKind =
  | 'pending' // a requirement that can be done now
  | 'locked' // (internal) a requirement waiting for its own requirements
  | 'manual' // blocked by hand
  | 'condition' // blocked by its «blocked_if»
  | 'waiting' // a wait / timer that has not completed
  | 'not-before' // its «not before» has not arrived
  | 'event-block' // an active blocking event
  | 'exclusive' // its XOR group is occupied by another step
  | 'decision' // a decision still open: an option must be chosen
  | 'discarded' // the option needed was discarded (it can be restored)
  | 'route' // another option was chosen (a branch not taken)
  | 'partial' // a quantity below the threshold asked
  | 'payment' // a payment not confirmed / money not available
  | 'overdue' // its deadline or its date passed
  | 'failed' // failed for another reason (marked as failed, attempts, goal)
  | 'cancelled' // cancelled (by the person or its line)
  | 'checklist' // items of its checklist pending
  | 'input' // a value must be entered
  | 'cycle'; // a cycle in the requirements

export type ResolutionKind =
  'complete' | 'wait' | 'reschedule' | 'confirm-exception' | 'choose' | 'restore-option' | 'end-event' | 'wait-release' | 'contribute' | 'pay' | 'add-funds' | 'unblock' | 'reopen' | 'complete-checklist' | 'fill-input' | 'resolve-cycle';

export interface Cause {
  /** Key of the step where the cause is */
  node: string;
  uid: string;
  kind: CauseKind;
  /** From the analysed step down to the cause (keys), the analysed step first */
  chain: string[];
  /** When it ends by itself, when known (waits, «not before», blocking events) */
  until: Date | null;
  /** Ways to resolve it, the first one preferred */
  resolutions: ResolutionKind[];
  params: Record<string, string | number>;
}

export interface Alternative {
  /** The alternative as text («B or C» → «B», «C») */
  expr: string;
  satisfied: boolean;
  /** It can still be met */
  viable: boolean;
  causes: Cause[];
}

export interface RequirementAnalysis {
  target: string;
  /** The step can be done now */
  actionable: boolean;
  /** Rules of the step itself (its deadline, a block, its checklist…) */
  own: Cause[];
  /** Causes in its requirements («all» of them; the alternatives of an «any» are apart) */
  causes: Cause[];
  /** Alternatives of the «any» requirements still not met */
  alternatives: Alternative[];
  /** Steps in a cycle, when one was found */
  cycles: string[][];
}

const DEAD = new Set(['excluded', 'cancelled', 'failed']);
/**
 * Dead for a reason of its own (not only because what comes after it cannot happen: a step pruned
 * because its successors failed or were excluded can still be done once they are fixed)
 */
const isDeadItself = (ne: NodeEval): boolean => DEAD.has(ne.status) && ne.failedBy !== 'downstream' && ne.excludedBy !== 'prune';
const isActionable = (plan: CompiledPlan, id: string): boolean => {
  const n = plan.nodes[id];
  return !!n && (n.checkable || n.kind === 'decision');
};

function startOf(d: ResolvedDate): Date {
  return d.dateOnly ? startOfDay(d.date) : d.date;
}

/** The impediments of one step itself (not of its requirements), with the chain given */
function ownCauses(plan: CompiledPlan, ev: Evaluation, id: string, chain: string[]): Cause[] {
  const n = plan.nodes[id];
  const ne = ev.nodes[id];
  if (!n || !ne || ne.done) return [];
  const mk = (kind: CauseKind, resolutions: ResolutionKind[], params: Record<string, string | number> = {}, until: Date | null = null): Cause => ({ node: id, uid: n.uid, kind, chain, until, resolutions, params: { title: n.title, ...params } });
  const out: Cause[] = [];
  if (ne.status === 'cancelled') out.push(mk('cancelled', ['reopen'], { by: ne.cancelledBy ?? 'line' }));
  else if (ne.status === 'failed' && (ne.failedBy === 'deadline' || ne.failedBy === 'late')) out.push(mk('overdue', ['reschedule', 'confirm-exception'], { by: ne.failedBy }));
  else if (ne.status === 'failed' && (ne.failedBy === 'forced' || ne.failedBy === 'attempts' || ne.failedBy === 'goal')) out.push(mk('failed', ['reopen'], { by: ne.failedBy }));
  if (isDeadItself(ne)) return out;
  const br = ne.blockReason;
  if (br?.kind === 'manual') out.push(mk('manual', ['unblock', 'confirm-exception'], { reason: br.text }));
  else if (br?.kind === 'condition') out.push(mk('condition', ['unblock', 'confirm-exception']));
  else if (br?.kind === 'event') out.push(mk('event-block', ['wait-release', 'end-event'], { controllers: br.sources.join(', '), reason: br.reason ?? '' }, br.until));
  else if (br?.kind === 'exclusive') out.push(mk('exclusive', ['wait-release'], { group: br.group, occupant: br.occupant ?? '' }, br.occupant ? (endOfStep(ev.nodes[br.occupant]) ?? null) : null));
  if (ne.timing.notYet && ne.timing.notBefore) out.push(mk('not-before', ['wait', 'confirm-exception'], {}, startOf(ne.timing.notBefore)));
  if (ne.status === 'available' && ne.timing.overdue) out.push(mk('overdue', ['complete', 'reschedule'], { by: 'due' }));
  if (ne.checklist && ne.checklist.done < ne.checklist.total) out.push(mk('checklist', ['complete-checklist', 'confirm-exception'], { n: ne.checklist.total - ne.checklist.done }));
  if (ne.needsInput && !ne.done && n.input) out.push(mk('input', ['fill-input'], { label: n.input.label }));
  if (ne.quantity && !ne.quantity.complete) out.push(mk('partial', ['contribute', 'confirm-exception'], { missing: ne.quantity.missingText, unit: ne.quantity.unit }));
  if (ne.money && !ne.money.satisfied)
    out.push(
      mk('payment', ne.money.mode === 'payment' ? ['pay', 'confirm-exception'] : ['add-funds', 'confirm-exception'], {
        mode: ne.money.mode,
        missing: ne.money.mode === 'payment' ? ne.money.missingToPayMinor : ne.money.missingFundsMinor,
        currency: ne.money.currency,
      }),
    );
  if (n.kind === 'wait' && ne.ready && !ne.done) {
    const at = ne.timing.autoAt ?? ne.timing.scheduled;
    out.push(mk('waiting', ['wait', 'complete'], {}, at ? startOf(at) : null));
  }
  return out;
}

function endOfStep(ne: NodeEval | undefined): Date | null {
  const e = ne?.timing.end ?? ne?.timing.scheduled;
  return e ? (e.dateOnly ? endOfDay(e.date) : e.date) : null;
}

interface Walked {
  /** Causes below this step (chains start at the step) */
  causes: Cause[];
  alternatives: Alternative[];
  cycles: string[][];
}

export function analyzeRequirements(plan: CompiledPlan, ev: Evaluation, nodeId: string): RequirementAnalysis {
  const memo = new Map<string, Walked>();
  const visiting: string[] = [];

  /** Causes that keep `id` from being done (its own and the ones of its requirements) */
  const walkStep = (id: string): Walked => {
    const known = memo.get(id);
    if (known) return known;
    const n = plan.nodes[id];
    const ne = ev.nodes[id];
    if (!n || !ne) return { causes: [], alternatives: [], cycles: [] };
    if (visiting.includes(id)) {
      const cyc = [...visiting.slice(visiting.indexOf(id)), id];
      return { causes: [{ node: id, uid: n.uid, kind: 'cycle', chain: [id], until: null, resolutions: ['resolve-cycle'], params: { cycle: cyc.join(' → '), title: n.title } }], alternatives: [], cycles: [cyc] };
    }
    if (ne.done) {
      memo.set(id, { causes: [], alternatives: [], cycles: [] });
      return { causes: [], alternatives: [], cycles: [] };
    }
    visiting.push(id);
    const own = ownCauses(plan, ev, id, [id]);
    // A step that failed or was excluded because of what it requires: the cause is upstream
    const upstream = n.req ? walkReq(n.req, id) : { causes: [], alternatives: [], cycles: [] };
    visiting.pop();
    const result: Walked = { causes: [...own, ...upstream.causes], alternatives: upstream.alternatives, cycles: upstream.cycles };
    // A requirement with nothing to do inside it but still not done: it must be completed itself
    if (!result.causes.length && !result.alternatives.some((a) => !a.satisfied) && isActionable(plan, id) && !isDeadItself(ne)) {
      result.causes.push({ node: id, uid: n.uid, kind: n.kind === 'decision' ? 'decision' : 'pending', chain: [id], until: null, resolutions: [n.kind === 'decision' ? 'choose' : 'complete'], params: { title: n.title } });
    }
    memo.set(id, result);
    return result;
  };

  const prefix = (w: Walked, head: string): Walked => ({
    causes: w.causes.map((c) => ({ ...c, chain: [head, ...c.chain] })),
    alternatives: w.alternatives.map((a) => ({ ...a, causes: a.causes.map((c) => ({ ...c, chain: [head, ...c.chain] })) })),
    cycles: w.cycles,
  });

  const atomCauses = (a: ReqAtom, owner: string): Walked => {
    const target = plan.nodes[a.id];
    const te = ev.nodes[a.id];
    if (!target || !te) return { causes: [], alternatives: [], cycles: [] };
    if (a.option !== null) {
      const d = ev.decisions[a.id];
      if (d?.chosen.includes(a.option) && te.ready) return { causes: [], alternatives: [], cycles: [] };
      const base = { node: a.id, uid: target.uid, chain: [a.id], until: null, params: { title: target.title, option: a.option } };
      if (d?.discarded.includes(a.option)) return { causes: [{ ...base, kind: 'discarded', resolutions: ['restore-option'] }], alternatives: [], cycles: [] };
      if (d && d.chosen.length && (d.selection === 'single' || d.closed)) return { causes: [{ ...base, kind: 'route', resolutions: ['choose'], params: { ...base.params, chosen: d.chosen.join(', ') } }], alternatives: [], cycles: [] };
      // The decision is still open (or not ready): first what it needs, then choose the option
      const up = prefix(walkStep(a.id), owner);
      const inner = up.causes.filter((c) => !(c.node === a.id && (c.kind === 'decision' || c.kind === 'pending')));
      return { causes: [...inner.map((c) => ({ ...c, chain: c.chain.slice(1) })), { ...base, kind: 'decision', resolutions: ['choose'] }], alternatives: up.alternatives, cycles: up.cycles };
    }
    if (a.min || a.measure) {
      if (te.quantity && a.min)
        return {
          causes: [
            {
              node: a.id,
              uid: target.uid,
              kind: 'partial',
              chain: [a.id],
              until: null,
              resolutions: ['contribute'],
              params: { title: target.title, threshold: `${a.min.amount}${a.min.percent ? '%' : ''}`, achieved: te.quantity.achievedText, unit: te.quantity.unit },
            },
          ],
          alternatives: [],
          cycles: [],
        };
      if (te.money)
        return {
          causes: [
            {
              node: a.id,
              uid: target.uid,
              kind: 'payment',
              chain: [a.id],
              until: null,
              resolutions: [a.measure ? 'add-funds' : te.money.mode === 'payment' ? 'pay' : 'add-funds'],
              params: { title: target.title, currency: te.money.currency, mode: a.measure ? 'funds' : te.money.mode },
            },
          ],
          alternatives: [],
          cycles: [],
        };
    }
    if (te.done) return { causes: [], alternatives: [], cycles: [] };
    return walkStep(a.id);
  };

  /** Causes that keep the expression from holding (chains start below `owner`) */
  const walkReq = (e: ReqExpr, owner: string): Walked => {
    if (e.op === 'atom') {
      if (reqHolds(e)) return { causes: [], alternatives: [], cycles: [] };
      return prefix(atomCauses(e.atom, owner), owner);
    }
    if (e.op === 'not') return { causes: [], alternatives: [], cycles: [] };
    if (e.op === 'all') {
      const parts = e.items.filter((x) => !reqHolds(x)).map((x) => walkReq(x, owner));
      return { causes: parts.flatMap((p) => p.causes), alternatives: parts.flatMap((p) => p.alternatives), cycles: parts.flatMap((p) => p.cycles) };
    }
    // «any»: satisfied by one alternative, or every alternative apart
    if (reqHolds(e)) return { causes: [], alternatives: [], cycles: [] };
    const alternatives = e.items.map((x): Alternative => {
      const w = walkReq(x, owner);
      const viable = !w.causes.some((c) => c.kind === 'route' || c.kind === 'cancelled' || (c.kind === 'failed' && !c.resolutions.includes('reopen')) || c.kind === 'cycle');
      return { expr: formatReq(x), satisfied: false, viable, causes: w.causes };
    });
    return { causes: [], alternatives, cycles: [] };
  };

  /** Does a requirement hold in the evaluation? (the evaluator's semantics) */
  const reqHolds = (e: ReqExpr): boolean => {
    if (e.op === 'atom') {
      const te = ev.nodes[e.atom.id];
      if (!te) return false;
      if (e.atom.option !== null) return !!ev.decisions[e.atom.id]?.chosen.includes(e.atom.option) && te.ready;
      if (e.atom.measure) return !!te.money?.fundsReady;
      if (e.atom.min) return thresholdHeld(te, e.atom);
      return te.done;
    }
    if (e.op === 'not') return !reqHolds(e.item);
    return e.op === 'all' ? e.items.every(reqHolds) : e.items.some(reqHolds);
  };

  const n = plan.nodes[nodeId];
  const ne = ev.nodes[nodeId];
  if (!n || !ne) return { target: nodeId, actionable: false, own: [], causes: [], alternatives: [], cycles: [] };
  visiting.push(nodeId);
  const own = ownCauses(plan, ev, nodeId, [nodeId]);
  const up = n.req ? walkReq(n.req, nodeId) : { causes: [], alternatives: [], cycles: [] };
  visiting.pop();
  // Every cause once (a shared ancestor is reached by several chains: the shortest chain is kept)
  const unique = new Map<string, Cause>();
  for (const c of up.causes) {
    const key = `${c.node}|${c.kind}`;
    const prev = unique.get(key);
    if (!prev || c.chain.length < prev.chain.length) unique.set(key, c);
  }
  return {
    target: nodeId,
    actionable: ne.status === 'available' && !ne.done,
    own,
    causes: [...unique.values()],
    alternatives: up.alternatives,
    cycles: up.cycles,
  };
}

function thresholdHeld(te: NodeEval, a: ReqAtom): boolean {
  if (!a.min) return te.done;
  if (te.quantity) {
    const req = te.quantity.required;
    const goal = a.min.percent ? (req * a.min.amount) / 100 : a.min.amount;
    return te.quantity.achieved >= goal;
  }
  if (te.money) {
    const measured = te.money.mode === 'payment' ? te.money.paidMinor : te.money.freeMinor;
    return a.min.percent ? measured * 100 >= a.min.amount * te.money.requiredMinor : te.money.satisfied;
  }
  return te.done;
}

/* ───────────── Explanation and plan of actions (AP2_EXPLICAR_BLOQUEOS) ───────────── */

export interface ActionStep {
  node: string;
  uid: string;
  /** The preferred action, then the other possible ones */
  action: ResolutionKind;
  alternatives: ResolutionKind[];
  reason: CauseKind;
  /** It resolves by itself at this instant (a wait, a «not before», a blocking event) */
  until: Date | null;
}

export interface ActionStage {
  index: number;
  /** Actions that can be done in parallel */
  steps: ActionStep[];
  /** Something in this stage only needs waiting */
  waits: boolean;
}

export interface BlockExplanation {
  target: string;
  /** The rule that keeps the step from being done now (null: it can be done) */
  rule: 'requirements' | 'own' | 'requirements-and-own' | null;
  analysis: RequirementAnalysis;
  /** Topological plan: the causes first, the requested step last */
  stages: ActionStage[];
  /** Alternatives («any») still open, as text */
  openAlternatives: string[];
  /** Nothing can make the step possible any more (every alternative is dead): what would have to change */
  impossible: boolean;
}

export function explainBlock(plan: CompiledPlan, ev: Evaluation, nodeId: string): BlockExplanation {
  const analysis = analyzeRequirements(plan, ev, nodeId);
  const ne = ev.nodes[nodeId];
  // The plan follows the AND causes and, for an «any», the first viable alternative
  const viable = analysis.alternatives.filter((a) => a.viable);
  const chosenAlt = viable[0];
  const causes = [...analysis.causes, ...(chosenAlt?.causes ?? [])];
  const impossible = (analysis.alternatives.length > 0 && !viable.length) || causes.some((c) => c.kind === 'route' || c.kind === 'cycle') || (!!ne && (ne.status === 'excluded' || ne.status === 'cancelled'));
  // Every step on a chain must be completed after what is below it: stage = 1 + the deepest stage below
  const stageOf = new Map<string, number>();
  const actionOf = new Map<string, ActionStep>();
  for (const c of causes) {
    const leaf = c.chain[c.chain.length - 1] as string;
    const leafStage = Math.max(stageOf.get(leaf) ?? 0, 1);
    stageOf.set(leaf, leafStage);
    if (!actionOf.has(leaf) || (actionOf.get(leaf)?.action === 'complete' && c.resolutions[0] !== 'complete'))
      actionOf.set(leaf, { node: leaf, uid: c.uid, action: c.resolutions[0] ?? 'complete', alternatives: c.resolutions.slice(1), reason: c.kind, until: c.until });
    // Up the chain: every intermediate step and the target
    for (let i = c.chain.length - 2; i >= 0; i--) {
      const id = c.chain[i] as string;
      const below = stageOf.get(c.chain[i + 1] as string) ?? 1;
      stageOf.set(id, Math.max(stageOf.get(id) ?? 0, below + 1));
      if (!actionOf.has(id)) {
        const n = plan.nodes[id];
        actionOf.set(id, { node: id, uid: n?.uid ?? '', action: n?.kind === 'decision' ? 'choose' : 'complete', alternatives: [], reason: 'locked', until: null });
      }
    }
  }
  // The step itself: its own rules, and last of all
  if (ne && !ne.done) {
    const ownAction = analysis.own[0];
    const top = Math.max(0, ...[...stageOf.values()]) + (causes.length ? 0 : 1);
    if (!stageOf.has(nodeId)) stageOf.set(nodeId, Math.max(top, 1));
    const n = plan.nodes[nodeId];
    actionOf.set(nodeId, {
      node: nodeId,
      uid: n?.uid ?? '',
      action: ownAction?.resolutions[0] ?? (n?.kind === 'decision' ? 'choose' : 'complete'),
      alternatives: ownAction?.resolutions.slice(1) ?? [],
      reason: ownAction?.kind ?? 'pending',
      until: ownAction?.until ?? null,
    });
  }
  const byStage = new Map<number, ActionStep[]>();
  for (const [id, st] of stageOf) {
    const a = actionOf.get(id);
    if (!a) continue;
    byStage.set(st, [...(byStage.get(st) ?? []), a]);
  }
  const order = (id: string) => plan.nodes[id]?.topo ?? 0;
  const stages: ActionStage[] = [...byStage.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, steps], i) => {
      const sorted = steps.sort((x, y) => order(x.node) - order(y.node));
      return { index: i + 1, steps: sorted, waits: sorted.some((s) => s.action === 'wait' || s.action === 'wait-release') };
    });
  const hasReq = analysis.causes.length > 0 || analysis.alternatives.some((a) => !a.satisfied);
  const hasOwn = analysis.own.length > 0;
  const rule: BlockExplanation['rule'] = ne?.done || (analysis.actionable && !hasOwn) ? null : hasReq && hasOwn ? 'requirements-and-own' : hasReq ? 'requirements' : hasOwn ? 'own' : null;
  return { target: nodeId, rule, analysis, stages: rule === null && !causes.length ? [] : stages, openAlternatives: viable.map((a) => a.expr), impossible };
}
