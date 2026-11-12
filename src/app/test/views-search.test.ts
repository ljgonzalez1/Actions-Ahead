import type { AttachmentMeta, SearchResponse, TabInfo } from '@plan/core';
import { loadPlanText } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/app/http.ts';
import { SEARCH_UI } from '@plan/config';
import { buildLocalIndex, excerptOfMatch, FIELD_ORDER, nextPageQuery, NO_SEARCH_FILTERS, plainWords, searchLocal, type SearchQuery } from '../src/views/search/localIndex.ts';
import { searchPath, SearchSession, type SearchSource } from '../src/views/search/searchClient.ts';

/**
 * AP2_BUSCADOR_UI: the local index behind the same interface as GET /api/search (every field, accents
 * and case, filters, the field that matched, the attachment's name, paging) and the session that asks
 * the server and falls back to the local index, cancelling stale answers (two quick queries answered
 * in the inverse order show the second one).
 */

const TEXT = `format: 0.8.3
plan:
  title: Mudanza
  start: "2026-11-01"
lines:
  - id: CASA
    name: Casa nueva
    steps:
      - { id: PINTAR, title: Pintar el dormitorio, tags: [pintura, urgente] }
      - { id: CAJAS, title: Embalar cajas, description: "Comprar **cinta adhesiva** y [plumón](https://example.org) para rotular" }
      - { id: LLAVES, title: Recibir llaves, type: wait }
  - id: BANCO
    name: Trámites del banco
    steps:
      - { id: CREDITO, title: Pedir crédito hipotecario }
      - { id: SEGURO, title: Contratar seguro, tags: [urgente] }
`;

const TAB = 't'.repeat(64);

function setup() {
  const r = loadPlanText(TEXT, { now: new Date('2026-11-10T12:00:00') });
  if (!r.plan) throw new Error('fixture');
  const plan = r.plan;
  const lane = (id: string) => plan.lanes.find((l) => l.id === id)!.uid;
  const tabs: TabInfo[] = [{ uid: TAB, name: 'Hogar', position: 0 } as TabInfo];
  const lineTabs = { [lane('CASA')]: [TAB] };
  const attachments: AttachmentMeta[] = [
    {
      uid: 'a'.repeat(64),
      owner: plan.nodes['CREDITO']!.uid,
      ownerKind: 'step',
      kind: 'pdf',
      mime: 'application/pdf',
      name: 'Liquidación de sueldo.pdf',
      storedName: 'liquidacion-sueldo.pdf',
      size: 1000,
      width: null,
      height: null,
      pages: 2,
      position: 0,
      createdAt: '2026-11-01T10:00:00Z',
      thumb: null,
    } as AttachmentMeta,
  ];
  const index = buildLocalIndex({ plan, tabs, lineTabs, attachments, kindName: (k) => (k === 'wait' ? 'Espera' : k) });
  return { plan, index, lane };
}

const q = (text: string, filters = NO_SEARCH_FILTERS, cursor: string | null = null): SearchQuery => ({ q: text, filters, cursor });

