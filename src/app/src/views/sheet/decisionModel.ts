import type { DecisionSelection } from '@plan/config';
import { applyOps, evaluatePlan, planIntent, type CompiledPlan, type Evaluation, type Intent, type LineStateMap, type StateMap } from '@plan/core';

/**
 * REQ_DECISION_ROUTES_UI and REQ_DECISION_DISCARD_UI: what the decision card shows and sends.
 *
 *  · Single selection → radios, multiple → checkboxes. What the person marks is a provisional
 *    selection (a draft) apart from the saved result; the main action says how many routes it
 *    activates, «Cancel» goes back to the saved selection and nothing is sent until it is confirmed.
 *  · Every option has «Discard» / «Restore» next to it. Discarding never closes the decision (even
 *    with one option left) and never chooses one; with every option discarded the card says so and
 *    nothing is chosen. A chosen option is not discarded (unchoose it first).
 *  · The effect of a change (which steps leave the route, which open) is simulated with the engine
 *    before it is applied, so progress already saved is never changed silently.
 *  · Editor: reducing the cardinality (multiple → single) with several routes chosen asks which one
 *    to keep, showing the progress of each branch (`analyzeCardinalityChange`).
 */

export type OptionStatus = 'chosen' | 'available' | 'discarded' | 'unavailable';

export interface DecisionRow {
  label: string;
  note: string | null;
  detour: boolean;
  status: OptionStatus;
  /** Marked in the provisional selection */
  marked: boolean;
  expired: boolean;
  canDiscard: boolean;
  canRestore: boolean;
}

export interface DecisionView {
  selection: DecisionSelection;
  rows: DecisionRow[];
  /** The saved result */
  saved: string[];
  /** The provisional selection */
  draft: string[];
  /** The draft differs from the saved result */
  changed: boolean;
  /** Routes the confirmation leaves active */
  activates: number;
  /** Multiple: the saved selection is complete */
  closed: boolean;
  allDiscarded: boolean;
  /** Its requirements are met: a selection can be confirmed */
  ready: boolean;
}

/** The saved selection of a decision (single: its choice; multiple: the chosen set) */
export function savedSelection(ev: Evaluation, id: string): string[] {
  const d = ev.decisions[id];
  if (d) return [...d.chosen];
  const choice = ev.nodes[id]?.choice ?? null;
  return choice ? [choice] : [];
}

export function buildDecisionView(plan: CompiledPlan, ev: Evaluation, id: string, draft: readonly string[] | null): DecisionView {
  const node = plan.nodes[id];
  const ne = ev.nodes[id];
  const selection: DecisionSelection = node?.selection ?? 'single';
  const saved = savedSelection(ev, id);
  const discarded = new Set(ev.decisions[id]?.discarded ?? ne?.record.discarded ?? []);
  const options = ev.options[id] ?? [];
  const labels = new Set(options.map((o) => o.label));
  const current = (draft ?? saved).filter((x) => labels.has(x) && !discarded.has(x));
  const rows: DecisionRow[] = options.map((o) => {
    const chosen = saved.includes(o.label);
    const isDiscarded = discarded.has(o.label);
    const status: OptionStatus = chosen ? 'chosen' : isDiscarded ? 'discarded' : o.disabled ? 'unavailable' : 'available';
    return { label: o.label, note: o.note, detour: o.exception, status, marked: current.includes(o.label), expired: o.expired, canDiscard: !chosen && !isDiscarded, canRestore: isDiscarded };
  });
  const same = current.length === saved.length && current.every((x) => saved.includes(x));
  return {
    selection,
    rows,
    saved,
    draft: current,
    changed: !same,
    activates: current.length,
    closed: !!ev.decisions[id]?.closed,
    allDiscarded: options.length > 0 && options.every((o) => discarded.has(o.label)),
    ready: !!ne?.ready,
  };
}

/** Marks or unmarks an option in the provisional selection (radios replace, checkboxes add) */
export function toggleDraftOption(view: DecisionView, option: string): string[] {
  const row = view.rows.find((r) => r.label === option);
  if (!row || row.status === 'discarded' || (row.status === 'unavailable' && !row.marked)) return view.draft;
  if (view.selection === 'single') return row.marked ? [] : [option];
  return row.marked ? view.draft.filter((x) => x !== option) : [...view.draft, option];
}

