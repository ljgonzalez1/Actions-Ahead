import { refsOfDate, type CompiledPlan, type DateExpr, type ReqExpr } from '@plan/core';

/**
 * A bulk selection only needs another full evaluation when an earlier write can
 * change the candidate's computed status. Link both ordinary dependencies and
 * implicit (non-drawn) dependencies, such as blocked_if and relative dates.
 *
 * Components are deliberately conservative: unrelated steps may share one
 * component, but steps whose availability can influence one another must not
 * be classified as independent. No state or evaluation is cached across calls.
 */
export function selectionComponents(plan: CompiledPlan): (id: string) => string {
  const parent = new Map(plan.topo.map((id) => [id, id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    let cursor = id;
    while (parent.get(cursor) !== root) {
      const next = parent.get(cursor) ?? root;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const link = (left: string, right: string): void => {
    if (!parent.has(left) || !parent.has(right)) return;
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(a, b);
  };
  const linkReq = (owner: string, expr: ReqExpr | null): void => {
    if (!expr) return;
    if (expr.op === 'atom') link(owner, expr.atom.id);
    else if (expr.op === 'not') linkReq(owner, expr.item);
    else for (const item of expr.items) linkReq(owner, item);
  };
  const linkDate = (owner: string, expr: DateExpr | null): void => {
    for (const ref of refsOfDate(expr)) link(owner, ref.id);
  };

  const groups = new Map<string, string>();
  const memberIds = new Map<string, string[]>();
  const laneIdByUid = new Map(plan.lanes.map((lane) => [lane.uid, lane.id]));
  for (const node of Object.values(plan.nodes)) {
    const members = memberIds.get(node.lane) ?? [];
    members.push(node.id);
    memberIds.set(node.lane, members);
  }
  for (const node of Object.values(plan.nodes)) {
    if (node.blocks) {
      for (const target of node.blocks.targets) {
        if (target.kind === 'step') link(node.id, plan.uidToId[target.uid] ?? '');
        else for (const member of memberIds.get(laneIdByUid.get(target.uid) ?? '') ?? []) link(node.id, member);
      }
      linkDate(node.id, node.blocks.from);
      linkDate(node.id, node.blocks.until);
    }
    if (node.xor) {
      const other = groups.get(node.xor.group);
      if (other) link(node.id, other);
      else groups.set(node.xor.group, node.id);
      linkDate(node.id, node.xor.from);
      linkDate(node.id, node.xor.until);
    }
  }
  for (const edge of plan.edges) if (!edge.implicit) link(edge.from, edge.to);
  for (const node of Object.values(plan.nodes)) {
    linkReq(node.id, node.blockIf);
    for (const value of Object.values(node.timing)) if (value && 'type' in value) linkDate(node.id, value);
    if (node.input) {
      linkDate(node.id, node.input.min);
      linkDate(node.id, node.input.max);
    }
    for (const option of node.options ?? []) linkDate(node.id, option.hard);
  }
  return find;
}
