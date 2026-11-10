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
    if (!canBeGated(task) || task.series ||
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

export const canBeGated = (task: TaskDef): boolean => ['task', 'wait', 'doc', 'cloud', 'decision'].includes(task.kind);

/** Synthetic vertices order gate windows, XOR peers and whole lanes without adding diagram edges. */
export function gateEvaluationOrder(
  tasks: readonly TaskDef[],
  lanes: PlanDefinition['lanes'],
  anchorsOf: (task: TaskDef) => ReadonlySet<string>,
): { vertices: string[]; edges: Array<[string, string]> } {
  const vertices: string[] = [];
  const edges: Array<[string, string]> = [];
  const sources = tasks.filter((task) => task.gate);
  if (!sources.some((task) => task.gate?.mode === 'scheduled')) return { vertices, edges };

  const groups = new Map<string, TaskDef[]>();
  for (const task of sources) {
    const group = task.gate!.exclusive;
    const key = group ? `\u0000xor:${group}` : `\u0000gate:${task.id}`;
    const members = groups.get(key) ?? [];
    members.push(task);
    groups.set(key, members);
  }
  const tasksByUid = new Map(tasks.map((task) => [task.uid, task]));
  const lanesByUid = new Map(lanes.map((lane) => [lane.uid, lane.id]));
  const laneVertices = new Map<string, string>();
  for (const [key, members] of groups) {
    const anchors = new Set<string>();
    for (const source of members) {
      if (source.gate?.mode !== 'scheduled') continue;
      for (const id of anchorsOf(source)) {
        anchors.add(id);
        edges.push([id, source.id]);
      }
    }
    if (!anchors.size) continue;
    vertices.push(key);
    for (const id of anchors) edges.push([id, key]);
    const targets = new Set(members.flatMap((task) => task.gate?.targets ?? []));
    for (const uid of targets) {
      const task = tasksByUid.get(uid);
      if (task && canBeGated(task)) edges.push([key, task.id]);
      const lane = lanesByUid.get(uid);
      if (!lane) continue;
      let vertex = laneVertices.get(lane);
      if (!vertex) {
        vertex = `\u0000lane:${lane}`;
        laneVertices.set(lane, vertex);
        vertices.push(vertex);
      }
      edges.push([key, vertex]);
    }
    if (members.length > 1) for (const member of members) edges.push([key, member.id]);
  }
  if (laneVertices.size) for (const task of tasks) {
    const vertex = laneVertices.get(task.lane);
    if (vertex && canBeGated(task)) edges.push([vertex, task.id]);
  }
  return { vertices, edges };
}

interface Active { id: string; gate: EventGate; until: Date | null; explicit: boolean }

export function gateReasons(plan: CompiledPlan, state: StateMap, now: Date, dates: DateResolver): (node: PlanNode) => GateReason | null {
  if (!plan.gates?.length) return () => null;
  const lanes = new Map(plan.lanes.map((lane) => [lane.id, lane]));
  const byTarget = new Map<string, string[]>();
  const byGroup = new Map<string, string[]>();
  const active = new Map<string, Active | null>();
  const resolvedGroups = new Map<string, { occupants: Active[]; conflict: boolean }>();
  const nowMs = now.getTime();

  for (const id of plan.gates) {
    const gate = plan.nodes[id]?.gate;
    if (!gate) continue;
    for (const key of gate.targets) {
      const sources = byTarget.get(key) ?? [];
      sources.push(id);
      byTarget.set(key, sources);
    }
    if (gate.exclusive) {
      const members = byGroup.get(gate.exclusive) ?? [];
      members.push(id);
      byGroup.set(gate.exclusive, members);
    }
  }

  const resolveGate = (id: string): Active | null => {
    const node = plan.nodes[id];
    const gate = node?.gate;
    const record = state[id];
    if (!node || !gate || lanes.get(node.lane)?.cancelled || record?.checked || hasConfirmedDecision(record) || record?.phase === 'cancelled' || record?.phase === 'failed') return null;
    const explicit = record?.phase === 'doing';
    if (gate.mode === 'doing') return explicit ? { id, gate, explicit, until: null } : null;
    const start = dates.resolve(node.timing.date);
    const end = dates.resolve(node.timing.dateEnd) ?? (start && node.timing.duration ? addDuration(start, node.timing.duration, dates.calendar) : null);
    if (!start || !end || nowMs < resolvedStartMs(start) || nowMs >= resolvedStartMs(end)) return null;
    return { id, gate, explicit, until: new Date(resolvedStartMs(end)) };
  };
  const activeAt = (id: string): Active | null => {
    if (active.has(id)) return active.get(id) ?? null;
    const result = resolveGate(id);
    active.set(id, result);
    return result;
  };
  const groupAt = (name: string) => {
    const saved = resolvedGroups.get(name);
    if (saved) return saved;
    const candidates = (byGroup.get(name) ?? []).map(activeAt).filter((source): source is Active => source !== null);
    const explicit = candidates.filter((source) => source.explicit);
    const occupants = explicit.length === 1 ? explicit : candidates;
    const result = { occupants, conflict: occupants.length > 1 };
    resolvedGroups.set(name, result);
    return result;
  };
  const reason = (kind: GateReason['kind'], sources: Active[]): GateReason => ({
    kind,
    controllers: sources.map((source) => source.id),
    until: sources.reduce<Date | null>((latest, source, index) => {
      if (index === 0) return source.until;
      return latest && source.until ? (latest > source.until ? latest : source.until) : null;
    }, null),
  });
  return (node) => {
    const group = node.gate?.exclusive;
    if (group && (byGroup.get(group)?.length ?? 0) > 1) {
      const { conflict, occupants } = groupAt(group);
      if (conflict) return reason('gate-conflict', occupants);
      if (occupants.length && occupants[0]!.id !== node.id) return reason('exclusive', occupants);
    }
    const lane = lanes.get(node.lane);
    const direct = byTarget.get(node.uid);
    const inLane = lane ? byTarget.get(lane.uid) : undefined;
    if (!direct && !inLane) return null;
    const sourceIds = new Set([...(direct ?? []), ...(inLane ?? [])]);
    const sources: Active[] = [];
    for (const id of sourceIds) {
      if (id === node.id) continue;
      const key = plan.nodes[id]?.gate?.exclusive;
      if (key) {
        const { conflict, occupants } = groupAt(key);
        if (!conflict && occupants[0]?.id === id) sources.push(occupants[0]);
      } else {
        const source = activeAt(id);
        if (source) sources.push(source);
      }
    }
    return sources.length ? reason('event', sources) : null;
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
