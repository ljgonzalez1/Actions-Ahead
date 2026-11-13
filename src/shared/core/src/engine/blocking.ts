import { endOfDay, startOfDay, type ResolvedDate } from '../dates.ts';
import type { CompiledPlan, PlanNode } from '../model.ts';
import type { NodeEval } from './evaluate.ts';

/**
 * Blocking events and XOR groups (REQ_BLOCKING_MODEL, REQ_BLOCKING_EVAL): pure functions over an
 * evaluation, applied by evaluatePlan after its forward pass (a blocked step is not done either
 * way, so its successors are not affected by when the block is applied).
 *
 * Directed rules («blocks: { targets, reason, when }»):
 *   · a controller is ACTIVE when it is confirmed (not excluded, cancelled, failed nor done) and
 *       – when: doing  → it is in «doing» (from entering doing until it is done, paused or cancelled);
 *       – when: window → now ∈ [start, end) of its scheduled range and its requirements are met
 *         (or it is doing). A whole-day end includes that day: the window closes at the next midnight;
 *   · a future, cancelled or finished event blocks nothing; a step already done keeps its state
 *     (the history is never changed by a rule);
 *   · while ANY applicable source is active the target stays blocked; `until` is the latest known
 *     end of the active sources (null when one of them has no known end: it ends with the event);
 *   · the controller itself is never blocked by its own rule (it must stay reachable to finish or
 *     cancel it, even when it blocks its own line); cycles controller ↔ target are rejected when
 *     compiling (block-rule-cycle).
 *
 * XOR groups («exclusive: KEY»): at most ONE active occupant.
 *   · the legitimate occupant is the member in «doing» that started first; without one, the only
 *     member whose confirmed window is active;
 *   · while there is an occupant every other pending member is blocked (it waits for the release);
 *   · imported windows that overlap without a legitimate occupant (two or more active windows and
 *     nobody doing) are a CONFLICT: no window occupies the group, the members are flagged (and
 *     classified as a time conflict) and the first one that enters doing becomes the occupant;
 *   · two members in doing at once (data from two devices) keep only the earliest as occupant and
 *     flag the conflict: there are never two valid occupants. The server enforces it atomically.
 */

export interface BlockSource {
  /** Key of the controlling step */
  controller: string;
  reason: string | null;
  /** When the block is known to end (null: when the event finishes) */
  until: Date | null;
}

export interface ExclusiveState {
  group: string;
  occupant: string | null;
  /** Members in conflict (overlapping windows without an occupant, or two in doing) */
  conflict: string[];
}

const DEAD = new Set(['excluded', 'cancelled', 'failed', 'info']);

/** The confirmed window [start, end) of a step, from its scheduled range (null without a range) */
export function getStepWindow(ne: NodeEval): { start: Date; end: Date } | null {
  const t = ne.timing;
  if (!t.scheduled) return null;
  const startOf = (d: ResolvedDate): Date => (d.dateOnly ? startOfDay(d.date) : d.date);
  const endOf = (d: ResolvedDate): Date => (d.dateOnly ? new Date(endOfDay(d.date).getTime() + 1) : d.date);
  const start = startOf(t.scheduled);
  const endRef = t.end ?? t.scheduled;
  const end = endOf(endRef);
  return end.getTime() > start.getTime() ? { start, end } : null;
}

const inWindow = (w: { start: Date; end: Date } | null, now: Date): boolean => !!w && w.start.getTime() <= now.getTime() && now.getTime() < w.end.getTime();

/** Is a blocking controller active now? (and until when, when known) */
export function describeControllerActivity(node: PlanNode, ne: NodeEval, now: Date): { active: boolean; until: Date | null } {
  const rule = node.blocks;
  if (!rule || ne.done || DEAD.has(ne.status)) return { active: false, until: null };
  const w = getStepWindow(ne);
  if (rule.activation === 'doing') return { active: ne.doing, until: ne.doing && w && w.end.getTime() > now.getTime() ? w.end : null };
  const active = inWindow(w, now) && (ne.ready || ne.doing);
  return { active, until: active && w ? w.end : null };
}

