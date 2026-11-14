import { CALENDAR_NAV, CALENDAR_UI, DAY_MS, LONG_PRESS, type EventCategory } from '@plan/config';
import { addDays, agendaDays, agendaEvents, agendaMonth, agendaWeek, startOfDay, startOfWeek, toISODate, type AgendaEvent, type AgendaWeek, type CompiledPlan, type DecisionEntry, type EventFilter, type Evaluation, type PlanNode } from '@plan/core';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { navigateToUid } from '../../app/navigate.ts';
import { inOpenTab, useOutsideTab } from '../../app/plan.ts';
import { registerContextMenuProvider } from '../../app/shortcuts.ts';
import { useStore } from '../../app/store.ts';
import type { CalendarMode } from '../../app/types.ts';
import { openNode } from '../../app/ui.ts';
import { localeInfo, useI18n } from '../../i18n/index.ts';
import { categoryClass } from '../../lib/categories.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { cap, monthName } from '../../lib/format.ts';
import { LongPress } from '../diagram/longPress.ts';
import { Segmented } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { CalendarFilterMenu, CalendarFilterRow, type FilterProps } from './CalendarFilters.tsx';
import { buildCalendarData, countCategories, eventTarget, isDecisionKey, type CalendarData, type CalendarSummary } from './calendarData.ts';
import { parseJump, prefetchRange, proposeDay, proposeSlot, stepCursor, toIsoMonth, LIST_BEFORE_DAYS, type CalendarView, type SlotProposal } from './calendarMath.ts';
import { calendarScrollOf, readCalendarPlace, rememberCalendarScroll, saveCalendarPlace, setSelectedOccurrence } from './calendarMemory.ts';
import { openCreateNode } from '../editor/createNode.ts';

/**
 * Calendar of the plan (section 4, AP2_REC_CALENDARIO, AP2_CALENDARIO_NODO, AP2_CALENDARIO_REAL,
 * AP2_CALENDARIO_CONVERGENCIA, AP2_PRIORIDAD_DESTACAR, AP2_HACIENDO_UI).
 *
 * Large screens: a month grid (ranges as bars), a week with hour slots, or a list. Phones: a week strip
 * (swipe to change the week) and the list of the chosen day and the next days. Any month can be
 * reached — previous / next, «Hoy», a jump to a month or a date — whether it has events or not; the
 * occurrences of every series are worked out for the interval in view (calendarData.ts), also offline
 * from the cached copy. «Completo» shows every date; «Resumido real» only what is confirmed and still to
 * do on the current route, with «Decidir para E» for an open decision whose alternatives meet again.
 * Every event has core's category (the same filters and colours as the board and the lists) and core's
 * highlight by priority. A right click (or Shift+F10, or a long press) on a free day or hour offers
 * «Crear evento» there. Opening an event takes the person to its step in the diagram (its tab, line and
 * group opened, the occurrence kept); coming back finds the same view, day, filters and scroll.
 */

const DAYS_PER_WEEK = 7;
const HOURS = 24;
const MINUTES_PER_HOUR = 60;
const dayIdx = (d: Date): number => Math.round(startOfDay(d).getTime() / DAY_MS);
const fromIso = (iso: string): Date => {
  const [y, mo, d] = iso.split('-').map(Number);
  return new Date(y ?? 1970, (mo ?? 1) - 1, d ?? 1);
};

/** What the calendar shows: its data, the filters and what they keep */
interface Shown {
  plan: CompiledPlan;
  ev: Evaluation;
  data: CalendarData;
  keep: EventFilter;
  filters: FilterProps;
  /** Every event is hidden by the filters */
  allHidden: boolean;
  readOnly: boolean;
  simple: boolean;
  onOpen: (e: AgendaEvent) => void;
  onMenu: (target: MenuTarget, at: { x: number; y: number } | HTMLElement) => void;
  focusKey: string | null;
}
const ShownContext = createContext<Shown | null>(null);
const useShown = (): Shown => {
  const v = useContext(ShownContext);
  if (!v) throw new Error('AgendaView: no context');
  return v;
};

type MenuTarget = { kind: 'free'; proposal: SlotProposal } | { kind: 'event'; event: AgendaEvent; proposal: SlotProposal | null };

