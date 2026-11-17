import { EVENT_CATEGORIES, KANBAN, KANBAN_COLUMNS, type KanbanColumn } from '@plan/config';
import { classifyNode, type CompiledPlan, type Evaluation, type NodeEval, type PlanNode } from '@plan/core';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { setDevicePrefEntry, tabKeyOf, useDevicePref } from '../../app/device.ts';
import { navigateToUid } from '../../app/navigate.ts';
import { inOpenTab, useOutsideTab } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { openDialog, openNode } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { announce } from '../../lib/announce.ts';
import { categoryClass, toggleCategory } from '../../lib/categories.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { relTime } from '../../lib/format.ts';
import { markdownPlain } from '../../lib/markdown.ts';
import { LocalMark } from '../offline/LocalMark.tsx';
import { BlockNote, CategoryChip, CategorySwatch } from '../ui/CategoryChip.tsx';
import { StepTimers } from '../ui/Countdown.tsx';
import { Segmented } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';
import { adjacentColumn, buildKanban, groupPathOf, windowFor, zoneOfCategory, type KanbanCard, type KanbanFilters, type KanbanZone } from './kanban.ts';
import { moveCard } from './kanbanMoves.ts';

/**
 * REQ_KANBAN_VIEW + REQ_KANBAN_DRAG + REQ_DOING_UI + the owner's «automatic kanban»: the
 * board of what is to do, what I am doing now and what is done, derived from the state of the steps
 * (kanban.ts). Cards move by dragging (mouse/pen), by the «Move to…» menu of each card (every pointer,
 * touch and keyboard) or with Shift+← / Shift+→ on a focused card; all three run the same command
 * (kanbanMoves.ts). A refused move keeps the card and says why on the card itself. Focus follows a
 * card when a change made elsewhere moves it. Phones show one column at a time (its tab is remembered
 * per plan tab and device: REQ_BOARD_MOBILE_MEMORY).
 */

const DRAG_TYPE = 'application/x-action-plan-step';

/** Filters of the board per plan tab (kept while the page is open: coming back finds them as they were) */
const filterMemory = new Map<string, { filters: KanbanFilters; closed: boolean }>();

interface Notice {
  uid: string;
  text: string;
  openDetail: boolean;
}

/**
 * The «Kanban» view of the side bar (a view of its own, no longer a tab of the board): the frame
 * every board has (the space of the bars, one column at a time on phones) around the Kanban.
 */
export function KanbanBoard({ plan, ev, compact }: { plan: CompiledPlan; ev: Evaluation; compact: boolean }) {
  return (
    <div className={`board ${compact ? 'board-compact' : ''} board-kanban`}>
      <KanbanView plan={plan} ev={ev} compact={compact} />
    </div>
  );
}

