import { addDuration, resolvedStartMs, type DateResolver } from '../dates.ts';
import type { Issue } from '../issues.ts';
import type { CompiledPlan, PlanDefinition, PlanNode, StateMap, TaskDef } from '../model.ts';
import { hasConfirmedDecision } from './decision.ts';

export interface EventGate {
  mode: 'doing' | 'scheduled';
  targets: string[];
  exclusive: string | null;
  reason: string | null;
}

export interface GateReason {
  kind: 'event' | 'exclusive' | 'gate-conflict';
  controllers: string[];
  until: Date | null;
}

export function validateGates(def: PlanDefinition): Issue[] {
  const sources = def.tasks.filter((task) => !!task.gate);
  if (!sources.length) return [];
  const tasks = new Map(def.tasks.map((task) => [task.uid, task]));
  const lines = new Set(def.lanes.map((line) => line.uid));
  const laneUids = new Map(def.lanes.map((line) => [line.id, line.uid]));
  const lineSources = new Map<string, TaskDef[]>();
  for (const task of sources) {
    const uid = laneUids.get(task.lane);
    if (!uid) continue;
    const prior = lineSources.get(uid) ?? [];
    prior.push(task);
    lineSources.set(uid, prior);
  }
  const issues: Issue[] = [];
  const invalid = (task: TaskDef, value: string) => issues.push({
    severity: 'fatal', code: 'value-not-allowed', params: { field: 'gate', value, step: task.id }, nodeId: task.id,
    path: [...(task.src ?? []), 'gate'],
  });
  const edges = new Map<string, Set<string>>();
  const degrees = new Map(sources.map((task) => [task.uid, 0]));
  for (const task of sources) {
    const g = task.gate!;
    const next = new Set<string>();
    edges.set(task.uid, next);
    if (!['task', 'wait', 'doc', 'cloud', 'decision'].includes(task.kind) || task.series ||
        (g.mode === 'scheduled' && (!task.timing.date || (!task.timing.dateEnd && !task.timing.duration)))) invalid(task, g.mode);
    for (const ref of g.targets) {
      if (!lines.has(ref) && !tasks.has(ref) || ref === task.uid) {
        issues.push({ severity: 'fatal', code: 'ref-unknown', params: { owner: task.id, field: 'gate.targets', ref }, nodeId: task.id, path: [...(task.src ?? []), 'gate', 'targets'] });
        continue;
      }
      const peer = tasks.get(ref);
      if (peer?.gate) next.add(peer.uid);
      for (const other of lineSources.get(ref) ?? []) if (other.uid !== task.uid) next.add(other.uid);
    }
    for (const to of next) degrees.set(to, (degrees.get(to) ?? 0) + 1);
  }
  const free = sources.filter((task) => degrees.get(task.uid) === 0).map((task) => task.uid);
  for (let i = 0; i < free.length; i++) for (const next of edges.get(free[i]!) ?? []) {
    const remaining = (degrees.get(next) ?? 1) - 1;
    degrees.set(next, remaining);
    if (!remaining) free.push(next);
  }
  const cycle = sources.find((task) => (degrees.get(task.uid) ?? 0) > 0);
  if (cycle) issues.push({ severity: 'fatal', code: 'cycle', params: { cycle: 'gate.targets', step: cycle.id, ref: '' }, nodeId: cycle.id, path: [...(cycle.src ?? []), 'gate', 'targets'] });
  return issues;
}

interface Active { id: string; gate: EventGate; until: Date | null; explicit: boolean }

export function gateReasons(plan: CompiledPlan, state: StateMap, now: Date, dates: DateResolver): (node: PlanNode) => GateReason | null {
  if (!plan.gates?.length) return () => null;
  const lanes = new Map(plan.lanes.map((lane) => [lane.id, lane]));
  const byTarget = new Map<string, Active[]>();
  const byGroup = new Map<string, Active[]>();
  const nowMs = now.getTime();
  const directed = (source: Active) => {
    for (const key of source.gate.targets) {
      const list = byTarget.get(key) ?? [];
      list.push(source);
      byTarget.set(key, list);
    }
  };
  for (const id of plan.gates) {
    const node = plan.nodes[id];
    const gate = node?.gate;
    const record = state[id];
    if (!node || !gate || lanes.get(node.lane)?.cancelled || record?.checked || hasConfirmedDecision(record) || record?.phase === 'cancelled' || record?.phase === 'failed') continue;
    const explicit = record?.phase === 'doing';
    let until: Date | null = null;
    if (gate.mode === 'scheduled') {
      const start = dates.resolve(node.timing.date);
      const end = dates.resolve(node.timing.dateEnd) ?? (start && node.timing.duration ? addDuration(start, node.timing.duration, dates.calendar) : null);
      if (!start || !end || nowMs < resolvedStartMs(start) || nowMs >= resolvedStartMs(end)) continue;
      until = new Date(resolvedStartMs(end));
    } else if (!explicit) continue;
    const active = { id, gate, until, explicit };
    if (gate.exclusive) {
      const list = byGroup.get(gate.exclusive) ?? [];
      list.push(active);
      byGroup.set(gate.exclusive, list);
    } else directed(active);
  }

  const conflicts = new Set<string>();
  for (const [group, candidates] of byGroup) {
    if (candidates.length > 1) {
      const explicit = candidates.filter((candidate) => candidate.explicit);
      if (explicit.length === 1) byGroup.set(group, explicit);
      else { conflicts.add(group); continue; }
    }
    for (const winner of byGroup.get(group) ?? []) directed(winner);
  }

  const reason = (kind: GateReason['kind'], sources: Active[]): GateReason => ({
    kind,
    controllers: [...new Set(sources.map((source) => source.id))],
    until: sources.reduce<Date | null>((latest, source, index) => {
      if (index === 0) return source.until;
      return latest && source.until ? (latest > source.until ? latest : source.until) : null;
    }, null),
  });
  return (node) => {
    const group = node.gate?.exclusive;
    const occupants = group ? byGroup.get(group) : undefined;
    if (group && occupants?.length) {
      if (conflicts.has(group)) return reason('gate-conflict', occupants);
      if (occupants[0]?.id !== node.id) return reason('exclusive', occupants);
    }
    const lane = lanes.get(node.lane);
    const blocks = [...(byTarget.get(node.uid) ?? []), ...(lane ? byTarget.get(lane.uid) ?? [] : [])].filter((source) => source.id !== node.id);
    return blocks.length ? reason('event', blocks) : null;
  };
}

/** Called inside the plan's write transaction, including imports and changes to gate definitions. */
export function conflictingOccupant(plan: CompiledPlan, state: StateMap): string | null {
  if (!plan.gates?.length) return null;
  const cancelled = new Set(plan.lanes.filter((lane) => lane.cancelled).map((lane) => lane.id));
  const used = new Set<string>();
  for (const id of plan.gates) {
    const node = plan.nodes[id];
    const group = node?.gate?.exclusive;
    const record = state[id];
    if (!node || !group || cancelled.has(node.lane) || record?.phase !== 'doing' || record.checked || hasConfirmedDecision(record)) continue;
    if (used.has(group)) return id;
    used.add(group);
  }
  return null;
}
