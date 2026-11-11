import { PLATFORM, UID_PATTERN } from '@plan/config';
import type { CompiledPlan, PlanDefinition, SearchResponse, SearchResult } from '@plan/core';
import { sql, type Expression, type SqlBool, type Transaction } from 'kysely';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import { parseJson, sha256 } from '../db/util.ts';
import { invalidBody } from './errors.ts';
import type { PlanWriteContext, Plans } from './plans.ts';

/**
 * Search (AP2_BUSCADOR_INDICE): one document per step in `search_docs`, with its fields normalized in
 * code (no accents, lower case: PGlite has no `unaccent`), rewritten inside the transaction of every
 * confirmed change of the document or of the tabs (only the documents whose fields changed). The names of
 * the attachments are matched at query time against the `attachments` rows of the same account, so a
 * file renamed, added or removed is found (or not) at once, and only the account's own files ever
 * match. Every query is scoped to the signed-in account, and every result is resolved again against
 * the current plan (a step deleted since is never returned). Paged with an opaque cursor.
 */

/** Fields in the order they rank */
const FIELDS = ['title', 'line', 'tags', 'tab', 'description', 'type', 'attachment'] as const;
type Field = (typeof FIELDS)[number];
const WORDS_MAX = 8;
const CHUNK = 500;

/** Text without accents, in lower case, with single spaces (the same on both sides of a query) */
export function normalizeSearchText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Accented lower-case letters → their base letter, for translate() in SQL (attachment names) */
const ACCENT_MAP: { from: string; to: string } = (() => {
  let from = '';
  let to = '';
  for (let cp = 0xc0; cp <= 0x24f; cp++) {
    const ch = String.fromCodePoint(cp);
    if (ch !== ch.toLowerCase()) continue;
    const base = ch.normalize('NFD').replace(/\p{M}+/gu, '');
    if (base.length === 1 && base !== ch) {
      from += ch;
      to += base;
    }
  }
  return { from, to };
})();

const escapeLike = (w: string): string => w.replace(/[\\%_]/g, (c) => `\\${c}`);

interface DocRow {
  node_uid: string;
  line_uid: string;
  kind: string;
  title: string;
  line_name: string;
  tab_uids: string;
  title_n: string;
  line_n: string;
  tabs_n: string;
  tags_n: string;
  desc_n: string;
  type_n: string;
  position: number;
  sig: string;
}

/** The search documents of a plan (pure: the tabs of every line are given) */
export function buildSearchDocs(def: PlanDefinition, tabsOfLine: ReadonlyMap<string, Array<{ uid: string; name: string }>>): DocRow[] {
  const lanes = new Map(def.lanes.map((l) => [l.id, l]));
  return def.tasks.map((t, position) => {
    const lane = lanes.get(t.lane);
    const tabs = lane ? (tabsOfLine.get(lane.uid) ?? []) : [];
    const row = {
      node_uid: t.uid,
      line_uid: lane?.uid ?? def.uid,
      kind: t.kind,
      title: t.title.slice(0, 255),
      line_name: (lane?.name ?? '').slice(0, 255),
      tab_uids: JSON.stringify(tabs.map((x) => x.uid)),
      title_n: normalizeSearchText(t.title),
      line_n: normalizeSearchText(`${lane?.name ?? ''} ${lane?.id ?? ''}`),
      tabs_n: normalizeSearchText(tabs.map((x) => x.name).join(' | ')),
      tags_n: `|${t.tags.map(normalizeSearchText).join('|')}|`,
      desc_n: normalizeSearchText(t.description ?? ''),
      type_n: t.kind,
      position,
    };
    return { ...row, sig: sha256(JSON.stringify(row)).slice(0, 32) };
  });
}

interface Cursor {
  o: number;
  h: string;
}

export class Search {
  constructor(
    private readonly db: Db,
    private readonly plans: Plans,
  ) {}

  /** Write hook: the documents follow the plan and its tabs (only changed ones are written) */
  readonly hook = async (ctx: PlanWriteContext): Promise<void> => {
    if (ctx.reason === 'state' || ctx.reason === 'timer' || !ctx.def) return;
    await this.rebuild(ctx.trx, ctx.userId, ctx.def);
  };

