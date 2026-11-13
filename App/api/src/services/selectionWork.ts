import { atomsOf, refsOfDate, START_ID, type CompiledPlan, type DateExpr } from '@plan/core';

/** Conservative dependency components for a single bulk completion request. */
export function selectionComponents(plan: CompiledPlan): (id: string) => number {
  const index = new Map(plan.topo.map((id, position) => [id, position]));
  const sets = new Int32Array(index.size).fill(-1);
  const find = (position: number): number => {
    let root = position;
    while (sets[root]! >= 0) root = sets[root]!;
    while (position !== root) {
      const parent = sets[position]!;
      sets[position] = root;
      position = parent;
    }
    return root;
  };
  const link = (left: string, right: string) => {
    if (left === START_ID || right === START_ID) return;
    const a = index.get(left);
    const b = index.get(right);
    if (a === undefined || b === undefined) return;
    let from = find(a);
    let to = find(b);
    if (from === to) return;
    if (sets[from]! > sets[to]!) [from, to] = [to, from];
    sets[from] = sets[from]! + sets[to]!;
    sets[to] = from;
  };
  const linkDate = (owner: string, expr: DateExpr | null) => {
    for (const ref of refsOfDate(expr)) link(owner, ref.id);
  };

  for (const { from, to } of plan.edges) link(from, to);
  for (const [child, parent] of Object.entries(plan.groups?.parents ?? {})) link(child, parent);
  const gateTargets = new Map<string, string>();
  const xor = new Map<string, string>();
  for (const id of plan.gates ?? []) {
    const gate = plan.nodes[id]?.gate;
    if (!gate) continue;
    for (const uid of gate.targets) {
      const prior = gateTargets.get(uid);
      if (prior) link(id, prior);
      else gateTargets.set(uid, id);
      const target = plan.uidToId[uid];
      if (target) link(id, target);
    }
    if (gate.exclusive) {
      const prior = xor.get(gate.exclusive);
      if (prior) link(id, prior);
      else xor.set(gate.exclusive, id);
    }
  }
  const laneGates = new Map(plan.lanes.map(({ id, uid }) => [id, gateTargets.get(uid)]));

  for (const id of plan.topo) {
    const node = plan.nodes[id];
    if (!node) continue;
    const laneGate = laneGates.get(node.lane);
    if (laneGate) link(id, laneGate);
    for (const atom of atomsOf(node.blockIf)) link(id, atom.id);
    for (const value of Object.values(node.timing)) if (value && 'type' in value) linkDate(id, value);
    for (const option of node.options ?? []) linkDate(id, option.hard);
    linkDate(id, node.successGoal?.closes ?? null);
    linkDate(id, node.input?.min ?? null);
    linkDate(id, node.input?.max ?? null);
  }
  return (id) => {
    const position = index.get(id);
    return position === undefined ? -1 : find(position);
  };
}
