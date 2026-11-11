import type { CompiledPlan, PlanDefinition, PlanNode } from '../model.ts';

/**
 * Indexes of a plan for large plans (AP2_ESCALA_DATOS, AP2_UID_DB), built in ONE pass over the
 * nodes and the edges: uid → node, key → uid (and back), and the requirement adjacency in both
 * directions. Small edits update them incrementally (an edge added or removed, a key renamed, a
 * node added or removed) and `listAffected` gives the steps whose evaluation may change after an
 * edit (the edited steps and everything downstream), so a view can recompute only those.
 *
 * buildIdentityIndex resolves keys to uids for every kind of element of a definition (plan, tabs,
 * groups, lines, steps), the index the importer uses to resolve references: uids are unique across
 * all kinds (AP2_UID_DB), keys are unique per kind.
 */

export interface PlanIndex {
  nodeByUid: Map<string, PlanNode>;
  uidById: Map<string, string>;
  idByUid: Map<string, string>;
  /** Requirements of each step (keys of the steps it depends on) */
  incoming: Map<string, Set<string>>;
  /** Steps that depend on each step */
  outgoing: Map<string, Set<string>>;
}

export function buildPlanIndex(plan: CompiledPlan): PlanIndex {
  const nodeByUid = new Map<string, PlanNode>();
  const uidById = new Map<string, string>();
  const idByUid = new Map<string, string>();
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n) continue;
    nodeByUid.set(n.uid, n);
    uidById.set(id, n.uid);
    idByUid.set(n.uid, id);
    incoming.set(id, new Set());
    outgoing.set(id, new Set());
  }
  for (const e of plan.edges) {
    if (e.kind === 'link' || e.back || e.implicit) continue;
    incoming.get(e.to)?.add(e.from);
    outgoing.get(e.from)?.add(e.to);
  }
  return { nodeByUid, uidById, idByUid, incoming, outgoing };
}

/** Adds and removes requirement edges (from → to) in place */
export function updateIndexEdges(index: PlanIndex, change: { add?: ReadonlyArray<readonly [string, string]>; remove?: ReadonlyArray<readonly [string, string]> }): void {
  for (const [a, b] of change.remove ?? []) {
    index.outgoing.get(a)?.delete(b);
    index.incoming.get(b)?.delete(a);
  }
  for (const [a, b] of change.add ?? []) {
    if (!index.outgoing.has(a)) index.outgoing.set(a, new Set());
    if (!index.incoming.has(b)) index.incoming.set(b, new Set());
    index.outgoing.get(a)?.add(b);
    index.incoming.get(b)?.add(a);
  }
}

/** Renames a key in place (the uid, and so the identity, is kept) */
export function renameIndexKey(index: PlanIndex, from: string, to: string): void {
  if (from === to) return;
  const uid = index.uidById.get(from);
  if (uid === undefined) return;
  index.uidById.delete(from);
  index.uidById.set(to, uid);
  index.idByUid.set(uid, to);
  for (const map of [index.incoming, index.outgoing]) {
    const own = map.get(from);
    if (own) {
      map.delete(from);
      map.set(to, own);
    }
    for (const set of map.values())
      if (set.has(from)) {
        set.delete(from);
        set.add(to);
      }
  }
}

/** Adds a node (without edges) or removes one with its edges, in place */
export function addIndexNode(index: PlanIndex, node: PlanNode): void {
  index.nodeByUid.set(node.uid, node);
  index.uidById.set(node.id, node.uid);
  index.idByUid.set(node.uid, node.id);
  if (!index.incoming.has(node.id)) index.incoming.set(node.id, new Set());
  if (!index.outgoing.has(node.id)) index.outgoing.set(node.id, new Set());
}

export function removeIndexNode(index: PlanIndex, id: string): void {
  const uid = index.uidById.get(id);
  for (const p of index.incoming.get(id) ?? []) index.outgoing.get(p)?.delete(id);
  for (const s of index.outgoing.get(id) ?? []) index.incoming.get(s)?.delete(id);
  index.incoming.delete(id);
  index.outgoing.delete(id);
  index.uidById.delete(id);
  if (uid !== undefined) {
    index.idByUid.delete(uid);
    index.nodeByUid.delete(uid);
  }
}

/** The steps whose evaluation may change after editing `ids`: themselves and everything downstream */
export function listAffected(index: PlanIndex, ids: Iterable<string>): string[] {
  const seen = new Set<string>();
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const s of index.outgoing.get(id) ?? []) if (!seen.has(s)) stack.push(s);
  }
  return [...seen];
}

export interface IdentityIndex {
  /** uid → its kind and key (every uid is unique in the plan) */
  byUid: Map<string, { kind: 'plan' | 'tab' | 'group' | 'line' | 'step'; id: string }>;
  /** key → uid, per kind */
  stepUid: Map<string, string>;
  lineUid: Map<string, string>;
  groupUid: Map<string, string>;
  tabUid: Map<string, string>;
  /** uids written twice (they never are in a definition the loader accepted) */
  duplicates: string[];
}

/** id → uid resolution for every kind of element (one pass over the definition) */
export function buildIdentityIndex(def: PlanDefinition): IdentityIndex {
  const byUid: IdentityIndex['byUid'] = new Map();
  const duplicates: string[] = [];
  const put = (uid: string, kind: 'plan' | 'tab' | 'group' | 'line' | 'step', id: string) => {
    if (byUid.has(uid)) duplicates.push(uid);
    else byUid.set(uid, { kind, id });
  };
  put(def.uid, 'plan', '');
  const tabUid = new Map<string, string>();
  for (const t of def.tabs) {
    put(t.uid, 'tab', t.id);
    tabUid.set(t.id, t.uid);
  }
  const groupUid = new Map<string, string>();
  for (const g of def.groups ?? []) {
    put(g.uid, 'group', g.id);
    groupUid.set(g.id, g.uid);
  }
  const lineUid = new Map<string, string>();
  for (const l of def.lanes) {
    put(l.uid, 'line', l.id);
    lineUid.set(l.id, l.uid);
  }
  const stepUid = new Map<string, string>();
  for (const t of def.tasks) {
    put(t.uid, 'step', t.id);
    stepUid.set(t.id, t.uid);
  }
  return { byUid, stepUid, lineUid, groupUid, tabUid, duplicates };
}