export function KanbanView({ plan, ev, compact }: { plan: CompiledPlan; ev: Evaluation; compact: boolean }) {
  const { m } = useI18n();
  const k = m.areas.views.kanban;
  const tab = useStore((s) => s.prefs.tab);
  const readOnly = useStore((s) => s.share !== null);
  const outside = useOutsideTab();
  const tabKey = tabKeyOf(tab);
  const remembered = filterMemory.get(tabKey);
  const [filters, setFiltersState] = useState<KanbanFilters>(remembered?.filters ?? { hidden: [], line: null, text: '' });
  const [showClosed, setShowClosedState] = useState(remembered?.closed ?? false);
  // Another plan tab: its own filters
  const lastTab = useRef(tabKey);
  useEffect(() => {
    if (lastTab.current === tabKey) return;
    lastTab.current = tabKey;
    const r = filterMemory.get(tabKey);
    setFiltersState(r?.filters ?? { hidden: [], line: null, text: '' });
    setShowClosedState(r?.closed ?? false);
  }, [tabKey]);
  const setFilters = (f: KanbanFilters) => {
    filterMemory.set(tabKey, { filters: f, closed: showClosed });
    setFiltersState(f);
  };
  const setShowClosed = (v: boolean) => {
    filterMemory.set(tabKey, { filters, closed: v });
    setShowClosedState(v);
  };
  // A line filter that is not in the open tab any more falls back to every line
  const lanes = useMemo(() => plan.lanes.filter((l) => !l.synthetic && !l.archived && !outside?.has(l.id)), [plan, outside]);
  const lineFilter = filters.line && lanes.some((l) => l.id === filters.line) ? filters.line : null;
  const effective = useMemo(() => (lineFilter === filters.line ? filters : { ...filters, line: null }), [filters, lineFilter]);
  const board = useMemo(() => buildKanban(plan, ev, { filters: effective, inTab: (n) => inOpenTab(n, outside) }), [plan, ev, effective, outside]);

  // Phones: one column at a time, remembered per plan tab and device
  const memory = useDevicePref('kanban')[tabKey];
  const storedColumn = memory?.column;
  const phoneZone: KanbanZone = storedColumn === 'todo' || storedColumn === 'doing' || storedColumn === 'done' || storedColumn === 'closed' ? storedColumn : 'doing';
  const setPhoneZone = (z: KanbanZone) => void setDevicePrefEntry('kanban', tab, { ...memory, column: z });

  /* Moves in flight: the card shows where it was dropped (tentative) until the server answers */
  const [tentative, setTentative] = useState<Readonly<Record<string, KanbanColumn>>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [focusUid, setFocusUid] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const move = useCallback(
    async (card: KanbanCard, to: KanbanColumn) => {
      const node = plan.nodes[card.id];
      if (!node || readOnly) return;
      setNotice(null);
      setTentative((t) => ({ ...t, [card.uid]: to }));
      const r = await moveCard(card.id, to);
      setTentative((t) => {
        const next = { ...t };
        delete next[card.uid];
        return next;
      });
      if (r.ok === true) announce(r.queued ? k.movedLocally({ title: node.title, column: k.columns[to] }) : k.moved({ title: node.title, column: k.columns[to] }));
      else if (r.ok === false) {
        setNotice({ uid: card.uid, text: r.reason, openDetail: r.openDetail });
        announce(r.reason);
      }
    },
    [plan, readOnly, k],
  );

  // The focus stays on its card when the card changes column (a move here, or a change made on another
  // device): the element that had it left the page, so the same card in its new place takes it back
  const focusedEl = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = focusedEl.current;
    if (!focusUid || !el || el.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const next = rootRef.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(focusUid)}"] .kanban-card-main`);
    if (next) {
      focusedEl.current = next;
      next.focus({ preventScroll: false });
    }
  });
  const onFocusCard = useCallback((uid: string, el: HTMLElement) => {
    focusedEl.current = el;
    setFocusUid(uid);
  }, []);

  const zones = useMemo(() => {
    const out: Record<KanbanZone, KanbanCard[]> = { todo: [], doing: [], done: [], closed: [] };
    for (const z of ['todo', 'doing', 'done', 'closed'] as const)
      for (const c of board.zones[z]) {
        const to = tentative[c.uid];
        if (to && to !== z) continue;
        out[z].push(c);
      }
    for (const z of ['todo', 'doing', 'done', 'closed'] as const)
      for (const c of board.zones[z]) {
        const to = tentative[c.uid];
        if (to && to !== z) out[to].unshift({ ...c, zone: to });
      }
    return out;
  }, [board, tentative]);

  const anyCard = EVENT_CATEGORIES.some((c) => board.categoryCounts[c] > 0);
  const filtering = effective.hidden.length > 0 || !!effective.line || !!effective.text.trim();
  const shownZones: readonly KanbanZone[] = compact ? [phoneZone] : showClosed ? ['todo', 'doing', 'done', 'closed'] : KANBAN_COLUMNS;

  return (
    <div ref={rootRef} className={`kanban ${compact ? 'kanban-compact' : ''}`}>
      <KanbanToolbar plan={plan} board={board} filters={effective} lanes={lanes} onChange={setFilters} compact={compact} />
      {compact ? (
        <Segmented
          className="kanban-phone-tabs"
          label={k.columnsLabel}
          value={phoneZone}
          onChange={setPhoneZone}
          options={(['todo', 'doing', 'done', 'closed'] as const).map((z) => ({ value: z, label: `${k.columns[z]} ${m.common.count({ n: zones[z].length })}` }))}
        />
      ) : (
        <div className="kanban-closed-toggle">
          <button type="button" className="btn btn-text btn-sm" aria-pressed={showClosed} onClick={() => setShowClosed(!showClosed)}>
            <Icon name={showClosed ? 'visibilityOff' : 'visibility'} />
            {showClosed ? k.hideClosed : k.showClosed({ n: zones.closed.length })}
          </button>
        </div>
      )}
      {notice && !zonesHave(zones, notice.uid) && <NoticeBar notice={notice} plan={plan} onClose={() => setNotice(null)} />}
      {!anyCard ? (
        <div className="kanban-empty card">
          <Icon name="board" size="2rem" />
          <p>{k.emptyPlan}</p>
          {!readOnly && (
            <button type="button" className="btn btn-tonal" onClick={() => openDialog({ kind: 'wizard', mode: 'step', line: lanes[0]?.uid ?? null })}>
              <Icon name="add" />
              {m.diagram.addStep}
            </button>
          )}
        </div>
      ) : board.total === 0 && filtering ? (
        <p className="callout kanban-all-hidden" role="status">
          <Icon name="visibilityOff" />
          <span className="flex-1">{k.allHidden}</span>
          <button type="button" className="btn btn-tonal btn-sm" onClick={() => setFilters({ hidden: [], line: null, text: '' })}>
            {k.clearFilters}
          </button>
        </p>
      ) : null}
      <div className="kanban-columns scroll-area" role="list" aria-label={k.title}>
        {shownZones.map((z) => (
          <KanbanColumnView key={z} zone={z} plan={plan} ev={ev} cards={zones[z]} tentative={tentative} notice={notice} focusUid={focusUid} readOnly={readOnly} onFocusCard={onFocusCard} onMove={move} onDismissNotice={() => setNotice(null)} />
        ))}
      </div>
    </div>
  );
}

