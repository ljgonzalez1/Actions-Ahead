import { START_ID, type CompiledPlan, type Evaluation, type NodeStatus, type TabInfo } from '@plan/core';

/**
 * REQ_GRAPH_NEIGHBORS: the direct requirements and successors of a step, by identity, with what
 * tells them apart (title, line, the tab that shows the line when it is not the open one) and the
 * direction. Loop returns are listed as such; annotations (notes) and the implicit start are not
 * dependencies. Group membership is not a dependency either: it never shows here.
 */

export interface Neighbour {
  /** Step key and uid (navigation is by uid) */
  id: string;
  uid: string;
  title: string;
  lineId: string;
  lineName: string;
  /** Name of a tab that shows its line, when the open tab does not (null: visible here, or only in the main tab) */
  tab: string | null;
  /** The main tab shows it but the open tab does not */
  outside: boolean;
  status: NodeStatus | null;
  /** The decision option this connection stands for */
  option: string | null;
  /** A critical requirement, a suggested order, or the return of a loop */
  kind: 'flow' | 'strong' | 'soft' | 'back';
  /** Its line is archived (it cannot be shown in the diagram) */
  archived: boolean;
}

export interface Neighbours {
  requires: Neighbour[];
  successors: Neighbour[];
}

interface Ctx {
  plan: CompiledPlan;
  ev: Evaluation | null;
  tabs: readonly TabInfo[];
  lineTabs: Readonly<Record<string, readonly string[]>>;
  /** Lines (keys) outside the open tab (null: the main tab) */
  outside: ReadonlySet<string> | null;
}

function describe(c: Ctx, id: string, option: string | null, kind: Neighbour['kind']): Neighbour | null {
  const n = c.plan.nodes[id];
  if (!n || id === START_ID) return null;
  const lane = c.plan.lanes.find((l) => l.id === n.lane);
  const outside = !!c.outside && c.outside.has(n.lane) && !n.shared.some((l) => !c.outside?.has(l));
  const own = lane ? (c.lineTabs[lane.uid] ?? []) : [];
  const tab = outside ? (c.tabs.find((t) => own.includes(t.uid))?.name ?? null) : null;
  return {
    id,
    uid: n.uid,
    title: n.title,
    lineId: n.lane,
    lineName: lane?.synthetic ? '' : (lane?.name ?? n.lane),
    tab,
    outside,
    status: c.ev?.nodes[id]?.status ?? null,
    option,
    kind,
    archived: !!lane?.archived,
  };
}

/** The direct neighbours of step `id` (each connection once, in the order of the plan) */
export function neighboursOf(c: Ctx, id: string): Neighbours {
  const { plan } = c;
  const requires: Neighbour[] = [];
  const successors: Neighbour[] = [];
  const seenIn = new Set<string>();
  const seenOut = new Set<string>();
  const kindOf = (k: string, back: boolean): Neighbour['kind'] | null => (back ? 'back' : k === 'strong' ? 'strong' : k === 'soft' ? 'soft' : k === 'flow' ? 'flow' : null);
  for (const e of plan.edges) {
    if (e.implicit) continue;
    const kind = kindOf(e.kind, e.back);
    if (!kind) continue;
    if (e.to === id && !e.back) {
      const key = `${e.from}|${e.option ?? ''}|${kind}`;
      if (seenIn.has(key)) continue;
      seenIn.add(key);
      const n = describe(c, e.from, e.option, kind);
      if (n) requires.push(n);
    }
    if (e.from === id) {
      const key = `${e.to}|${e.option ?? ''}|${kind}`;
      if (seenOut.has(key)) continue;
      seenOut.add(key);
      const n = describe(c, e.to, e.option, kind);
      if (n) successors.push(n);
    }
  }
  const order = (a: Neighbour, b: Neighbour) => (plan.nodes[a.id]?.topo ?? 0) - (plan.nodes[b.id]?.topo ?? 0);
  return { requires: requires.sort(order), successors: successors.sort(order) };
}

/** Folds case and accents, for the filter («café» finds «Cafe») */
export const foldText = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

/** The neighbours whose title, line or option contain every word of the query */
export function filterNeighbours(list: readonly Neighbour[], query: string): Neighbour[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...list];
  return list.filter((n) => {
    const hay = foldText(`${n.title} ${n.lineName} ${n.lineId} ${n.option ?? ''} ${n.tab ?? ''}`);
    return words.every((w) => hay.includes(w));
  });
}
