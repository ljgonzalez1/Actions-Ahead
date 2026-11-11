import { SEARCH_UI } from '@plan/config';
import type { SearchResponse, SearchResult } from '@plan/core';
import { ApiError, apiUrl, errorFrom } from '../../app/http.ts';
import { cleanLine } from '../../lib/sanitize.ts';
import type { SearchQuery } from './localIndex.ts';

/**
 * AP2_BUSCADOR_UI · where the answers come from, and the cancellation of stale ones. A query asks the
 * server (`GET /api/search`, server-api contract: accent- and case-insensitive, permission-checked,
 * paged) and falls back to the local index of the plan on the screen when the server cannot answer:
 * offline, slow beyond SEARCH_UI.serverTimeoutMs, or a server without that route yet (404/405/501, the
 * integration point while the server engineer's branch is not merged). Every new query aborts the one
 * before it, and an answer that arrives after a newer query started is dropped — two quick queries
 * whose answers come back in the inverse order always show the second one.
 */

export type SearchSource = (query: SearchQuery, signal: AbortSignal) => Promise<SearchResponse>;

export type SearchAnswer = { kind: 'results'; results: SearchResult[]; next: string | null; source: 'server' | 'local'; append: boolean } | { kind: 'stale' } | { kind: 'error' };

/** The query as the server reads it (sanitized: one line, bounded) */
export function searchPath(query: SearchQuery): string {
  const p = new URLSearchParams();
  const q = cleanLine(query.q, SEARCH_UI.queryMaxChars);
  if (q) p.set('q', q);
  if (query.filters.line) p.set('line', query.filters.line);
  if (query.filters.tab) p.set('tab', query.filters.tab);
  if (query.filters.tag) p.set('tag', cleanLine(query.filters.tag, SEARCH_UI.queryMaxChars));
  if (query.cursor) p.set('cursor', query.cursor);
  return `/api/search?${p.toString()}`;
}

/** The server's search (no retry: a newer query or the local index answer instead) */
export const serverSearch: SearchSource = async (query, signal) => {
  const path = searchPath(query);
  const res = await fetch(apiUrl(path), { method: 'GET', credentials: 'include', headers: { 'X-Requested-With': 'plan' }, cache: 'no-store', signal });
  if (!res.ok) throw await errorFrom(res, path);
  const body = (await res.json()) as unknown;
  if (!isSearchResponse(body)) throw new ApiError(res.status, 'server-error', 'The search answered something unexpected', {}, false);
  return body;
};

function isSearchResponse(v: unknown): v is SearchResponse {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    Array.isArray(r['results']) && (r['next'] === null || typeof r['next'] === 'string') && r['results'].every((x) => typeof x === 'object' && x !== null && typeof (x as SearchResult).uid === 'string' && typeof (x as SearchResult).title === 'string')
  );
}

/** Answers that mean «this server has no search»: use the local index from now on */
const MISSING = new Set([404, 405, 501]);

export interface SearchSessionOptions {
  server: SearchSource | null;
  local: SearchSource;
  /** The server is worth asking now (online, signed in, not a shared link) */
  online: () => boolean;
  timeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export class SearchSession {
  private seq = 0;
  private current: AbortController | null = null;
  private serverMissing = false;
  /** Where the first page of the current query came from (its next pages come from the same place) */
  private source: 'server' | 'local' = 'local';

  constructor(private readonly o: SearchSessionOptions) {}

  /** A new query (the first page): any query before it is cancelled */
  search(query: SearchQuery): Promise<SearchAnswer> {
    return this.run({ ...query, cursor: null }, false);
  }

  /** The next page of the current query */
  more(query: SearchQuery): Promise<SearchAnswer> {
    return this.run(query, true);
  }

  /** Stops what is running (the box closed) */
  cancel(): void {
    this.seq++;
    this.current?.abort();
    this.current = null;
  }

  private async run(query: SearchQuery, append: boolean): Promise<SearchAnswer> {
    this.current?.abort();
    const ctrl = new AbortController();
    this.current = ctrl;
    const mine = ++this.seq;
    const stale = () => mine !== this.seq || ctrl.signal.aborted;
    const useServer = !!this.o.server && !this.serverMissing && this.o.online() && (!append || this.source === 'server');
    if (useServer && this.o.server) {
      // Its own signal: a server that takes too long is given up (aborted) while the query goes on locally
      const serverCtrl = new AbortController();
      ctrl.signal.addEventListener('abort', () => serverCtrl.abort(), { once: true });
      try {
        const r = await this.withTimeout(this.o.server(query, serverCtrl.signal), serverCtrl);
        if (stale()) return { kind: 'stale' };
        if (!append) this.source = 'server';
        return { kind: 'results', results: r.results, next: r.next, source: 'server', append };
      } catch (e) {
        if (stale()) return { kind: 'stale' };
        if (e instanceof ApiError && MISSING.has(e.status)) this.serverMissing = true;
        // A next page of the server's answer cannot continue from the local index (another order)
        if (append) return { kind: 'error' };
      }
    }
    try {
      const r = await this.o.local(query, ctrl.signal);
      if (stale()) return { kind: 'stale' };
      if (!append) this.source = 'local';
      return { kind: 'results', results: r.results, next: r.next, source: 'local', append };
    } catch {
      return stale() ? { kind: 'stale' } : { kind: 'error' };
    }
  }

  private withTimeout<T>(p: Promise<T>, ctrl: AbortController): Promise<T> {
    const set = this.o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const clear = this.o.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
    return new Promise<T>((resolve, reject) => {
      const timer = set(() => {
        reject(new ApiError(0, 'unavailable', 'The search took too long', {}, true));
        ctrl.abort();
      }, this.o.timeoutMs ?? SEARCH_UI.serverTimeoutMs);
      p.then(
        (v) => {
          clear(timer);
          resolve(v);
        },
        (e: unknown) => {
          clear(timer);
          reject(e);
        },
      );
      ctrl.signal.addEventListener('abort', () => clear(timer), { once: true });
    });
  }
}
