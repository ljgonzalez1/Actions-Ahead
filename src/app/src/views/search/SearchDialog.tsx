import { SEARCH_UI } from '@plan/config';
import type { CompiledPlan, SearchResult } from '@plan/core';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { locateStep, navigateToUid } from '../../app/navigate.ts';
import { knownOffline } from '../../app/offline/commands.ts';
import { usePlan } from '../../app/plan.ts';
import { getState, useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { groupPathOf } from '../board/kanban.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { buildLocalIndex, excerptOfMatch, nextPageQuery, NO_SEARCH_FILTERS, queryWords, searchLocal, type LocalIndex, type SearchFilters, type SearchQuery } from './localIndex.ts';
import { SearchSession, serverSearch } from './searchClient.ts';
import { closeSearch } from './searchState.ts';

/**
 * AP2_BUSCADOR_UI: the search box of the plan (WAI-ARIA combobox with a listbox of results). Free
 * text and filters by line, tab and tag; each result says its title, where it is (line, tabs, boxes)
 * and the field that matched (the name of the attachment when it was a file). Arrows move through the
 * results, Enter opens one: the step is located again by its uid at that moment (it may have changed
 * tab, or be inside a collapsed box) and the diagram's navigation takes the person there; a step that is
 * gone meanwhile is explained and the search runs again. Loading, empty and «from this device» states
 * are announced; older answers never replace newer ones (searchClient.ts). Usable on phones (whole
 * screen) and with large plans (paged results).
 */

/** What the search remembers while the page is open (opening it again finds the last query) */
let last: { q: string; filters: SearchFilters } = { q: '', filters: NO_SEARCH_FILTERS };

export function SearchDialog() {
  const { m } = useI18n();
  const s = m.areas.views.search;
  const plan = usePlan();
  const tabs = useStore((st) => st.tabs);
  const lineTabs = useStore((st) => st.lineTabs);
  const attachments = useStore((st) => st.attachments);
  const sharing = useStore((st) => st.share !== null);
  const [q, setQ] = useState(last.q);
  const [filters, setFilters] = useState<SearchFilters>(last.filters);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [source, setSource] = useState<'server' | 'local'>('local');
  const [active, setActive] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  // The local index of the plan on the screen (rebuilt only when the plan, its tabs or its files change)
  const index = useMemo<LocalIndex | null>(() => (plan ? buildLocalIndex({ plan, tabs, lineTabs, attachments, kindName: (k) => m.wizard.kinds[k as keyof typeof m.wizard.kinds] ?? k }) : null), [plan, tabs, lineTabs, attachments, m]);
  const indexRef = useRef(index);
  indexRef.current = index;
  const session = useRef<SearchSession | null>(null);
  session.current ??= new SearchSession({
    server: serverSearch,
    local: async (query) => (indexRef.current ? searchLocal(indexRef.current, query) : { results: [], next: null }),
    online: () => !getState().share && !knownOffline() && getState().conn !== 'offline',
  });
  useEffect(() => () => session.current?.cancel(), []);

  const query = (cursor: string | null): SearchQuery => ({ q, filters, cursor });
  /** The query that produced the results on the screen: «show more» continues it (never the text typed since) */
  const shownQuery = useRef<SearchQuery | null>(null);
  const hasQuery = queryWords(q).length > 0 || !!filters.line || !!filters.tab || !!filters.tag;

  // A pause after the last key, then the query (the one before is cancelled)
  useEffect(() => {
    last = { q, filters };
    if (!hasQuery) {
      session.current?.cancel();
      setResults([]);
      setNext(null);
      shownQuery.current = null;
      setState('idle');
      return;
    }
    setState('loading');
    const timer = window.setTimeout(() => {
      const sent = query(null);
      void session.current?.search(sent).then((a) => {
        if (a.kind === 'stale') return;
        if (a.kind === 'error') {
          setState('error');
          return;
        }
        shownQuery.current = sent;
        setResults(a.results);
        setNext(a.next);
        setSource(a.source);
        setActive(0);
        setState('done');
      });
    }, SEARCH_UI.debounceMs);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, filters, index]);

  const loadMore = () => {
    const page = nextPageQuery(shownQuery.current, next);
    if (!page) return;
    setState('loading');
    void session.current?.more(page).then((a) => {
      if (a.kind === 'stale') return;
      if (a.kind === 'error') {
        setState('error');
        return;
      }
      setResults((r) => [...r, ...a.results]);
      setNext(a.next);
      setState('done');
    });
  };

  const openResult = (r: SearchResult) => {
    const where = locateStep(getState(), r.uid);
    if (!where.ok) {
      // Changed or deleted after the search answered: say so and search again
      setNotice(where.reason === 'archived' ? s.goneArchived({ title: r.title }) : s.gone({ title: r.title }));
      setFilters((f) => ({ ...f }));
      return;
    }
    closeSearch();
    navigateToUid(r.uid, { sheet: true });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!results.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (e.key === 'ArrowDown' ? Math.min(results.length - 1, i + 1) : Math.max(0, i - 1)));
    } else if (e.key === 'Home' && e.ctrlKey) {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End' && e.ctrlKey) {
      e.preventDefault();
      setActive(results.length - 1);
    } else if (e.key === 'Enter') {
      const r = results[active];
      if (r) {
        e.preventDefault();
        openResult(r);
      }
    }
  };
  // The active option stays in view
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);

  const lines = plan ? plan.lanes.filter((l) => !l.synthetic) : [];
  const tagList = useMemo(() => {
    const set = new Set<string>();
    if (plan) for (const id of plan.topo) for (const tg of plan.nodes[id]?.tags ?? []) set.add(tg);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [plan]);
  const activeId = results.length ? `${listId}-${active}` : undefined;
  const status = state === 'loading' ? s.loading : state === 'error' ? s.error : state === 'done' ? (results.length ? s.count({ n: results.length, more: next ? 1 : 0 }) : s.none) : s.hint;

  return (
    <Modal title={s.title} icon="search" onClose={closeSearch} size="lg" fullOnPhone className="search-dialog">
      <div className="search-box" role="search">
        <div className="search-input">
          <Icon name="search" />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-label={s.label}
            aria-expanded={results.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            aria-describedby={`${listId}-status`}
            autoFocus
            spellCheck={false}
            maxLength={SEARCH_UI.queryMaxChars}
            placeholder={s.placeholder}
            value={q}
            onChange={(e) => {
              setNotice(null);
              setQ(e.target.value);
            }}
            onKeyDown={onKeyDown}
          />
          {state === 'loading' && <Busy />}
        </div>
        <div className="search-filters">
          <FilterSelect label={s.line} value={filters.line} onChange={(v) => setFilters({ ...filters, line: v })} options={lines.map((l) => ({ value: l.uid, label: l.name }))} all={s.anyLine} />
          {tabs.length > 0 && <FilterSelect label={s.tab} value={filters.tab} onChange={(v) => setFilters({ ...filters, tab: v })} options={tabs.map((t) => ({ value: t.uid, label: t.name }))} all={s.anyTab} />}
          {tagList.length > 0 && <FilterSelect label={s.tag} value={filters.tag} onChange={(v) => setFilters({ ...filters, tag: v })} options={tagList.map((t) => ({ value: t, label: `#${t}` }))} all={s.anyTag} />}
        </div>
        <p id={`${listId}-status`} className="search-status muted small" role="status" aria-live="polite">
          {status}
          {state === 'done' && source === 'local' && hasQuery && !sharing ? ` · ${s.localNote}` : ''}
        </p>
        {notice && (
          <p className="callout callout-warn small" role="alert">
            <Icon name="warning" />
            {notice}
          </p>
        )}
        <ul id={listId} role="listbox" aria-label={s.results} className="search-results-list">
          {results.map((r, i) => (
            <ResultOption key={`${r.uid}-${i}`} id={`${listId}-${i}`} plan={plan} r={r} q={q} selected={i === active} onPick={() => openResult(r)} onHover={() => setActive(i)} />
          ))}
        </ul>
        {next && state !== 'loading' && (
          <button type="button" className="btn btn-text btn-sm" onClick={loadMore}>
            <Icon name="expandMore" />
            {s.more}
          </button>
        )}
        {state === 'error' && (
          <button type="button" className="btn btn-tonal btn-sm" onClick={() => setFilters({ ...filters })}>
            <Icon name="refresh" />
            {s.retry}
          </button>
        )}
      </div>
    </Modal>
  );
}

function FilterSelect({ label, value, onChange, options, all }: { label: string; value: string | null; onChange: (v: string | null) => void; options: Array<{ value: string; label: string }>; all: string }) {
  return (
    <label className="search-filter">
      <span className="search-filter-label">{label}</span>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Text with the words of the query marked (built as text nodes: nothing of the plan is read as markup) */
function Marked({ text, q }: { text: string; q: string }) {
  const words = queryWords(q);
  if (!words.length) return <>{text}</>;
  const folded = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // Folding can change the length of a text (decomposed letters): mark only when it is the same length
  if (folded.length !== text.length) return <>{text}</>;
  const marks: Array<[number, number]> = [];
  for (const w of words) {
    let at = folded.indexOf(w);
    while (at >= 0) {
      marks.push([at, at + w.length]);
      at = folded.indexOf(w, at + w.length);
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  const out: Array<string | { mark: string }> = [];
  let pos = 0;
  for (const [a, b] of marks) {
    if (a < pos) continue;
    if (a > pos) out.push(text.slice(pos, a));
    out.push({ mark: text.slice(a, b) });
    pos = b;
  }
  if (pos < text.length) out.push(text.slice(pos));
  return <>{out.map((p, i) => (typeof p === 'string' ? <span key={i}>{p}</span> : <mark key={i}>{p.mark}</mark>))}</>;
}

function ResultOption({ id, plan, r, q, selected, onPick, onHover }: { id: string; plan: CompiledPlan | null; r: SearchResult; q: string; selected: boolean; onPick: () => void; onHover: () => void }) {
  const { m } = useI18n();
  const s = m.areas.views.search;
  const tabs = useStore((st) => st.tabs);
  const key = plan?.uidToId[r.uid];
  const node = key ? plan?.nodes[key] : undefined;
  const path = plan && key ? groupPathOf(plan, key).map((g) => plan.groups?.[g]?.name ?? g) : [];
  const tabNames = r.tabUids.map((u) => tabs.find((t) => t.uid === u)?.name).filter((x): x is string => !!x);
  const where = [r.lineName, tabNames.length ? s.inTabs({ tabs: tabNames.join(', ') }) : s.mainTab, path.join(' › ')].filter(Boolean).join(' · ');
  const field = s.fields[r.matched.field];
  return (
    <li id={id} role="option" aria-selected={selected} className={`search-option ${selected ? 'is-active' : ''} ${node ? '' : 'is-gone'}`} style={node ? cssVars({ lc: laneVar(node.lane) }) : undefined} onClick={onPick} onPointerMove={onHover}>
      <span className="search-option-title">
        <Marked text={r.title} q={q} />
      </span>
      <span className="search-option-where">{where}</span>
      {r.matched.field !== 'title' && (
        <span className="search-option-match">
          <b>{r.matched.field === 'attachment' && r.matched.attachmentName ? s.inAttachment({ name: r.matched.attachmentName }) : field}:</b> <Marked text={excerptOfMatch(r.matched.text, q)} q={q} />
        </span>
      )}
    </li>
  );
}