/** Is a member of an XOR group occupying it by its window (without being doing)? */
const occupiesByWindow = (ne: NodeEval, now: Date): boolean => !ne.doing && (ne.ready || ne.status === 'blocked') && inWindow(getStepWindow(ne), now);

/** Steps a rule targets (lines expanded to their steps and the steps shared with them) */
export function listBlockTargets(plan: CompiledPlan, controller: string): string[] {
  const rule = plan.nodes[controller]?.blocks;
  if (!rule) return [];
  const out = new Set<string>();
  for (const t of rule.targets) {
    if (t.kind === 'step') out.add(t.id);
    else for (const id of plan.topo) if (plan.nodes[id]?.lane === t.id || plan.nodes[id]?.shared.includes(t.id)) out.add(id);
  }
  out.delete(controller);
  return [...out].filter((id) => plan.nodes[id]?.kind !== 'start');
}

/**
 * Applies the active blocking events and the XOR groups to an evaluation (in place). Returns the
 * XOR states (with their conflicts) by group key.
 */
export function applyEventBlocks(plan: CompiledPlan, nodes: Record<string, NodeEval>, now: Date): Record<string, ExclusiveState> {
  // Directed rules
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    const ne = nodes[id];
    if (!n?.blocks || !ne) continue;
    const act = describeControllerActivity(n, ne, now);
    if (!act.active) continue;
    for (const target of listBlockTargets(plan, id)) {
      const te = nodes[target];
      if (!te) continue;
      te.blockedBy.push({ controller: id, reason: n.blocks.reason, until: act.until });
    }
  }
  for (const id of plan.topo) {
    const ne = nodes[id];
    if (!ne || !ne.blockedBy.length || ne.done || DEAD.has(ne.status)) continue;
    const until = ne.blockedBy.some((b) => b.until === null) ? null : new Date(Math.max(...ne.blockedBy.map((b) => (b.until as Date).getTime())));
    if (!ne.blockReason) ne.blockReason = { kind: 'event', sources: ne.blockedBy.map((b) => b.controller), until, reason: ne.blockedBy.find((b) => b.reason)?.reason ?? null };
    ne.status = 'blocked';
    ne.ready = false;
  }

  // XOR groups
  const states: Record<string, ExclusiveState> = {};
  for (const [group, members] of Object.entries(plan.exclusives ?? {})) {
    const live = members.filter((m) => {
      const ne = nodes[m];
      return !!ne && !ne.done && !DEAD.has(ne.status);
    });
    const doing = live.filter((m) => nodes[m]?.doing).sort((a, b) => (nodes[a]?.startedAt ?? '￿').localeCompare(nodes[b]?.startedAt ?? '￿') || (plan.nodes[a]?.topo ?? 0) - (plan.nodes[b]?.topo ?? 0));
    const windows = live.filter((m) => occupiesByWindow(nodes[m] as NodeEval, now));
    let occupant: string | null = doing[0] ?? null;
    let conflict: string[] = [];
    if (doing.length > 1) conflict = doing;
    else if (!occupant) {
      if (windows.length === 1) occupant = windows[0] ?? null;
      else if (windows.length > 1) conflict = windows;
    }
    const state: ExclusiveState = { group, occupant, conflict };
    states[group] = state;
    for (const m of members) {
      const ne = nodes[m];
      if (!ne) continue;
      ne.exclusive = state;
      if (!occupant || m === occupant || ne.done || DEAD.has(ne.status)) continue;
      if (!ne.blockReason) ne.blockReason = { kind: 'exclusive', group, occupant, conflict };
      ne.status = 'blocked';
      ne.ready = false;
    }
  }
  return states;
}