function evClass(e: AgendaEvent, shown: Shown): string {
  const c = shown.data.category.get(e.key) ?? null;
  return [
    categoryClass(c),
    isDecisionKey(e.key) ? 'ev-decide' : '',
    e.kind === 'expected' ? 'ev-expected' : '',
    e.kind === 'horizon' ? 'ev-context' : '',
    c === 'done' ? 'ev-done' : '',
    c === 'failed' ? 'ev-failed' : '',
    c === 'off_route' || c === 'cancelled' ? 'ev-excluded' : '',
    shown.data.highlighted.has(e.key) ? 'ev-upcoming is-highlighted' : '',
    e.risky ? 'ev-risky' : '',
    e.impossible ? 'ev-impossible' : '',
    shown.focusKey === e.key ? 'is-new' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

const laneColor = (e: AgendaEvent) => cssVars({ lc: e.lane ? laneVar(e.lane) : 'var(--md-outline)' });

function eventsOfDay(week: AgendaWeek, iso: string): AgendaEvent[] {
  const k = dayIdx(fromIso(iso));
  const out: AgendaEvent[] = [];
  for (const b of week.bars) if (dayIdx(b.event.start) <= k && dayIdx(b.event.end) >= k && !out.includes(b.event)) out.push(b.event);
  for (const d of week.days) if (d.iso === iso) out.push(...d.events);
  return out.sort((a, b) => Number(!a.allDay) - Number(!b.allDay) || a.start.getTime() - b.start.getTime());
}

/** Hidden categories and how to change them (the device keeps them; a shared view keeps its own) */
export interface AgendaFilters {
  hidden: EventCategory[];
  set: (hidden: EventCategory[]) => void;
}

/**
 * The calendar. `filters`: hidden categories and how to change them (this device keeps them; a shared
 * view keeps its own). `outside`: lines not shown (the open tab: APP_FILTRAR). `simple`: the read-only
 * calendar of a shared link (a list, nothing to create).
 */
export default function AgendaView({
  plan,
  ev,
  compact,
  right = 0,
  filters,
  outside: outsideProp,
  simple = false,
}: {
  plan: CompiledPlan;
  ev: Evaluation;
  compact: boolean;
  right?: number;
  filters?: AgendaFilters;
  outside?: ReadonlySet<string> | null;
  simple?: boolean;
}) {
  const { m, locale } = useI18n();
  const accountMode = useStore((s) => s.prefs.calendarMode);
  const readOnly = useStore((s) => s.share !== null) || simple;
  const tabOutside = useOutsideTab();
  const outside = outsideProp === undefined ? tabOutside : outsideProp;
  const weekStart = localeInfo(locale).weekStart;

  /* Where the calendar is: this device's memory (calendarMemory.ts) */
  const [place, setPlace] = useState(() => readCalendarPlace(ev.now, accountMode));
  const view: CalendarView = simple ? 'list' : place.view;
  const change = useCallback((patch: Partial<typeof place>) => {
    setPlace((p) => ({ ...p, ...patch }));
    saveCalendarPlace(patch);
  }, []);
  const hidden = filters?.hidden ?? place.hidden;
  const setHidden = filters?.set ?? ((h: EventCategory[]) => change({ hidden: h }));

  const range = useMemo(() => prefetchRange(compact ? 'week' : view, place.cursor, weekStart), [compact, view, place.cursor, weekStart]);
  const data = useMemo(
    () => buildCalendarData({ plan, ev, from: range.from, to: range.to, summary: place.summary, inTab: (n: PlanNode) => inOpenTab(n, outside), decideLabel: (title) => m.areas.core.decideFor({ title }) }),
    [plan, ev, range, place.summary, outside, m],
  );

  /* «Crear evento» and the menus of the cells and the events */
  const [menu, setMenu] = useState<{ target: MenuTarget; at: { x: number; y: number } | HTMLElement } | null>(null);
  const [focusUid, setFocusUid] = useState<string | null>(null);
  const preferredLine = useStore((s) => (s.selected ? (plan.lanes.find((l) => l.id === plan.nodes[s.selected ?? '']?.lane)?.uid ?? null) : null));
  // «Crear evento» opens the common node editor (simple or advanced) with the date, time and context
  // of the slot; after saving, the calendar shows that day and focuses the new entry (section 4)
  const openCreate = useCallback(
    (proposal: SlotProposal) =>
      openCreateNode({
        date: proposal.date,
        endDate: proposal.endDate,
        allDay: proposal.time === null,
        ...(proposal.time !== null ? { time: proposal.time } : {}),
        ...(proposal.endTime !== null ? { endTime: proposal.endTime } : {}),
        ...(proposal.durationMin !== null ? { durationMin: proposal.durationMin } : {}),
        lineUid: preferredLine,
        returnTo: {
          view: 'calendar',
          onCreated: (r) => {
            change({ cursor: fromIso(proposal.date), picked: proposal.date });
            setFocusUid(r.uid);
          },
        },
      }),
    [preferredLine, change],
  );
  const focusKey = useMemo(() => {
    if (!focusUid) return null;
    const id = plan.uidToId[focusUid];
    return id ? (data.entries.find((e) => e.node === id)?.key ?? null) : null;
  }, [focusUid, plan, data]);
  // The entry just created takes the focus (and is scrolled into view) once the plan has it
  useEffect(() => {
    if (!focusKey) return;
    const el = document.querySelector<HTMLElement>(`[data-event-key="${CSS.escape(focusKey)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
  }, [focusKey]);

  const onOpen = useCallback(
    (e: AgendaEvent) => {
      const target = eventTarget(plan, e.key, e.node, data.decisions);
      if (!target) return;
      if (simple) {
        const id = plan.uidToId[target.uid];
        if (id) openNode(id, { sheet: true });
        return;
      }
      // AP2_CALENDARIO_NODO: uid + occurrence, then the diagram's navigation (tab, line, group, focus); «back» returns here
      setSelectedOccurrence(target.occurrence ? { uid: target.uid, key: target.occurrence } : null);
      navigateToUid(target.uid, { sheet: true });
    },
    [plan, data.decisions, simple],
  );

  const shown = useMemo((): Shown => {
    const hide = new Set(hidden);
    const keep: EventFilter = (e) => {
      const c = data.category.get(e.key);
      return !c || !hide.has(c);
    };
    const all = agendaEvents(data.entries, plan, ev);
    const visible = all.filter(keep).length;
    return {
      plan,
      ev,
      data,
      keep,
      filters: { hidden, onChange: setHidden, counts: countCategories(all, data.category) },
      allHidden: visible === 0 && all.length > 0,
      readOnly,
      simple,
      onOpen,
      onMenu: (target, at) => setMenu({ target, at }),
      focusKey,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setHidden does the same whatever its identity
  }, [data, plan, ev, hidden, readOnly, simple, onOpen, focusKey]);

  // Shift+F10 / the Menu key on a day or an hour slot: the same menu as a right click (AP2_MENU_ACCESIBLE)
  useEffect(
    () =>
      registerContextMenuProvider((target) => {
        const el = target?.closest<HTMLElement>('[data-cal-day],[data-cal-slot]');
        if (!el || readOnly) return false;
        const proposal = proposalOf(el);
        if (!proposal) return false;
        setMenu({ target: { kind: 'free', proposal }, at: el });
        return true;
      }),
    [readOnly],
  );

  const menuItems = (t: MenuTarget): MenuItem[] => {
    const v = m.areas.views.calendar;
    const items: MenuItem[] = [];
    if (t.kind === 'event') items.push({ icon: 'openInNew', label: v.openEvent, onSelect: () => onOpen(t.event) });
    const p = t.proposal;
    if (p && !readOnly) items.push({ icon: 'add', label: p.time ? v.createAt({ date: cap(fmtDay(p.date)), time: p.time }) : v.createOn({ date: cap(fmtDay(p.date)) }), onSelect: () => openCreate(p), divider: t.kind === 'event' });
    if (!items.length) items.push({ icon: 'info', label: v.readOnlyMenu, onSelect: () => undefined, disabled: true });
    return items;
  };
  const { fmt } = useI18n();
  const fmtDay = (iso: string) => fmt.day(fromIso(iso));

  return (
    <ShownContext.Provider value={shown}>
      <div className={`agenda ${compact ? 'agenda-compact' : ''} ${place.summary === 'real' ? 'agenda-real' : ''}`} style={{ paddingRight: right }}>
        {compact ? (
          <PhoneAgenda plan={plan} ev={ev} weekStart={weekStart} place={place} change={change} onCreate={openCreate} />
        ) : (
          <DesktopAgenda plan={plan} ev={ev} weekStart={weekStart} view={view} place={place} change={change} onCreate={openCreate} />
        )}
      </div>
      {menu && <Menu anchor={menu.at} items={menuItems(menu.target)} label={m.areas.views.calendar.menuLabel} onClose={() => setMenu(null)} returnFocus={menu.at instanceof HTMLElement ? menu.at : null} />}
    </ShownContext.Provider>
  );
}

/** The proposal of a day cell («data-cal-day») or an hour slot («data-cal-slot» = «YYYY-MM-DD|H») */
function proposalOf(el: HTMLElement): SlotProposal | null {
  const slot = el.dataset['calSlot'];
  if (slot) {
    const [iso, h] = slot.split('|');
    return iso && h !== undefined ? proposeSlot(iso, Number(h) * MINUTES_PER_HOUR) : null;
  }
  const day = el.dataset['calDay'];
  return day ? proposeDay(day) : null;
}

/** Right click and long press on a free cell (the event menus are on the events themselves) */
function useCellMenu() {
  const shown = useShown();
  const press = useRef<LongPress | null>(null);
  const pending = useRef<HTMLElement | null>(null);
  press.current ??= new LongPress({
    delayMs: CALENDAR_NAV.longPressMs,
    tolerancePx: CALENDAR_NAV.longPressTolerancePx,
    swallowMs: LONG_PRESS.swallowMs,
    onPress: (x, y) => {
      const el = pending.current;
      const proposal = el ? proposalOf(el) : null;
      if (proposal && !shown.readOnly) shown.onMenu({ kind: 'free', proposal }, { x, y });
    },
  });
  useEffect(() => () => press.current?.dispose(), []);
  // A scroll or a zoom (wheel) cancels a press in progress
  useEffect(() => {
    const cancel = () => press.current?.dispose();
    window.addEventListener('scroll', cancel, true);
    window.addEventListener('wheel', cancel, { passive: true });
    return () => {
      window.removeEventListener('scroll', cancel, true);
      window.removeEventListener('wheel', cancel);
    };
  }, []);
  const cellProps = {
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      if (press.current?.swallows()) {
        e.preventDefault();
        press.current.consume();
        return;
      }
      if (shown.readOnly) return;
      const el = (e.target as Element).closest<HTMLElement>('[data-cal-day],[data-cal-slot]');
      const proposal = el ? proposalOf(el) : null;
      if (!proposal) return;
      e.preventDefault();
      const evEl = (e.target as Element).closest<HTMLElement>('[data-event-key]');
      const key = evEl?.dataset['eventKey'];
      if (key) {
        const event = agendaEvents(shown.data.entries, shown.plan, shown.ev).find((x) => x.key === key);
        if (event) {
          shown.onMenu({ kind: 'event', event, proposal }, { x: e.clientX, y: e.clientY });
          return;
        }
      }
      shown.onMenu({ kind: 'free', proposal }, { x: e.clientX, y: e.clientY });
    },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      pending.current = (e.target as Element).closest<HTMLElement>('[data-cal-day],[data-cal-slot]');
      press.current?.down(e);
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => press.current?.move(e),
    onPointerUp: (e: PointerEvent<HTMLElement>) => press.current?.up(e),
    onPointerCancel: (e: PointerEvent<HTMLElement>) => press.current?.up(e),
    onClickCapture: (e: MouseEvent<HTMLElement>) => {
      // The tap that ends a long press does not also pick the day
      if (press.current?.swallows()) {
        e.stopPropagation();
        e.preventDefault();
        press.current.consume();
      }
    },
  };
  return cellProps;
}

/** Everything is hidden by the filters: say so, with the way back */
function AllHidden() {
  const { m } = useI18n();
  const { allHidden, filters } = useShown();
  if (!allHidden) return null;
  return (
    <p className="callout cal-all-hidden" role="status">
      <Icon name="visibilityOff" />
      <span className="flex-1">{m.calendar.filters.allHidden}</span>
      <button type="button" className="btn btn-tonal btn-sm" onClick={() => filters.onChange([])}>
        {m.calendar.filters.showAll}
      </button>
    </p>
  );
}

/** Resumido real: the «Decidir para E» without a date, apart (never at a fictitious time) */
function UndatedDecisions({ plan }: { plan: CompiledPlan }) {
  const { m } = useI18n();
  const { data, onOpen } = useShown();
  if (!data.undated.length) return null;
  const v = m.areas.views.calendar;
  return (
    <section className="card cal-undated" aria-label={v.undatedTitle}>
      <h3 className="card-title">
        <Icon name="callSplit" />
        {v.undatedTitle}
      </h3>
      <p className="muted small">{v.undatedHint}</p>
      <ul className="event-list">
        {data.undated.map((d) => (
          <li key={d.key}>
            <button type="button" className="event-row ev-decide" onClick={() => openDecision(plan, d, onOpen)}>
              <Icon name="callSplit" />
              <span className="event-main">
                <span className="event-title">{m.areas.core.decideFor({ title: d.label })}</span>
                <span className="event-sub">{v.decisionOptions({ options: d.options.join(', '), decision: plan.nodes[d.decision]?.title ?? '' })}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function openDecision(plan: CompiledPlan, d: DecisionEntry, onOpen: (e: AgendaEvent) => void): void {
  const n = plan.nodes[d.decision];
  if (!n) return;
  const now = new Date();
  onOpen({ key: d.key, node: d.decision, lane: n.lane, shared: n.shared, label: d.label, kind: 'task', start: now, end: now, allDay: true, status: null, hasDeps: false, waitingOn: [], upcoming: false, risky: false, impossible: false, group: null });
}

/* ───────────── Navigation bar (shared by both presentations) ───────────── */

function JumpControl({ view, cursor, onJump }: { view: CalendarView | 'phone'; cursor: Date; onJump: (d: Date) => void }) {
  const { m } = useI18n();
  const v = m.areas.views.calendar;
  const [text, setText] = useState(view === 'month' ? toIsoMonth(cursor) : toISODate(cursor));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setText(view === 'month' ? toIsoMonth(cursor) : toISODate(cursor)), [view, cursor]);
  return (
    <label className={`cal-jump ${invalid ? 'is-invalid' : ''}`}>
      <span className="sr-only">{view === 'month' ? v.jumpMonth : v.jumpDate}</span>
      <Icon name="calendar" />
      <input
        type={view === 'month' ? 'month' : 'date'}
        value={text}
        aria-invalid={invalid || undefined}
        title={view === 'month' ? v.jumpMonth : v.jumpDate}
        onChange={(e) => {
          setText(e.target.value);
          const d = parseJump(e.target.value);
          setInvalid(!d && e.target.value !== '');
          if (d) onJump(d);
        }}
      />
    </label>
  );
}

function SummaryToggle({ value, onChange, compact }: { value: CalendarSummary; onChange: (v: CalendarSummary) => void; compact?: boolean }) {
  const { m } = useI18n();
  const v = m.areas.views.calendar;
  return (
    <Segmented
      label={v.summaryLabel}
      value={value}
      onChange={onChange}
      iconsOnly={compact}
      options={[
        { value: 'full', label: v.full, icon: 'calendarMonth' },
        { value: 'real', label: v.real, icon: 'route' },
      ]}
    />
  );
}

/* ───────────── Large screens ───────────── */

interface PartProps {
  plan: CompiledPlan;
  ev: Evaluation;
  weekStart: number;
  place: ReturnType<typeof readCalendarPlace>;
  change: (patch: Partial<ReturnType<typeof readCalendarPlace>>) => void;
  onCreate: (p: SlotProposal) => void;
}

function DesktopAgenda({ plan, ev, weekStart, view, place, change, onCreate }: PartProps & { view: CalendarView }) {
  const { m, fmt } = useI18n();
  const shown = useShown();
  const { keep, filters, simple, readOnly, data } = shown;
  const cursor = place.cursor;
  const v = m.areas.views.calendar;
  const step = (dir: -1 | 1) => change({ cursor: stepCursor(view, cursor, dir) });
  const title = view === 'month' ? monthName(cursor.getFullYear(), cursor.getMonth()) : view === 'week' ? weekTitle(startOfWeek(cursor, weekStart), fmt.date) : cap(fmt.month(cursor.getFullYear(), cursor.getMonth()));
  const labels = {
    prev: view === 'month' ? m.calendar.prevMonth : view === 'week' ? m.calendar.prevWeek : v.prevRange,
    next: view === 'month' ? m.calendar.nextMonth : view === 'week' ? m.calendar.nextWeek : v.nextRange,
  };
  const today = () => change({ cursor: startOfDay(ev.now), picked: toISODate(ev.now) });
  const entries = data.entries;
  const listRef = useRestoredScroll('list');
  return (
    <div className="agenda-desk">
      <div className="agenda-bar">
        <IconButton icon="chevronLeft" label={labels.prev} onClick={() => step(-1)} />
        <IconButton icon="chevronRight" label={labels.next} onClick={() => step(1)} />
        <h2 className="agenda-title" aria-live="polite">
          {title}
        </h2>
        <button type="button" className="btn btn-tonal btn-sm" onClick={today}>
          <Icon name="myLocation" />
          {m.calendar.today}
        </button>
        {!simple && <JumpControl view={view} cursor={cursor} onJump={(d) => change({ cursor: d, picked: toISODate(d) })} />}
        {!simple && (
          <Segmented
            label={m.calendar.title}
            value={view as CalendarMode}
            onChange={(val) => change({ view: val })}
            options={[
              { value: 'month', label: m.calendar.month, icon: 'calendarMonth' },
              { value: 'week', label: m.calendar.week, icon: 'calendarWeek' },
              { value: 'list', label: m.calendar.list, icon: 'list' },
            ]}
          />
        )}
        {!simple && <SummaryToggle value={place.summary} onChange={(s) => change({ summary: s })} />}
        {!readOnly && (
          <button type="button" className="btn btn-filled btn-sm" onClick={() => onCreate(proposeDay(place.picked) ?? (proposeDay(toISODate(cursor)) as SlotProposal))}>
            <Icon name="add" />
            {v.create}
          </button>
        )}
      </div>
      <CalendarFilterRow {...filters} />
      <AllHidden />
      <UndatedDecisions plan={plan} />
      {view === 'month' ? (
        <MonthGrid plan={plan} ev={ev} weekStart={weekStart} cursor={cursor} picked={place.picked} onPick={(iso) => change({ picked: iso })} />
      ) : view === 'week' ? (
        <WeekGrid plan={plan} ev={ev} weekStart={weekStart} cursor={cursor} />
      ) : (
        <div ref={listRef} className="agenda-scroll scroll-area">
          <DayList days={agendaDays(addDays(cursor, -LIST_BEFORE_DAYS), CALENDAR_UI.listDays, entries, plan, ev, keep)} />
          <RangeEmpty from={addDays(cursor, -LIST_BEFORE_DAYS)} days={CALENDAR_UI.listDays} />
        </div>
      )}
    </div>
  );
}

/** A range with no events still reads as a calendar (never a blank page): it says so */
function RangeEmpty({ from, days }: { from: Date; days: number }) {
  const { m } = useI18n();
  const { data, plan, ev, keep } = useShown();
  const any = agendaDays(from, days, data.entries, plan, ev, keep).length > 0;
  return any ? null : <p className="agenda-none">{m.areas.views.calendar.emptyRange}</p>;
}

/** Keeps the scroll of a part of the calendar while the page is open (back from the diagram: same place) */
function useRestoredScroll(key: string, initial?: () => number) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const top = calendarScrollOf(key) ?? initial?.() ?? 0;
    el.scrollTop = top;
    const onScroll = () => rememberCalendarScroll(key, el.scrollTop);
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return ref;
}

function weekTitle(first: Date, date: (d: Date) => string): string {
  return `${date(first)} – ${date(addDays(first, DAYS_PER_WEEK - 1))}`;
}

/** Height of a range bar in the month grid (px) and the room for the day number */
const BAR_H = 20;
const BAR_GAP = 2;
const DAY_NUMBER_H = 34;

function MonthGrid({ plan, ev, weekStart, cursor, picked, onPick }: { plan: CompiledPlan; ev: Evaluation; weekStart: number; cursor: Date; picked: string; onPick: (iso: string) => void }) {
  const { m, fmt } = useI18n();
  const shown = useShown();
  const { keep, data } = shown;
  const cell = useCellMenu();
  const month = useMemo(() => agendaMonth(cursor.getFullYear(), cursor.getMonth(), data.entries, plan, ev, weekStart, keep), [cursor, data, plan, ev, weekStart, keep]);
  const week = month.weeks.find((w) => w.days.some((d) => d.iso === picked)) ?? month.weeks[0];
  const pickedInMonth = month.weeks.some((w) => w.days.some((d) => d.iso === picked));
  const dayEvents = week && pickedInMonth ? eventsOfDay(week, picked) : [];
  const max = CALENDAR_UI.monthCellEvents;
  return (
    <div className="agenda-month">
      <div className="month-grid" role="grid" aria-label={monthName(cursor.getFullYear(), cursor.getMonth())} {...cell}>
        <div className="month-head" role="row">
          {fmt.weekdays(weekStart).map((d, i) => (
            <div key={i} role="columnheader">
              {d}
            </div>
          ))}
        </div>
        {month.weeks.map((w, wi) => (
          <div key={wi} className="month-week" role="row" style={{ minHeight: `calc(5.5rem + ${w.barRows * (BAR_H + BAR_GAP)}px)` }}>
            {w.days.map((d) => (
              <button
                key={d.iso}
                type="button"
                role="gridcell"
                data-cal-day={d.iso}
                aria-selected={picked === d.iso}
                aria-label={m.calendar.dayLabel({ date: d.iso, n: eventsOfDay(w, d.iso).length })}
                className={`month-day ${d.inMonth ? '' : 'out'} ${picked === d.iso ? 'picked' : ''}`}
                onClick={() => onPick(d.iso)}
              >
                <span className={`day-number ${d.today ? 'calendar' : ''}`}>{d.date.getDate()}</span>
                <span style={{ height: w.barRows * (BAR_H + BAR_GAP) }} aria-hidden="true" />
                <span className="day-events">
                  {d.events.slice(0, max).map((e) => (
                    <span key={e.key} className={`ev-chip ${evClass(e, shown)}`} style={laneColor(e)} data-event-key={e.key}>
                      {!e.allDay && <b>{fmt.time(e.start)}</b>} {e.label}
                    </span>
                  ))}
                  {d.events.length > max && <span className="ev-more">{m.calendar.more({ n: d.events.length - max })}</span>}
                </span>
              </button>
            ))}
            {w.bars.map((b, i) => (
              <span
                key={`${b.event.key}-${i}`}
                className={`ev-bar ${evClass(b.event, shown)} ${b.continuesBefore ? 'cont-before' : ''} ${b.continuesAfter ? 'cont-after' : ''}`}
                style={{
                  ...laneColor(b.event),
                  left: `calc(${(b.col / DAYS_PER_WEEK) * 100}% + 2px)`,
                  width: `calc(${(b.span / DAYS_PER_WEEK) * 100}% - 4px)`,
                  top: DAY_NUMBER_H + b.row * (BAR_H + BAR_GAP),
                  height: BAR_H,
                }}
                aria-hidden="true"
              >
                {b.event.label}
              </span>
            ))}
          </div>
        ))}
      </div>
      <section className="agenda-day-panel" aria-label={cap(fmt.day(fromIso(picked)))}>
        <h3>{cap(fmt.day(fromIso(picked)))}</h3>
        <EventList events={dayEvents} />
      </section>
    </div>
  );
}

/** Week with hour slots: a right click (or Shift+F10, or a long press) on an hour proposes that hour */
function WeekGrid({ plan, ev, weekStart, cursor }: { plan: CompiledPlan; ev: Evaluation; weekStart: number; cursor: Date }) {
  const { m, fmt } = useI18n();
  const shown = useShown();
  const { keep, data } = shown;
  const cell = useCellMenu();
  const week = useMemo(() => agendaWeek(cursor, data.entries, plan, ev, weekStart, keep), [cursor, data, plan, ev, weekStart, keep]);
  const scrollRef = useRestoredScroll('week', () => CALENDAR_NAV.firstHour * hourHeight());
  const byDay = useMemo(() => week.days.map((d) => eventsOfDay(week, d.iso)), [week]);
  // Roving focus among the 7 × 24 slots (one tab stop; arrows move)
  const [active, setActive] = useState<{ day: number; hour: number }>({
    day: Math.max(
      0,
      week.days.findIndex((d) => d.today),
    ),
    hour: CALENDAR_NAV.firstHour,
  });
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const moves: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const mv = moves[e.key];
    if (mv && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const next = { day: Math.min(DAYS_PER_WEEK - 1, Math.max(0, active.day + mv[0])), hour: Math.min(HOURS - 1, Math.max(0, active.hour + mv[1])) };
      setActive(next);
      requestAnimationFrame(() => scrollRef.current?.querySelector<HTMLElement>(`[data-slot-pos="${next.day}-${next.hour}"]`)?.focus());
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).dataset['calSlot'] && !shown.readOnly) {
      e.preventDefault();
      const p = proposalOf(e.target as HTMLElement);
      if (p) shown.onMenu({ kind: 'free', proposal: p }, e.target as HTMLElement);
    }
  };
  return (
    <div className="week-grid" {...cell}>
      <div className="week-grid-head">
        <span aria-hidden="true" />
        {week.days.map((d) => (
          <div key={d.iso} className={`week-grid-day ${d.today ? 'calendar' : ''}`} data-cal-day={d.iso}>
            <span>{fmt.weekdays(d.date.getDay(), 'short')[0]}</span>
            <span className={`day-number ${d.today ? 'calendar' : ''}`}>{d.date.getDate()}</span>
          </div>
        ))}
      </div>
      <div className="week-grid-allday" aria-label={m.calendar.allDay}>
        <span className="week-grid-hour">{m.calendar.allDay}</span>
        {week.days.map((d, i) => (
          <div key={d.iso} className="week-grid-cell" data-cal-day={d.iso}>
            {(byDay[i] ?? [])
              .filter((e) => e.allDay || dayIdx(e.end) > dayIdx(e.start))
              .map((e) => (
                <EventChip key={e.key} e={e} />
              ))}
          </div>
        ))}
      </div>
      <div ref={scrollRef} className="week-grid-scroll scroll-area" role="grid" aria-label={m.calendar.week} onKeyDown={onKey}>
        {Array.from({ length: HOURS }, (_, h) => (
          <div key={h} className="week-grid-row" role="row">
            <span className="week-grid-hour" aria-hidden="true">
              {fmt.time(new Date(2000, 0, 1, h))}
            </span>
            {week.days.map((d, i) => {
              const evs = (byDay[i] ?? []).filter((e) => !e.allDay && dayIdx(e.end) <= dayIdx(e.start) && e.start.getHours() === h && dayIdx(e.start) === dayIdx(d.date));
              const isActive = active.day === i && active.hour === h;
              return (
                <div
                  key={d.iso}
                  role="gridcell"
                  tabIndex={isActive ? 0 : -1}
                  data-cal-slot={`${d.iso}|${h}`}
                  data-slot-pos={`${i}-${h}`}
                  className={`week-grid-cell week-grid-slot ${d.today ? 'is-today' : ''}`}
                  aria-label={m.areas.views.calendar.slotLabel({ day: cap(fmt.day(d.date)), time: fmt.time(new Date(2000, 0, 1, h)), n: evs.length })}
                  onFocus={() => setActive({ day: i, hour: h })}
                >
                  {evs.map((e) => (
                    <EventChip key={e.key} e={e} showTime />
                  ))}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** px of an hour row (from the CSS variable, for the first scroll) */
function hourHeight(): number {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--week-hour-h');
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return (parseFloat(v) || 2.75) * rem;
  } catch {
    return 44;
  }
}

function EventChip({ e, showTime }: { e: AgendaEvent; showTime?: boolean }) {
  const { fmt } = useI18n();
  const shown = useShown();
  return (
    <button type="button" className={`ev-chip ev-chip-btn ${evClass(e, shown)}`} style={laneColor(e)} data-event-key={e.key} disabled={!e.node} onClick={() => shown.onOpen(e)}>
      {showTime && <b>{fmt.time(e.start)}</b>} {e.label}
    </button>
  );
}

function EventList({ events, compact }: { events: AgendaEvent[]; compact?: boolean }) {
  const { m, fmt } = useI18n();
  const shown = useShown();
  if (!events.length) return <p className="agenda-none">{m.calendar.noEvents}</p>;
  return (
    <ul className="event-list">
      {events.map((e) => {
        const c = shown.data.category.get(e.key) ?? null;
        const decide = isDecisionKey(e.key);
        return (
          <li key={e.key} style={laneColor(e)}>
            <button type="button" className={`event-row ${evClass(e, shown)}`} disabled={!e.node} data-event-key={e.key} onClick={() => shown.onOpen(e)}>
              <span className="event-dot" aria-hidden="true" />
              <span className="event-main">
                <span className="event-title">
                  {decide && <Icon name="callSplit" />} {e.label}
                </span>
                <span className="event-sub">
                  {decide ? m.areas.views.calendar.decision : m.calendar.kinds[e.kind]}
                  {e.allDay ? (compact ? '' : ` · ${m.calendar.allDay}`) : ` · ${fmt.time(e.start)}`}
                  {dayIdx(e.end) > dayIdx(e.start) ? ` · ${fmt.date(e.start)} – ${fmt.date(e.end)}` : ''}
                  {c && !decide ? ` · ${m.areas.core.categories[c]}` : ''}
                  {e.key.includes('@') ? ` · ${m.areas.views.calendar.occurrence}` : ''}
                  {e.impossible ? ` · ${m.status.impossible}` : e.risky ? ` · ${m.status.risk}` : shown.data.highlighted.has(e.key) ? ` · ${m.status.upcoming}` : ''}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function DayList({ days }: { days: ReturnType<typeof agendaDays> }) {
  const { m, fmt } = useI18n();
  if (!days.length) return null;
  return (
    <div className="day-list">
      {days.map((d) => (
        <section key={d.iso} aria-label={cap(fmt.day(d.date))}>
          <h3 className={d.today ? 'calendar' : ''}>
            {cap(fmt.day(d.date))}
            {d.today && <span className="tag">{m.calendar.today}</span>}
          </h3>
          <EventList events={d.events} />
        </section>
      ))}
    </div>
  );
}

/* ───────────── Phones ───────────── */

function PhoneAgenda({ plan, ev, weekStart, place, change, onCreate }: PartProps) {
  const { m, fmt } = useI18n();
  const shown = useShown();
  const { keep, filters, data, readOnly, simple } = shown;
  const cell = useCellMenu();
  const day = fromIso(place.picked);
  const setDay = (d: Date) => change({ picked: toISODate(d), cursor: d });
  const touch = useRef<number | null>(null);
  const week = useMemo(() => agendaWeek(day, data.entries, plan, ev, weekStart, keep), [day, data, plan, ev, weekStart, keep]);
  const iso = toISODate(day);
  const today = eventsOfDay(week, iso);
  const next = useMemo(() => agendaDays(addDays(day, 1), CALENDAR_UI.phoneListDays, data.entries, plan, ev, keep), [day, data, plan, ev, keep]);
  const move = (weeks: number) => setDay(addDays(day, weeks * DAYS_PER_WEEK));
  const listRef = useRestoredScroll('phone');
  const v = m.areas.views.calendar;
  return (
    <div className="agenda-phone">
      <div
        className="week-strip glass-strong"
        onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
        onTouchEnd={(e) => {
          const start = touch.current;
          const end = e.changedTouches[0]?.clientX;
          touch.current = null;
          if (start !== null && end !== undefined && Math.abs(end - start) > CALENDAR_UI.swipePx) move(end < start ? 1 : -1);
        }}
      >
        <div className="week-strip-head">
          <IconButton icon="chevronLeft" label={m.calendar.prevWeek} onClick={() => move(-1)} />
          <h2 aria-live="polite">{monthName(day.getFullYear(), day.getMonth())}</h2>
          <IconButton icon="chevronRight" label={m.calendar.nextWeek} onClick={() => move(1)} />
          <IconButton icon="myLocation" label={m.calendar.today} onClick={() => setDay(startOfDay(ev.now))} />
          <CalendarFilterMenu {...filters} />
        </div>
        <div className="week-strip-tools">
          <JumpControl view="phone" cursor={day} onJump={setDay} />
          {!simple && <SummaryToggle value={place.summary} onChange={(s) => change({ summary: s })} compact />}
          {!readOnly && <IconButton icon="add" label={v.createOn({ date: cap(fmt.day(day)) })} onClick={() => onCreate(proposeDay(iso) as SlotProposal)} />}
        </div>
        <div className="week-days" role="listbox" aria-label={m.calendar.week} {...cell}>
          {week.days.map((d, i) => {
            const n = eventsOfDay(week, d.iso);
            return (
              <button
                key={d.iso}
                type="button"
                role="option"
                data-cal-day={d.iso}
                aria-selected={d.iso === iso}
                aria-label={m.calendar.dayLabel({ date: d.iso, n: n.length })}
                className={`week-day ${d.iso === iso ? 'picked' : ''} ${d.today ? 'calendar' : ''}`}
                onClick={() => setDay(d.date)}
              >
                <span className="wd-name">{fmt.weekdays(weekStart, 'narrow')[i]}</span>
                <span className="wd-num">{d.date.getDate()}</span>
                <span className="wd-dots" aria-hidden="true">
                  {n.slice(0, 3).map((e) => (
                    <span key={e.key} className={categoryClass(data.category.get(e.key) ?? null)} style={laneColor(e)} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div ref={listRef} className="agenda-scroll scroll-area">
        <AllHidden />
        <UndatedDecisions plan={plan} />
        <section aria-label={cap(fmt.day(day))} data-cal-day={iso} {...cell}>
          <h3 className="phone-day-title">{cap(fmt.day(day))}</h3>
          <EventList events={today} />
        </section>
        <h3 className="phone-day-title muted">{m.calendar.upcomingDays({ n: CALENDAR_UI.phoneListDays })}</h3>
        {next.length ? <DayList days={next} /> : <p className="agenda-none">{v.emptyRange}</p>}
      </div>
    </div>
  );
}