  async rebuild(trx: Transaction<Database>, userId: number, def: PlanDefinition): Promise<number> {
    const [tabs, links, existing] = await Promise.all([
      trx.selectFrom('tabs').select(['uid', 'name']).where('user_id', '=', userId).execute(),
      trx.selectFrom('tab_lines').select(['tab_uid', 'line_uid']).where('user_id', '=', userId).execute(),
      trx.selectFrom('search_docs').select(['node_uid', 'sig']).where('user_id', '=', userId).execute(),
    ]);
    const tabName = new Map(tabs.map((t) => [t.uid, t.name]));
    const tabsOfLine = new Map<string, Array<{ uid: string; name: string }>>();
    for (const l of links) {
      const name = tabName.get(l.tab_uid);
      if (name === undefined) continue;
      const list = tabsOfLine.get(l.line_uid) ?? [];
      list.push({ uid: l.tab_uid, name });
      tabsOfLine.set(l.line_uid, list);
    }
    const docs = buildSearchDocs(def, tabsOfLine);
    const old = new Map(existing.map((e) => [e.node_uid, e.sig]));
    const changed = docs.filter((d) => old.get(d.node_uid) !== d.sig);
    const keep = new Set(docs.map((d) => d.node_uid));
    const gone = existing.map((e) => e.node_uid).filter((u) => !keep.has(u));
    for (let i = 0; i < gone.length; i += CHUNK) await trx.deleteFrom('search_docs').where('user_id', '=', userId).where('node_uid', 'in', gone.slice(i, i + CHUNK)).execute();
    for (let i = 0; i < changed.length; i += CHUNK) {
      const rows = changed.slice(i, i + CHUNK).map((d) => ({ user_id: userId, ...d }));
      await trx
        .insertInto('search_docs')
        .values(rows)
        .onConflict((oc) =>
          oc.columns(['user_id', 'node_uid']).doUpdateSet((eb) => ({
            line_uid: eb.ref('excluded.line_uid'),
            kind: eb.ref('excluded.kind'),
            title: eb.ref('excluded.title'),
            line_name: eb.ref('excluded.line_name'),
            tab_uids: eb.ref('excluded.tab_uids'),
            title_n: eb.ref('excluded.title_n'),
            line_n: eb.ref('excluded.line_n'),
            tabs_n: eb.ref('excluded.tabs_n'),
            tags_n: eb.ref('excluded.tags_n'),
            desc_n: eb.ref('excluded.desc_n'),
            type_n: eb.ref('excluded.type_n'),
            position: eb.ref('excluded.position'),
            sig: eb.ref('excluded.sig'),
          })),
        )
        .execute();
    }
    return changed.length + gone.length;
  }

  /** GET /api/search: accent- and case-insensitive, scoped to the account, paged */
  async query(userId: number, input: { q?: unknown; line?: unknown; tab?: unknown; tag?: unknown; cursor?: unknown }): Promise<SearchResponse> {
    const text = typeof input.q === 'string' ? input.q.slice(0, PLATFORM.search.queryMax) : '';
    const words = normalizeSearchText(text).split(' ').filter(Boolean).slice(0, WORDS_MAX);
    const line = typeof input.line === 'string' && input.line ? input.line : null;
    const tab = typeof input.tab === 'string' && input.tab ? input.tab : null;
    const tagRaw = typeof input.tag === 'string' ? normalizeSearchText(input.tag.slice(0, PLATFORM.search.queryMax)) : '';
    if (line && !UID_PATTERN.test(line)) throw invalidBody('line');
    if (tab && !UID_PATTERN.test(tab)) throw invalidBody('tab');
    if (!words.length && !line && !tab && !tagRaw) throw invalidBody('q');
    const fingerprint = sha256(JSON.stringify([words, line, tab, tagRaw])).slice(0, 12);
    let offset = 0;
    if (typeof input.cursor === 'string' && input.cursor) {
      const c = parseJson<Cursor | null>(Buffer.from(input.cursor, 'base64url').toString('utf8'), null);
      if (!c || typeof c.o !== 'number' || !Number.isInteger(c.o) || c.o < 0 || c.h !== fingerprint) throw invalidBody('cursor');
      offset = c.o;
    }
    const pageSize = PLATFORM.search.pageSize;
    const attachmentMatch = (w: string): Expression<SqlBool> =>
      sql<SqlBool>`exists (select 1 from attachments a where a.user_id = s.user_id and a.owner_kind = 'step' and a.owner_uid = s.node_uid and translate(lower(a.display_name), ${ACCENT_MAP.from}, ${ACCENT_MAP.to}) like ${`%${escapeLike(w)}%`})`;
    let q = this.db.kysely.selectFrom('search_docs as s').selectAll('s').where('s.user_id', '=', userId);
    if (line) q = q.where('s.line_uid', '=', line);
    if (tab) q = q.where('s.tab_uids', 'like', `%"${tab}"%`);
    if (tagRaw) q = q.where('s.tags_n', 'like', `%|${escapeLike(tagRaw)}|%`);
    for (const w of words) {
      const like = `%${escapeLike(w)}%`;
      q = q.where((eb) => eb.or([eb('s.title_n', 'like', like), eb('s.line_n', 'like', like), eb('s.tags_n', 'like', like), eb('s.tabs_n', 'like', like), eb('s.desc_n', 'like', like), eb('s.type_n', 'like', like), attachmentMatch(w)]));
    }
    const first = words[0] ? `%${escapeLike(words[0])}%` : null;
    // Ranked by the field the first word matches (title first), then by the order of the plan
    if (first) q = q.orderBy(sql`case when s.title_n like ${first} then 0 when s.line_n like ${first} then 1 when s.tags_n like ${first} then 2 when s.tabs_n like ${first} then 3 when s.desc_n like ${first} then 4 else 5 end`);
    const rows = await q.orderBy('s.position').orderBy('s.node_uid').limit(pageSize + 1).offset(offset).execute();
    // Resolved against the current plan: a step deleted since never comes back
    const c = await this.plans.current(userId);
    const results: SearchResult[] = [];
    for (const r of rows.slice(0, pageSize)) {
      const res = await this.resolve(userId, c.plan, r, words);
      if (res) results.push(res);
    }
    const next = rows.length > pageSize ? Buffer.from(JSON.stringify({ o: offset + pageSize, h: fingerprint } satisfies Cursor)).toString('base64url') : null;
    return { results, next };
  }