describe('the local index (same interface as GET /api/search)', () => {
  it('finds by every field, without accents nor case, and says which field matched', () => {
    const { index, plan } = setup();
    const by = (text: string) => searchLocal(index, q(text)).results;
    expect(by('DORMITORIO')[0]).toMatchObject({ uid: plan.nodes['PINTAR']!.uid, matched: { field: 'title' } });
    expect(by('credito')[0]).toMatchObject({ title: 'Pedir crédito hipotecario', matched: { field: 'title' } });
    expect(by('cinta')[0]).toMatchObject({ title: 'Embalar cajas', matched: { field: 'description', text: expect.stringContaining('cinta adhesiva') } });
    // Markdown is read as plain words (links keep their text, marks go)
    expect(by('plumon')[0]?.matched.text).not.toContain('**');
    expect(by('pintura')[0]).toMatchObject({ matched: { field: 'tags', text: 'pintura' } });
    expect(by('tramites')[0]).toMatchObject({ lineName: 'Trámites del banco', matched: { field: 'line' } });
    expect(by('hogar').map((r) => r.matched.field)).toEqual(['tab', 'tab', 'tab']);
    expect(by('liquidacion')[0]).toMatchObject({ title: 'Pedir crédito hipotecario', matched: { field: 'attachment', attachmentName: 'Liquidación de sueldo.pdf' } });
    expect(by('espera')[0]).toMatchObject({ title: 'Recibir llaves', matched: { field: 'type' } });
    // Every word must be in the step
    expect(by('pintar banco')).toEqual([]);
    expect(by('seguro urgente')).toHaveLength(1);
    expect(by('   ')).toEqual([]);
  });

  it('filters by line, tab and tag, with text or alone; results carry where they are', () => {
    const { index, lane } = setup();
    const bank = searchLocal(index, q('', { ...NO_SEARCH_FILTERS, line: lane('BANCO') })).results;
    expect(bank.map((r) => r.title)).toEqual(['Pedir crédito hipotecario', 'Contratar seguro']);
    expect(bank.every((r) => r.tabUids.length === 0)).toBe(true);
    const home = searchLocal(index, q('', { ...NO_SEARCH_FILTERS, tab: TAB })).results;
    expect(home.every((r) => r.lineUid === lane('CASA') && r.tabUids.includes(TAB))).toBe(true);
    expect(searchLocal(index, q('', { ...NO_SEARCH_FILTERS, tag: 'URGENTE' })).results.map((r) => r.title)).toEqual(['Pintar el dormitorio', 'Contratar seguro']);
    expect(searchLocal(index, q('pintar', { ...NO_SEARCH_FILTERS, line: lane('BANCO') })).results).toEqual([]);
  });

  it('pages with a cursor until the last result (large plans)', () => {
    const steps = Array.from({ length: 95 }, (_, i) => `      - { id: S${i}, title: Paso común ${i} }`).join('\n');
    const r = loadPlanText(`format: 0.8.3\nplan:\n  title: Grande\n  start: "2026-11-01"\nlines:\n  - id: L\n    name: L\n    steps:\n${steps}\n`);
    const index = buildLocalIndex({ plan: r.plan!, tabs: [], lineTabs: {}, attachments: [], kindName: (k) => k });
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: SearchResponse = searchLocal(index, q('comun', NO_SEARCH_FILTERS, cursor), 40);
      seen.push(...page.results.map((x) => x.uid));
      cursor = page.next;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(95);
    expect(searchLocal(index, q('comun', NO_SEARCH_FILTERS, 'not-a-number'), 40).results).toHaveLength(40);
  });

  it('plain words of Markdown, and the query sent to the server is sanitized', () => {
    expect(plainWords('# Título\n- **uno**\n- [dos](https://x.org)\n> `tres`')).toBe('Título uno dos tres');
    expect(searchPath(q('  cinta\u0000 adhesiva  ', { line: 'l'.repeat(64), tab: null, tag: 'urgente' }, '40'))).toBe(`/api/search?q=cinta+adhesiva&line=${'l'.repeat(64)}&tag=urgente&cursor=40`);
  });
});

describe('the local index answers like the server (follow-ups of GET /api/search)', () => {
  const PLAN = `format: 0.8.3
plan:
  title: Orden
  start: "2026-11-01"
lines:
  - id: FIN
    name: Trámites
    steps:
      - { id: A, title: Revisar papeles, tags: [notaria] }
      - { id: B, title: Firmar, description: "Ir a la notaria con el carnet" }
      - { id: C, title: Notaria de turno }
  - id: NOTARIA
    name: Notaria central
    steps:
      - { id: D, title: Pagar, tags: [urgente] }
`;
  const index = () => buildLocalIndex({ plan: loadPlanText(PLAN).plan!, tabs: [], lineTabs: {}, attachments: [], kindName: (k) => k });

  it('ranking by the field the first word matches: title > line > tags > tab > description > the rest, then plan order', () => {
    expect(FIELD_ORDER.slice(0, 5)).toEqual(['title', 'line', 'tags', 'tab', 'description']);
    const r = searchLocal(index(), q('notaria')).results;
    expect(r.map((x) => [x.title, x.matched.field])).toEqual([
      ['Notaria de turno', 'title'],
      ['Pagar', 'line'],
      ['Revisar papeles', 'tags'],
      ['Firmar', 'description'],
    ]);
  });

  it('the key of the line is matched too (as the server does), reported as the line', () => {
    const r = searchLocal(index(), q('fin')).results;
    expect(r.map((x) => x.title)).toEqual(['Revisar papeles', 'Firmar', 'Notaria de turno']);
    expect(r.every((x) => x.matched.field === 'line' && x.matched.text === 'FIN')).toBe(true);
    // A key equal to the name (case and accents aside) is not indexed twice
    expect(searchLocal(index(), q('central')).results).toHaveLength(1);
  });

  it('a long matched text from the server is shown as an excerpt around the first word; a local excerpt is kept as is', () => {
    const long = `${'Antes '.repeat(60)}llevar el carnet a la notaria ${'después '.repeat(60)}`.trim();
    const cut = excerptOfMatch(long, 'Carnet notaria');
    expect(cut.length).toBeLessThanOrEqual(SEARCH_UI.excerptChars + 2);
    expect(cut).toContain('carnet');
    expect(cut.startsWith('…')).toBe(true);
    expect(cut.endsWith('…')).toBe(true);
    expect(excerptOfMatch('Ir a la notaria', 'notaria')).toBe('Ir a la notaria');
    const local = searchLocal(index(), q('carnet')).results[0]!.matched.text;
    expect(excerptOfMatch(local, 'carnet')).toBe(local);
    // No word typed (filters only): the start of the text
    expect(excerptOfMatch(long, '').startsWith('Antes')).toBe(true);
  });

  it('«Mostrar más» continues the query of the results on the screen, never the text typed since', () => {
    const shown: SearchQuery = { q: 'notaria', filters: { ...NO_SEARCH_FILTERS, tag: 'urgente' }, cursor: null };
    expect(nextPageQuery(shown, '50')).toEqual({ q: 'notaria', filters: { line: null, tab: null, tag: 'urgente' }, cursor: '50' });
    expect(nextPageQuery(shown, null)).toBeNull();
    expect(nextPageQuery(null, '50')).toBeNull();
  });
});