const zonesHave = (zones: Record<KanbanZone, KanbanCard[]>, uid: string): boolean => (['todo', 'doing', 'done', 'closed'] as const).some((z) => zones[z].some((c) => c.uid === uid));

function NoticeBar({ notice, plan, onClose }: { notice: Notice; plan: CompiledPlan; onClose: () => void }) {
  const { m } = useI18n();
  const id = plan.uidToId[notice.uid];
  return (
    <p className="callout callout-warn kanban-notice" role="alert">
      <Icon name="warning" />
      <span className="flex-1">{notice.text}</span>
      {notice.openDetail && id && (
        <button type="button" className="btn btn-tonal btn-sm" onClick={() => openNode(id, { sheet: true })}>
          {m.areas.views.kanban.openDetail}
        </button>
      )}
      <IconButton icon="close" label={m.common.close} onClick={onClose} className="icon-btn-sm" />
    </p>
  );
}

/* ───────────── Toolbar: filters and counters ───────────── */

function KanbanToolbar({ plan, board, filters, lanes, onChange, compact }: { plan: CompiledPlan; board: ReturnType<typeof buildKanban>; filters: KanbanFilters; lanes: CompiledPlan['lanes']; onChange: (f: KanbanFilters) => void; compact: boolean }) {
  const { m } = useI18n();
  const k = m.areas.views.kanban;
  void plan;
  return (
    <div className={`kanban-toolbar ${compact ? 'kanban-toolbar-compact' : ''}`}>
      <div className="kanban-filter-row">
        <label className="kanban-search">
          <Icon name="search" />
          <span className="sr-only">{k.filterText}</span>
          <input type="search" value={filters.text} maxLength={KANBAN.filterMaxChars} placeholder={k.filterText} spellCheck={false} onChange={(e) => onChange({ ...filters, text: e.target.value })} />
        </label>
        {lanes.length > 1 && (
          <label className="kanban-line">
            <span className="sr-only">{k.filterLine}</span>
            <select value={filters.line ?? ''} onChange={(e) => onChange({ ...filters, line: e.target.value || null })}>
              <option value="">{k.allLines}</option>
              {lanes.map((l) => (
                <option key={l.uid} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <Icon name="expandMore" />
          </label>
        )}
      </div>
      <ScrollRow outerClassName="flex-1" className="chip-row scroll-x kanban-cats" role="group" aria-label={k.filterCategories}>
        {EVENT_CATEGORIES.map((c) => {
          const on = !filters.hidden.includes(c);
          const n = board.categoryCounts[c];
          if (!n && on) return null;
          return (
            <button key={c} type="button" className={`chip chip-sm cat-filter ${categoryClass(c)}`} aria-pressed={on} title={m.areas.views.categoryHints[c]} onClick={() => onChange({ ...filters, hidden: toggleCategory(filters.hidden, c) })}>
              <CategorySwatch category={c} />
              {m.areas.core.categories[c]}
              <span className="chip-count">{m.common.count({ n })}</span>
            </button>
          );
        })}
      </ScrollRow>
    </div>
  );
}

/* ───────────── A column ───────────── */

interface ColumnProps {
  zone: KanbanZone;
  plan: CompiledPlan;
  ev: Evaluation;
  cards: KanbanCard[];
  tentative: Readonly<Record<string, KanbanColumn>>;
  notice: Notice | null;
  focusUid: string | null;
  readOnly: boolean;
  onFocusCard: (uid: string, el: HTMLElement) => void;
  onMove: (card: KanbanCard, to: KanbanColumn) => void;
  onDismissNotice: () => void;
}

/** Cards drawn per column (grown by «show more» or by reaching the end): per plan tab, while the page is open */
const windowMemory = new Map<string, number>();

function KanbanColumnView({ zone, plan, ev, cards, tentative, notice, focusUid, readOnly, onFocusCard, onMove, onDismissNotice }: ColumnProps) {
  const { m } = useI18n();
  const k = m.areas.views.kanban;
  const [shown, setShown] = useState(() => windowMemory.get(zone) ?? KANBAN.windowCards);
  const limit = windowFor(cards, shown, KANBAN.windowCards, focusUid);
  const visible = cards.slice(0, limit);
  const more = cards.length - visible.length;
  const grow = () => {
    const next = limit + KANBAN.windowCards;
    windowMemory.set(zone, next);
    setShown(next);
  };
  // Reaching the end of the list draws the next window (the button stays for keyboards)
  const sentinel = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || more <= 0 || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) grow();
    });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [more, limit]);

  const [over, setOver] = useState(false);
  const droppable = zone !== 'closed' && !readOnly;
  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (!droppable || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!over) setOver(true);
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    setOver(false);
    if (!droppable) return;
    const uid = e.dataTransfer.getData(DRAG_TYPE);
    const id = plan.uidToId[uid];
    if (!id) return;
    e.preventDefault();
    const category = classifyNode(plan, ev, id);
    if (!category) return;
    onMove({ id, uid, category, zone: zoneOfCategory(category), highlighted: false }, zone as KanbanColumn);
  };
  const titleId = `kanban-col-${zone}`;
  return (
    <section
      className={`kanban-col kanban-col-${zone} ${over ? 'is-drop-target' : ''}`}
      role="listitem"
      aria-labelledby={titleId}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
    >
      <header className="kanban-col-head">
        <h2 id={titleId} className="kanban-col-title">
          {k.columns[zone]}
          <span className="chip-count" aria-label={k.count({ n: cards.length })}>
            {m.common.count({ n: cards.length })}
          </span>
        </h2>
        <p className="kanban-col-hint">{k.hints[zone]}</p>
        {over && zone !== 'closed' && <p className="kanban-drop-hint">{k.dropHint({ state: m.areas.core.states[zone === 'todo' ? 'pending' : zone] })}</p>}
      </header>
      <ul className="kanban-cards" aria-label={k.columns[zone]}>
        {visible.map((c) => (
          <KanbanCardView
            key={c.uid}
            card={c}
            plan={plan}
            node={plan.nodes[c.id] as PlanNode}
            ne={ev.nodes[c.id] as NodeEval}
            ev={ev}
            pending={!!tentative[c.uid]}
            notice={notice?.uid === c.uid ? notice : null}
            readOnly={readOnly}
            onFocus={(el) => onFocusCard(c.uid, el)}
            onMove={(to) => onMove(c, to)}
            onDismissNotice={onDismissNotice}
          />
        ))}
        {!cards.length && <li className="kanban-col-empty muted small">{k.empty[zone]}</li>}
        {more > 0 && (
          <li ref={sentinel} className="kanban-more">
            <button type="button" className="btn btn-text btn-sm" onClick={grow}>
              <Icon name="expandMore" />
              {k.showMore({ n: Math.min(more, KANBAN.windowCards), more })}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

/* ───────────── A card ───────────── */

interface CardProps {
  card: KanbanCard;
  plan: CompiledPlan;
  node: PlanNode;
  ne: NodeEval;
  ev: Evaluation;
  pending: boolean;
  notice: Notice | null;
  readOnly: boolean;
  onFocus: (el: HTMLElement) => void;
  onMove: (to: KanbanColumn) => void;
  onDismissNotice: () => void;
}

const KanbanCardView = memo(function KanbanCardView({ card, plan, node, ne, ev, pending, notice, readOnly, onFocus, onMove, onDismissNotice }: CardProps) {
  const { m } = useI18n();
  const k = m.areas.views.kanban;
  const busy = useStore((s) => !!s.busy[node.uid]);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const lane = plan.lanes.find((l) => l.id === node.lane);
  const path = groupPathOf(plan, node.id).map((g) => plan.groups?.[g]?.name ?? g);
  const implied = (card.zone === 'todo' && card.category === 'todo') || (card.zone === 'doing' && card.category === 'doing') || (card.zone === 'done' && card.category === 'done');
  const target = (dir: -1 | 1) => adjacentColumn(card.zone, dir);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const li = e.currentTarget.closest('li');
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      const to = target(e.key === 'ArrowRight' ? 1 : -1);
      e.preventDefault();
      if (to && !readOnly) onMove(to);
      else announce(k.noColumnThere);
      return;
    }
    if (e.shiftKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const sib = (e.key === 'ArrowDown' ? li?.nextElementSibling : li?.previousElementSibling) as HTMLElement | null;
      sib?.querySelector<HTMLElement>('.kanban-card-main')?.focus();
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const col = e.currentTarget.closest('.kanban-col');
      const next = (e.key === 'ArrowRight' ? col?.nextElementSibling : col?.previousElementSibling) as HTMLElement | null;
      const first = next?.querySelector<HTMLElement>('.kanban-card-main');
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const items: MenuItem[] = [
    ...(['todo', 'doing', 'done'] as const).map((z, i): MenuItem => ({
      icon: z === 'todo' ? 'radio' : z === 'doing' ? 'play' : 'checkCircle',
      label: k.moveTo({ column: k.columns[z] }),
      onSelect: () => onMove(z),
      disabled: readOnly || card.zone === z,
      checked: card.zone === z,
      hint: readOnly ? k.readOnly : card.zone === z ? k.alreadyHere : undefined,
      divider: i === 0 ? false : undefined,
    })),
    { icon: 'openInNew', label: k.openDetail, onSelect: () => openNode(node.id, { sheet: true }), divider: true },
    { icon: 'sitemap', label: k.showInDiagram, onSelect: () => void navigateToUid(node.uid) },
  ];

  return (
    <li
      className={`kanban-card ${categoryClass(card.category)} ${card.highlighted ? 'is-highlighted' : ''} ${pending ? 'is-pending' : ''} prio-${ne.priority}`}
      data-card={node.uid}
      style={cssVars({ lc: laneVar(node.lane) })}
      draggable={!readOnly && !busy && !pending}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, node.uid);
        e.dataTransfer.setData('text/plain', node.title);
        e.dataTransfer.effectAllowed = 'move';
        e.currentTarget.classList.add('is-dragging');
      }}
      onDragEnd={(e) => e.currentTarget.classList.remove('is-dragging')}
      aria-busy={busy || pending || undefined}
    >
      <button type="button" className="kanban-card-main" onClick={() => openNode(node.id, { sheet: true })} onKeyDown={onKeyDown} onFocus={(e) => onFocus(e.currentTarget)} aria-describedby={`kanban-desc-${node.uid}`}>
        <span className="kanban-card-top">
          {!readOnly && <Icon name="dragIndicator" className="kanban-drag" />}
          {lane && !lane.synthetic && <span className="line-badge line-badge-sm">{lane.id.slice(0, 6)}</span>}
          <span className="kanban-card-title">{node.title}</span>
          {(busy || pending) && <Busy />}
        </span>
        {path.length > 0 && <span className="kanban-card-path">{path.join(' › ')}</span>}
        {node.description && <span className="kanban-card-desc">{markdownPlain(node.description)}</span>}
        <span className="kanban-card-meta">
          {!implied && <CategoryChip category={card.category} />}
          {card.highlighted && (
            <span className="kanban-soon">
              <Icon name="bolt" />
              {k.soon}
            </span>
          )}
          {ne.doing && ne.startedAt && <span>{k.doingSince({ when: relTime(ne.startedAt, ev.now) })}</span>}
          {lane && !lane.synthetic && <span className="kanban-card-line">{lane.name}</span>}
          <LocalMark uid={node.uid} />
        </span>
        {card.zone !== 'done' && <BlockNote plan={plan} ev={ev} id={node.id} compact />}
        <StepTimers ne={ne} now={ev.now} compact />
        <span id={`kanban-desc-${node.uid}`} className="sr-only">
          {[m.areas.core.categories[card.category], k.keysHint].join('. ')}
        </span>
      </button>
      <IconButton icon="moreVert" label={k.cardMenu({ title: node.title })} aria-haspopup="menu" className="icon-btn-sm kanban-card-menu" onClick={(e) => setMenu(e.currentTarget)} />
      {menu && <Menu anchor={menu} items={items} label={k.cardMenu({ title: node.title })} title={node.title} onClose={() => setMenu(null)} align="end" />}
      {notice && (
        <p className="kanban-card-notice" role="alert">
          <Icon name="warning" />
          <span className="flex-1">{notice.text}</span>
          {notice.openDetail && (
            <button type="button" className="link-btn" onClick={() => openNode(node.id, { sheet: true })}>
              {k.openDetail}
            </button>
          )}
          <IconButton icon="close" label={m.common.close} onClick={onDismissNotice} className="icon-btn-sm" />
        </p>
      )}
    </li>
  );
});

/** Puts the keyboard focus on the first card of a column (or on its heading when it is empty) */
export function focusKanbanColumn(zone: KanbanZone): void {
  const col = document.querySelector<HTMLElement>(`.kanban-col-${zone}`);
  const first = col?.querySelector<HTMLElement>('.kanban-card-main');
  if (first) first.focus();
  else {
    const h = col?.querySelector<HTMLElement>('.kanban-col-title');
    if (h) {
      h.tabIndex = -1;
      h.focus();
    }
  }
}
