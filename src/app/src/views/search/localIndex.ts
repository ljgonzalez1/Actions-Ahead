import { SEARCH_UI } from '@plan/config';
import type { AttachmentMeta, CompiledPlan, SearchResponse, SearchResult, TabInfo } from '@plan/core';

/**
 * AP2_BUSCADOR_UI · the local index behind the same interface as `GET /api/search` (server-api
 * contract): it answers from the plan on the screen (the cached copy offline), so the search works
 * without a connection, before the server engineer's index is deployed, and when the server is slow.
 * One document per step with separate fields — title, tags, line, tabs, description, names of its
 * attachments, type — matched without accents nor case; every word of the query must appear in the
 * step; the field reported is the most important one that holds the first word. Only what the person
 * already sees is indexed (the plan on the screen is the permitted one), so nothing is revealed.
 */

export type MatchField = SearchResult['matched']['field'];

export interface SearchFilters {
  /** Uid of a line (category) */
  line: string | null;
  /** Uid of a tab */
  tab: string | null;
  tag: string | null;
}

export const NO_SEARCH_FILTERS: SearchFilters = { line: null, tab: null, tag: null };

export interface SearchQuery {
  q: string;
  filters: SearchFilters;
  /** Cursor of the page (null: the first page) */
  cursor: string | null;
}

interface Doc {
  uid: string;
  id: string;
  title: string;
  lineUid: string;
  lineName: string;
  tabUids: string[];
  tags: string[];
  topo: number;
  fields: Array<{ field: MatchField; text: string; folded: string; attachmentName?: string }>;
}

export interface LocalIndex {
  docs: Doc[];
}

/**
 * Markdown as plain words, cheaply (thousands of descriptions: no HTML is built): links keep their text,
 * images their description, the marks of emphasis, headings, quotes, lists and code go.
 */