describe('the search session: server first, local fallback, stale answers dropped', () => {
  const deferred = () => {
    let resolve!: (v: SearchResponse) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<SearchResponse>((a, b) => {
      resolve = a;
      reject = b;
    });
    return { promise, resolve, reject };
  };
  const answer = (title: string): SearchResponse => ({ results: [{ uid: title.padEnd(64, 'x'), title, lineUid: 'l'.repeat(64), lineName: 'L', tabUids: [], matched: { field: 'title', text: title } }], next: null });
  const localOf =
    (title: string): SearchSource =>
    async () =>
      answer(title);

  it('two quick queries answered in the inverse order: the first is stale, the second one shows', async () => {
    const pending: Array<ReturnType<typeof deferred>> = [];
    const signals: AbortSignal[] = [];
    const server: SearchSource = (_q, signal) => {
      signals.push(signal);
      const d = deferred();
      pending.push(d);
      return d.promise;
    };
    const s = new SearchSession({ server, local: localOf('local'), online: () => true, timeoutMs: 60_000 });
    const first = s.search(q('pin'));
    const second = s.search(q('pintar'));
    // The first request was aborted when the second started
    expect(signals[0]?.aborted).toBe(true);
    pending[1]!.resolve(answer('segunda'));
    pending[0]!.resolve(answer('primera'));
    expect(await second).toMatchObject({ kind: 'results', source: 'server', results: [{ title: 'segunda' }] });
    expect(await first).toEqual({ kind: 'stale' });
  });

  it('a server without the route (404) is not asked again: the local index answers', async () => {
    let calls = 0;
    const server: SearchSource = async () => {
      calls++;
      throw new ApiError(404, 'not-found', 'no route');
    };
    const s = new SearchSession({ server, local: localOf('local'), online: () => true });
    expect(await s.search(q('a'))).toMatchObject({ kind: 'results', source: 'local' });
    expect(await s.search(q('b'))).toMatchObject({ kind: 'results', source: 'local' });
    expect(calls).toBe(1);
  });

  it('offline: only the local index (works without a connection); a network failure falls back too', async () => {
    let calls = 0;
    const server: SearchSource = async () => {
      calls++;
      throw new ApiError(0, 'unavailable', 'down', {}, true);
    };
    const offline = new SearchSession({ server, local: localOf('local'), online: () => false });
    expect(await offline.search(q('a'))).toMatchObject({ kind: 'results', source: 'local' });
    expect(calls).toBe(0);
    const flaky = new SearchSession({ server, local: localOf('local'), online: () => true });
    expect(await flaky.search(q('a'))).toMatchObject({ kind: 'results', source: 'local' });
    // A transient failure does not retire the server: it is asked again next time
    await flaky.search(q('b'));
    expect(calls).toBe(2);
  });

  it('a slow server is given up after the timeout and the local index answers', async () => {
    const timers: Array<() => void> = [];
    let aborted = false;
    const server: SearchSource = (_q, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });
    const s = new SearchSession({ server, local: localOf('local'), online: () => true, timeoutMs: 10, setTimer: (fn) => timers.push(fn), clearTimer: () => undefined });
    const p = s.search(q('a'));
    timers[0]!();
    expect(await p).toMatchObject({ kind: 'results', source: 'local' });
    expect(aborted).toBe(true);
  });

  it('the next page comes from where the first one came; cancel drops what is running', async () => {
    const server: SearchSource = async (query) => ({ ...answer(query.cursor ? 'page2' : 'page1'), next: query.cursor ? null : 'c2' });
    const s = new SearchSession({ server, local: localOf('local'), online: () => true });
    expect(await s.search(q('a'))).toMatchObject({ source: 'server', next: 'c2', append: false });
    expect(await s.more(q('a', NO_SEARCH_FILTERS, 'c2'))).toMatchObject({ source: 'server', results: [{ title: 'page2' }], append: true });
    const slow = deferred();
    const s2 = new SearchSession({ server: () => slow.promise, local: localOf('local'), online: () => true, timeoutMs: 60_000 });
    const p = s2.search(q('x'));
    s2.cancel();
    slow.resolve(answer('late'));
    expect(await p).toEqual({ kind: 'stale' });
  });
});
