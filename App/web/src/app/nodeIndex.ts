import type { AttachmentMeta, CompiledPlan, PlanNode, TabInfo } from '@plan/core';

export interface NodeLocations {
  tabs: readonly Pick<TabInfo, 'uid' | 'name'>[];
  lineTabs: Readonly<Record<string, readonly string[]>>;
}

interface NodeLine {
  uid: string;
  name: string;
  tabs: NodeLocations['tabs'];
}

export function indexNodeLocations(plan: Pick<CompiledPlan, 'lanes'>, locations: NodeLocations): ReadonlyMap<string, NodeLine> {
  const tabs = new Map(locations.tabs.map((tab) => [tab.uid, tab]));
  return new Map(plan.lanes.filter((line) => !line.synthetic).map((line) => [
    line.id,
    { uid: line.uid, name: line.name, tabs: (locations.lineTabs[line.uid] ?? []).flatMap((uid) => tabs.get(uid) ?? []) },
  ]));
}

/** The primary line is first. Also show memberships where this step is shared. */
export function nodeLocationLabel(node: Pick<PlanNode, 'lane' | 'shared'>, locations: ReadonlyMap<string, NodeLine>): string {
  const lines = [node.lane, ...node.shared].flatMap((id) => locations.get(id) ?? []);
  const tabs = new Set(lines.flatMap((line) => line.tabs.map((tab) => tab.name)));
  return [...new Set(lines.map((line) => line.name)), ...tabs].join(' · ');
}

/** Fold Latin accents without dropping meaningful vowel marks in other scripts. */
export function foldSearch(text: string): string {
  return text.normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').toLowerCase();
}

export interface NodeSearch {
  query: string;
  line: string;
  tab: string;
  tags: readonly string[];
  page: number;
}

export const EMPTY_SEARCH: NodeSearch = { query: '', line: '', tab: '', tags: [], page: 0 };

type SearchField = 'title' | 'description' | 'line' | 'tab' | 'tag' | 'attachment' | 'type';

interface SearchValue {
  field: SearchField;
  value: string;
  text: string;
  attachment?: AttachmentMeta;
}

interface IndexedNode {
  node: PlanNode;
  lineUids: string[];
  tabUids: string[];
  tags: string[];
  location: string;
  fields: SearchValue[];
}

export interface NodeSearchHit {
  node: PlanNode;
  location: string;
  matches: Array<Pick<SearchValue, 'field' | 'text' | 'attachment'>>;
}

/** Index only the supplied plan projection and the account's authorised attachment metadata. */
export function indexNodes(plan: CompiledPlan, locations: NodeLocations, attachments: readonly AttachmentMeta[], kinds?: Readonly<Record<PlanNode['kind'], string>>): IndexedNode[] {
  const byLane = indexNodeLocations(plan, locations);
  const byStep = new Map<string, AttachmentMeta[]>();
  for (const attachment of attachments) {
    if (attachment.ownerKind !== 'step') continue;
    const list = byStep.get(attachment.owner);
    if (list) list.push(attachment);
    else byStep.set(attachment.owner, [attachment]);
  }
  const entries: IndexedNode[] = [];
  for (const id of plan.topo) {
    const node = plan.nodes[id];
    if (!node || node.kind === 'start') continue;
    const lines = [node.lane, ...node.shared].flatMap((lane) => byLane.get(lane) ?? []);
    const tabs = [...new Map(lines.flatMap((line) => line.tabs.map((tab) => [tab.uid, tab] as const))).values()];
    const fields: SearchValue[] = [];
    const add = (field: SearchField, text: string, index = text, attachment?: AttachmentMeta) => {
      if (text) fields.push({ field, text, value: foldSearch(index), ...(attachment ? { attachment } : {}) });
    };
    add('title', node.title, `${node.title} ${node.id}`);
    const kind = kinds?.[node.kind] ?? node.kind;
    add('type', kind, `${kind} ${node.kind}`);
    for (const line of lines) add('line', line.name);
    for (const tab of tabs) add('tab', tab.name);
    for (const tag of node.tags) add('tag', tag);
    for (const file of byStep.get(node.uid) ?? []) {
      const name = file.storedName === file.name ? file.name : `${file.name} · ${file.storedName}`;
      add('attachment', name, `${name} ${file.kind} ${file.mime}`, file);
    }
    add('description', node.description ?? '');
    if (node.address) add('description', node.address);
    entries.push({
      node,
      lineUids: lines.map((line) => line.uid),
      tabUids: tabs.map((tab) => tab.uid),
      tags: node.tags.map(foldSearch),
      location: nodeLocationLabel(node, byLane),
      fields,
    });
  }
  return entries;
}