export function plainWords(md: string): string {
  return md
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[`*_~#>|]+/g, ' ')
    .replace(/^\s*([-+]|\d+\.)\s+/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lower case, without accents or other marks («Mudánza» → «mudanza») */
export const foldSearch = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Order of importance of the fields (the first one that holds the first word is reported, then plan
 * order): the same as the server's index (title > line > tags > tab > description > the rest), so a
 * local answer and a server answer list the same steps in the same order.
 */
export const FIELD_ORDER: readonly MatchField[] = ['title', 'line', 'tags', 'tab', 'description', 'type', 'attachment'];

export interface IndexInput {
  plan: CompiledPlan;
  tabs: readonly TabInfo[];
  lineTabs: Readonly<Record<string, readonly string[]>>;
  attachments: readonly AttachmentMeta[];
  /** The name of a kind of step in the interface language («Decisión», «Espera»…) */
  kindName: (kind: string) => string;
}

export function buildLocalIndex(input: IndexInput): LocalIndex {
  const { plan, tabs, lineTabs, attachments } = input;
  const files = new Map<string, AttachmentMeta[]>();
  for (const a of attachments) files.set(a.owner, [...(files.get(a.owner) ?? []), a]);
  const tabName = new Map(tabs.map((t) => [t.uid, t.name]));
  const docs: Doc[] = [];
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    if (!n || n.kind === 'start') continue;
    const lane = plan.lanes.find((l) => l.id === n.lane);
    if (!lane || lane.synthetic) continue;
    const tabUids = [...new Set([lane.uid, ...n.shared.map((k) => plan.lanes.find((l) => l.id === k)?.uid ?? '')].flatMap((u) => lineTabs[u] ?? []))];
    const fields: Doc['fields'] = [];
    const add = (field: MatchField, text: string, attachmentName?: string) => {
      if (text) fields.push({ field, text, folded: foldSearch(text), ...(attachmentName ? { attachmentName } : {}) });
    };
    add('title', n.title);
    for (const t of n.tags) add('tags', t);
    add('line', lane.name);
    // The key of the line too, as the server matches it («BANCO» finds the steps of «Trámites del banco»)
    if (foldSearch(lane.id) !== foldSearch(lane.name)) add('line', lane.id);
    for (const t of tabUids) add('tab', tabName.get(t) ?? '');
    if (n.description) add('description', plainWords(n.description));
    for (const f of files.get(n.uid) ?? []) {
      add('attachment', f.name, f.name);
      if (f.storedName && f.storedName !== f.name) add('attachment', f.storedName, f.name);
    }
    add('type', input.kindName(n.kind));
    docs.push({ uid: n.uid, id, title: n.title, lineUid: lane.uid, lineName: lane.name, tabUids, tags: n.tags.map(foldSearch), topo: n.topo, fields });
  }
  return { docs };
}

/** The text around a match (a safe plain-text excerpt, never markup) */
export function excerptAround(text: string, folded: string, word: string, chars: number = SEARCH_UI.excerptChars): string {
  if (text.length <= chars) return text;
  const at = Math.max(0, folded.indexOf(word));
  const start = Math.max(0, Math.min(at - Math.floor(chars / 3), text.length - chars));
  const body = text.slice(start, start + chars).trim();
  return `${start > 0 ? '…' : ''}${body}${start + chars < text.length ? '…' : ''}`;
}

/**
 * The text of a match as the result list shows it: a long one (the server sends the whole field, e.g. a
 * description) is cut to an excerpt around the first word of the query; an excerpt the local index
 * already made (at most `chars` plus its two ellipses) is kept as it is.
 */
export function excerptOfMatch(text: string, q: string, chars: number = SEARCH_UI.excerptChars): string {
  if (text.length <= chars + 2) return text;
  return excerptAround(text, foldSearch(text), queryWords(q)[0] ?? '', chars);
}

/** The query of the next page: the query that produced the results on the screen, with their cursor (null: nothing more) */
export function nextPageQuery(shown: SearchQuery | null, next: string | null): SearchQuery | null {
  return shown && next ? { q: shown.q, filters: shown.filters, cursor: next } : null;
}

/** Splits a query into words (folded); the query is cut to SEARCH_UI.queryMaxChars first */
export const queryWords = (q: string): string[] => foldSearch(q.slice(0, SEARCH_UI.queryMaxChars)).split(/\s+/).filter(Boolean);

export function searchLocal(index: LocalIndex, query: SearchQuery, pageSize: number = SEARCH_UI.pageSize): SearchResponse {
  const words = queryWords(query.q);
  const { line, tab, tag } = query.filters;
  const wantTag = tag ? foldSearch(tag) : null;
  if (!words.length && !line && !tab && !wantTag) return { results: [], next: null };
  const hits: Array<{ doc: Doc; rank: number; result: SearchResult }> = [];
  for (const doc of index.docs) {
    if (line && doc.lineUid !== line) continue;
    if (tab && !doc.tabUids.includes(tab)) continue;
    if (wantTag && !doc.tags.includes(wantTag)) continue;
    if (!words.every((w) => doc.fields.some((f) => f.folded.includes(w)))) continue;
    const first = words[0];
    let best = first ? doc.fields.filter((f) => f.folded.includes(first)).sort((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field))[0] : undefined;
    // Only filters: the step is reported by its title
    best ??= doc.fields.find((f) => f.field === 'title');
    if (!best) continue;
    const rank = FIELD_ORDER.indexOf(best.field);
    const matched: SearchResult['matched'] = { field: best.field, text: first ? excerptAround(best.text, best.folded, first) : best.text, ...(best.attachmentName ? { attachmentName: best.attachmentName } : {}) };
    hits.push({ doc, rank, result: { uid: doc.uid, title: doc.title, lineUid: doc.lineUid, lineName: doc.lineName, tabUids: doc.tabUids, matched } });
  }
  hits.sort((a, b) => a.rank - b.rank || a.doc.topo - b.doc.topo);
  const offset = query.cursor && /^\d+$/.test(query.cursor) ? Number(query.cursor) : 0;
  const page = hits.slice(offset, offset + pageSize).map((h) => h.result);
  const end = offset + page.length;
  return { results: page, next: end < hits.length ? String(end) : null };
}