/** The intent that confirms the provisional selection (`close`: multiple, the selection is complete) */
export function draftIntent(nodeId: string, view: DecisionView, close = false): Intent {
  if (view.selection === 'single') return { type: 'choose', nodeId, option: view.draft[0] ?? null };
  return { type: 'choose-many', nodeId, options: [...view.draft], close: close && view.draft.length > 0 };
}

export interface IntentEffects {
  /** The engine refuses it (text code of the intent) */
  rejected: boolean;
  /** Steps that leave the route */
  excluded: string[];
  /** Steps that become available */
  opened: string[];
  /** Of the steps that leave the route, those with progress already saved */
  withProgress: string[];
}

/** What an intent would change, simulated with the engine (nothing is sent) */
export function simulateIntent(plan: CompiledPlan, ev: Evaluation, state: StateMap, now: Date, lines: LineStateMap, intent: Intent): IntentEffects {
  const r = planIntent(plan, ev, intent);
  if (r.rejected || !r.ops.length) return { rejected: !!r.rejected, excluded: [], opened: [], withProgress: [] };
  const after = evaluatePlan(plan, applyOps(state, r.ops, now.toISOString()), now, lines);
  const excluded: string[] = [];
  const opened: string[] = [];
  for (const k of plan.topo) {
    if (k === intent.nodeId) continue;
    const a = ev.nodes[k];
    const b = after.nodes[k];
    if (!a || !b || a.status === b.status) continue;
    if (b.status === 'excluded' && a.status !== 'excluded') excluded.push(k);
    else if (b.status === 'available') opened.push(k);
  }
  const withProgress = excluded.filter((k) => {
    const rec = ev.nodes[k]?.record;
    return !!rec && (rec.checked || rec.choice !== null || rec.phase === 'doing' || (rec.contributions?.length ?? 0) > 0 || (rec.money?.length ?? 0) > 0);
  });
  return { rejected: false, excluded, opened, withProgress };
}

/**
 * Steps of the branch of option `option`: reached from the decision through it and through no other
 * option (a step where the routes join again belongs to none of them), in plan order
 */
export function listBranchSteps(plan: CompiledPlan, id: string, option: string): string[] {
  const own = reachThrough(plan, id, option);
  const others = new Set<string>();
  for (const o of plan.decisions[id] ?? []) if (o.label !== option) for (const k of reachThrough(plan, id, o.label)) others.add(k);
  return plan.topo.filter((k) => own.has(k) && !others.has(k));
}

function reachThrough(plan: CompiledPlan, id: string, option: string): Set<string> {
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const ei of plan.out[id] ?? []) {
    const e = plan.edges[ei];
    if (e && !e.back && e.option === option) queue.push(e.to);
  }
  while (queue.length) {
    const k = queue.shift() as string;
    if (seen.has(k) || k === id) continue;
    seen.add(k);
    for (const ei of plan.out[k] ?? []) {
      const e = plan.edges[ei];
      if (e && !e.back && e.kind !== 'link') queue.push(e.to);
    }
  }
  return seen;
}

export interface BranchProgress {
  option: string;
  steps: number;
  done: number;
  doing: number;
}

export interface CardinalityChange {
  /** The change needs the person to resolve the selection first */
  needsResolution: boolean;
  /** The routes chosen now, with the progress of their branches */
  branches: BranchProgress[];
}

/**
 * REQ_DECISION_ROUTES_UI: going from multiple to single with several routes chosen must be resolved
 * explicitly (which route stays); nothing is unchosen silently and the progress of each branch is
 * shown. Going to multiple, or with at most one route chosen, needs nothing.
 */
export function analyzeCardinalityChange(plan: CompiledPlan, ev: Evaluation, id: string, to: DecisionSelection): CardinalityChange {
  const chosen = savedSelection(ev, id);
  const branches = chosen.map((option): BranchProgress => {
    const steps = listBranchSteps(plan, id, option);
    return { option, steps: steps.length, done: steps.filter((k) => ev.nodes[k]?.done).length, doing: steps.filter((k) => ev.nodes[k]?.doing).length };
  });
  return { needsResolution: to === 'single' && chosen.length > 1, branches };
}

/** The intent that keeps only `keep` before the decision becomes single (sent while it is still multiple) */
export function resolveToSingleIntent(nodeId: string, keep: string): Intent {
  return { type: 'choose-many', nodeId, options: [keep], close: false };
}