  private async resolve(userId: number, plan: CompiledPlan | null, r: DocRow, words: readonly string[]): Promise<SearchResult | null> {
    const key = plan?.uidToId[r.node_uid];
    const node = key ? plan?.nodes[key] : undefined;
    if (!plan || !node) return null;
    const tabUids = parseJson<string[]>(r.tab_uids, []);
    const base = { uid: r.node_uid, title: node.title, lineUid: r.line_uid, lineName: r.line_name, tabUids };
    const w = words[0];
    const snippet = (t: string) => t.slice(0, PLATFORM.search.snippetMax);
    if (!w) return { ...base, matched: { field: 'title', text: snippet(node.title) } };
    const has = (field: Field): boolean => {
      switch (field) {
        case 'title':
          return r.title_n.includes(w);
        case 'line':
          return r.line_n.includes(w);
        case 'tags':
          return r.tags_n.includes(w);
        case 'tab':
          return r.tabs_n.includes(w);
        case 'description':
          return r.desc_n.includes(w);
        case 'type':
          return r.type_n.includes(w);
        case 'attachment':
          return false;
      }
    };
    const field = FIELDS.find(has);
    if (field === 'title') return { ...base, matched: { field, text: snippet(node.title) } };
    if (field === 'line') return { ...base, matched: { field, text: snippet(r.line_name) } };
    if (field === 'tags') return { ...base, matched: { field, text: snippet(node.tags.find((t) => normalizeSearchText(t).includes(w)) ?? node.tags.join(', ')) } };
    if (field === 'tab') {
      const tabs = await this.db.kysely.selectFrom('tabs').select(['uid', 'name']).where('user_id', '=', userId).execute();
      const name = tabs.filter((t) => tabUids.includes(t.uid)).find((t) => normalizeSearchText(t.name).includes(w))?.name ?? '';
      return { ...base, matched: { field, text: snippet(name) } };
    }
    if (field === 'description') {
      const d = node.description ?? '';
      const i = normalizeSearchText(d).indexOf(w);
      const from = Math.max(0, i - 40);
      return { ...base, matched: { field, text: snippet(d.slice(from).replace(/\s+/g, ' ')) } };
    }
    if (field === 'type') return { ...base, matched: { field, text: node.kind } };
    // An attachment of the account (checked again here: renamed or removed meanwhile)
    const files = await this.db.kysely.selectFrom('attachments').select(['display_name']).where('user_id', '=', userId).where('owner_kind', '=', 'step').where('owner_uid', '=', r.node_uid).execute();
    const f = files.find((x) => normalizeSearchText(x.display_name).includes(w));
    if (!f) return null;
    return { ...base, matched: { field: 'attachment', text: snippet(f.display_name), attachmentName: f.display_name } };
  }
}