function matchExcerpt(field: SearchValue, term: string): string {
  if (field.field !== 'description' || field.text.length <= 140) return field.text;
  const at = Math.max(0, field.value.indexOf(term) - 30);
  const end = at + 140;
  return `${at ? '…' : ''}${field.text.slice(at, end).trim()}${end < field.text.length ? '…' : ''}`;
}

export function searchNodes(
  index: readonly IndexedNode[],
  filter: Pick<NodeSearch, 'query' | 'line' | 'tab' | 'tags'>,
  includes: (node: PlanNode) => boolean = () => true,
): NodeSearchHit[] {
  const terms = [...new Set(foldSearch(filter.query.trim()).split(/\s+/).filter(Boolean))];
  const tags = filter.tags.map(foldSearch);
  const results: NodeSearchHit[] = [];
  for (const entry of index) {
    if (filter.line && !entry.lineUids.includes(filter.line)) continue;
    if (filter.tab && !entry.tabUids.includes(filter.tab)) continue;
    if (!includes(entry.node) || !tags.every((tag) => entry.tags.includes(tag))) continue;
    const matched = new Map<SearchValue, string>();
    let matchCount = 0;
    for (const term of terms) {
      const field = entry.fields.find((value) => value.value.includes(term));
      if (!field) break;
      matched.set(field, term);
      matchCount++;
    }
    if (matchCount !== terms.length) continue;
    results.push({
      node: entry.node,
      location: entry.location,
      matches: [...matched].map(([field, term]) => ({ field: field.field, text: matchExcerpt(field, term), attachment: field.attachment })),
    });
  }
  return results;
}

export function sameSearchAttachment(file: AttachmentMeta, matched: AttachmentMeta): boolean {
  return file.uid === matched.uid && file.owner === matched.owner && file.ownerKind === matched.ownerKind &&
    file.name === matched.name && file.storedName === matched.storedName && file.kind === matched.kind && file.mime === matched.mime;
}

export function directNeighbours(plan: CompiledPlan, id: string, hiddenLine?: string | null): { requirements: PlanNode[]; successors: PlanNode[] } {
  const collect = (edges: readonly number[], direction: 'from' | 'to') => {
    const nodes = new Map<string, PlanNode>();
    for (const index of edges) {
      const edge = plan.edges[index];
      if (!edge || edge.back || (edge.kind !== 'flow' && edge.kind !== 'strong')) continue;
      const node = plan.nodes[edge[direction]];
      if (node && node.kind !== 'start' && node.lane !== hiddenLine) nodes.set(node.uid, node);
    }
    return [...nodes.values()];
  };
  return { requirements: collect(plan.inEdges[id] ?? [], 'from'), successors: collect(plan.out[id] ?? [], 'to') };
}

/** Resolve from the current UID, choosing a tab that actually draws the primary line. */
export function locateNode(plan: CompiledPlan, uid: string, currentTab: string | null, locations: NodeLocations): { id: string; tab: string | null } | null {
  const id = plan.uidToId[uid];
  const node = id ? plan.nodes[id] : undefined;
  if (!node || node.uid !== uid || node.kind === 'start') return null;
  const lane = plan.lanes.find((line) => line.id === node.lane && !line.synthetic);
  if (!lane) return null;
  const tabs = locations.lineTabs[lane.uid] ?? [];
  const tab = currentTab && !tabs.includes(currentTab) ? locations.tabs.find((candidate) => tabs.includes(candidate.uid))?.uid ?? null : currentTab;
  return { id, tab };
}
