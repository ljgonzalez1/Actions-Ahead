import { createDateResolver, startOfDay, type DateResolver, type ResolvedDate } from '../dates.ts';
import { EMPTY_RECORD, type BlockRule, type CompiledPlan, type NodeRecord, type StateMap, type XorRule } from '../model.ts';

/** A source of a temporary restriction. Never infer a dependency from a directed block. */
export interface ActiveBlocker {
  kind: 'event' | 'xor' | 'xor-conflict';
  controller: string;
  reason: string;
  group: string | null;
  from: string | null;
  until: string | null;
}

export interface BlockingSnapshot {
  byStep: Record<string, ActiveBlocker[]>;
  /** Groups with more than one active occupant are invalid, including imported state. */
  conflicts: Record<string, string[]>;
  occupants: Record<string, string[]>;
}

const lower = (d: ResolvedDate): number => (d.dateOnly ? startOfDay(d.date) : d.date).getTime();
const moment = (d: ResolvedDate | null): string | null => d?.date.toISOString() ?? null;

/**
 * All sources are resolved before evaluating a single step. The controller may be later
 * in topological or display order; its activity must not depend on its targets' status.
 * The interval is [from, until), including midnight boundaries for whole-day dates.
 */
function active(rule: BlockRule | XorRule, r: NodeRecord, dates: DateResolver, now: Date): { from: string | null; until: string | null } | null {
  if (r.phase === 'cancelled' || r.checked || r.choice !== null || (r.choices?.length ?? 0) > 0) return null;
  if (rule.when === 'doing') return r.phase === 'doing' ? { from: null, until: null } : null;
  const from = dates.resolve(rule.from);
  const until = dates.resolve(rule.until);
  if (!from || !until || lower(until) <= lower(from) || now.getTime() < lower(from) || now.getTime() >= lower(until)) return null;
  return { from: moment(from), until: moment(until) };
}

export function collectBlocking(plan: CompiledPlan, state: StateMap, now: Date, dates: DateResolver = createDateResolver(plan, state, now)): BlockingSnapshot {
  const byStep: Record<string, ActiveBlocker[]> = {};
  const conflicts: Record<string, string[]> = {};
  const occupants: Record<string, string[]> = {};
  const laneMembers: Record<string, string[]> = {};
  const laneByUid = new Map(plan.lanes.map((lane) => [lane.uid, lane]));
  const cancelledLanes = new Set(plan.lanes.filter((lane) => lane.cancelled).map((lane) => lane.id));
  for (const node of Object.values(plan.nodes)) (laneMembers[node.lane] ??= []).push(node.id);

  const add = (target: string, blocker: ActiveBlocker): void => {
    if (target === blocker.controller) return; // A controller is always accessible to release its own block.
    (byStep[target] ??= []).push(blocker);
  };

  const groupEntries = new Map<string, Array<{ id: string; active: { from: string | null; until: string | null } }>>();
  const groupMembers = new Map<string, string[]>();
  for (const node of Object.values(plan.nodes)) {
    const r = state[node.id] ?? EMPTY_RECORD;
    if (node.blocks) {
      const interval = active(node.blocks, r, dates, now);
      if (interval && !cancelledLanes.has(node.lane)) {
        for (const target of node.blocks.targets) {
          const blocker: ActiveBlocker = { kind: 'event', controller: node.id, reason: node.blocks.reason, group: null, ...interval };
          if (target.kind === 'step') {
            const targetId = plan.uidToId[target.uid];
            if (targetId) add(targetId, blocker);
          } else {
            const lane = laneByUid.get(target.uid);
            if (lane) for (const id of laneMembers[lane.id] ?? []) add(id, blocker);
          }
        }
      }
    }
    if (node.xor) {
      (groupMembers.get(node.xor.group) ?? (groupMembers.set(node.xor.group, []), groupMembers.get(node.xor.group)!)).push(node.id);
      const interval = active(node.xor, r, dates, now);
      if (interval && !cancelledLanes.has(node.lane)) {
        (groupEntries.get(node.xor.group) ?? (groupEntries.set(node.xor.group, []), groupEntries.get(node.xor.group)!)).push({ id: node.id, active: interval });
      }
    }
  }
  for (const [group, members] of groupMembers) {
    const holders = groupEntries.get(group) ?? [];
    occupants[group] = holders.map((h) => h.id);
    if (holders.length > 1) conflicts[group] = holders.map((h) => h.id);
    for (const member of members) {
      for (const holder of holders) {
        add(member, { kind: holders.length > 1 ? 'xor-conflict' : 'xor', controller: holder.id, reason: '', group, ...holder.active });
      }
    }
  }
  return { byStep, conflicts, occupants };
}
