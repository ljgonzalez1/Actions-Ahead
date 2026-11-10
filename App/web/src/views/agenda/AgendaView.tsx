import { v8Messages } from '@plan/i18n';
import { Menu } from '../ui/Menu.tsx';
import { eventLabels } from '../../i18n/v8.ts';
import { CALENDAR_UI, DAY_MS, type CalendarGroup } from '@plan/config';
import { addDays, agendaDays, agendaEvents, agendaMonth, agendaWeek, buildTimeline, startOfDay, startOfWeek, summarizeAgenda, toISODate, wallAt, type AgendaEvent, type AgendaWeek, type CompiledPlan, type EventFilter, type Evaluation } from '@plan/core';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { setPrefs } from '../../app/account.ts';
import { inOpenTab, useOutsideTab } from '../../app/plan.ts';
import { getState, useStore } from '../../app/store.ts';
import type { CalendarMode } from '../../app/types.ts';
import { openDialog, openNode, rememberScroll, scrollOf } from '../../app/ui.ts';
import { localeInfo, useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { cap, monthName } from '../../lib/format.ts';
import { Segmented } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { CalendarFilterMenu, CalendarFilterRow, type FilterProps } from './CalendarFilters.tsx';

/**
 * Calendar of the plan. Large screens: month grid (ranges as bars), week columns or a list.
 * Phones: a week strip (swipe to change the week) and the list of the chosen day and the next
 * days — no tiny month grid.
 */

const DAYS_PER_WEEK = 7;
/** Days shown before today in the list mode */
const LIST_BEFORE_DAYS = 7;
const dayIdx = (d: Date): number => Math.round(startOfDay(d).getTime() / DAY_MS);
const fromIso = (iso: string): Date => {
  const [y, mo, d] = iso.split('-').map(Number);
  return new Date(y ?? 1970, (mo ?? 1) - 1, d ?? 1);
};

function evClass(e: AgendaEvent): string {
  return [
    e.kind === 'expected' ? 'ev-expected' : '',
    e.kind === 'horizon' ? 'ev-context' : '',
    e.status === 'done' ? 'ev-done' : '',
    e.status === 'failed' ? 'ev-failed' : '',
    e.status === 'excluded' || e.status === 'cancelled' ? 'ev-excluded' : '',
    e.upcoming && e.status !== 'done' ? 'ev-upcoming' : '',
    e.risky ? 'ev-risky' : '',
    e.impossible ? 'ev-impossible' : '',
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

/** What the calendar shows: the visibility filters and the events they keep */
interface Shown {
  keep: EventFilter;
  filters: FilterProps;
  /** Every event is hidden by the filters */
  allHidden: boolean;
}
const ShownContext = createContext<Shown | null>(null);
const useShown = (): Shown => {
  const v = useContext(ShownContext);
  if (!v) throw new Error('AgendaView: no filters');
  return v;
};

export interface AgendaFilters {
  hidden: CalendarGroup[];
  set: (hidden: CalendarGroup[]) => void;
}

const SCROLL_REGIONS = '.agenda-scroll,.agenda-month,.agenda-day-panel,.week-cols';
const TOUCH_MENU_MS = 520;
const TOUCH_TOLERANCE_PX = 8;

interface AgendaTarget { date: string; time?: string; x: number; y: number }

function getAgendaTarget(element: EventTarget | null, x: number, y: number): AgendaTarget | null {
  if (!(element instanceof Element) || element.closest('.event-row,input,select,form')) return null;
  const slot = element.closest<HTMLElement>('[data-agenda-time]');
  const date = element.closest<HTMLElement>('[data-agenda-date]')?.dataset.agendaDate;
  return date ? { date, time: slot?.dataset.agendaTime, x, y } : null;
}

function createEvent(date: string, time?: string): void {
  const s = getState();
  const lanes = s.data?.plan.lanes.filter((lane) => !lane.synthetic && !lane.archived && (!s.prefs.tab || s.lineTabs[lane.uid]?.includes(s.prefs.tab))) ?? [];
  const zone = s.data?.plan.timezone;
  if (zone && time) {
    const local = new Date(`${date}T${time}`);
    const wall = wallAt(local, zone).toISOString();
    date = wall.slice(0, 10);
    time = wall.slice(11, 16);
  }
  openDialog({ kind: 'wizard', mode: 'step', line: lanes.length === 1 ? (lanes[0]?.uid ?? null) : null, date, time });
}

function useCalendarCursor(plan: CompiledPlan, today: Date, part: string) {
  const uid = useStore((s) => s.session?.uid ?? '');
  const key = `ap:agenda:${uid}:${plan.uid}:${part}`;
  const [value, setValue] = useState(() => {
    if (!uid) return startOfDay(today);
    try {
      const raw = localStorage.getItem(key) ?? '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return fromIso(raw);
    } catch { /* Storage is optional. */ }
    return startOfDay(today);
  });
  function set(next: Date | ((before: Date) => Date)) {
    setValue((before) => {
      const date = typeof next === 'function' ? next(before) : next;
      if (uid) {
        try { localStorage.setItem(key, toISODate(date)); } catch { /* Storage is optional. */ }
      }
      return date;
    });
  }
  return [value, set] as const;
}

/**
 * The calendar. `filters`: hidden groups and how to change them (the account keeps them; a shared
 * view keeps its own). `outside`: lines not shown (the open tab: APP_FILTRAR).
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
  const labels = v8Messages(locale).schedule;
  const account = useStore((s) => s.session?.uid ?? '');
  const scope = `${account}:${plan.uid}`;
  const [menu, setMenu] = useState<AgendaTarget | null>(null);
  const press = useRef<{ id: number; target: AgendaTarget; timer: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [confirmed, setConfirmed] = useState(() => {
    try { return !!account && localStorage.getItem(`ap:agenda-summary:${scope}`) === 'true'; }
    catch { return false; }
  });
  const clearPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => clearPress, []);
  const readOnly = useStore((s) => !!s.share);
  const prefMode = useStore((s) => s.prefs.calendarMode);
  // The simpler calendar of a shared link: the dates in order, day by day (APP_LECTURA)
  const mode: CalendarMode = simple ? 'list' : prefMode;
  const prefsHidden = useStore((s) => s.prefs.calendarHide);
  const busy = useStore((s) => s.busy);
  const tabOutside = useOutsideTab();
  const outside = outsideProp === undefined ? tabOutside : outsideProp;
  const hidden = filters?.hidden ?? prefsHidden;
  const setHidden = filters?.set ?? ((h: CalendarGroup[]) => setPrefs({ calendarHide: h }));
  const weekStart = localeInfo(locale).weekStart;
  const scrollKey = `agenda:${scope}:${compact ? 'compact' : mode}`;
  useLayoutEffect(() => {
    for (const region of root.current?.querySelectorAll<HTMLElement>(SCROLL_REGIONS) ?? []) {
      region.scrollTop = scrollOf(`${scrollKey}:${region.className}`);
    }
  }, [scrollKey]);
  const { entries, undated } = useMemo(() => {
    const inTab = (key: string) => inOpenTab(plan.nodes[key], outside);
    const summary = confirmed ? summarizeAgenda(plan, ev, inTab) : null;
    const included = buildTimeline(plan, ev).filter((entry) => entry.node ? inTab(entry.node) && (!summary || summary.visible.has(entry.node)) : !summary);
    if (!summary) return { entries: included, undated: [] };
    const labelOf = (id: string) => {
      const destination = summary.decisions.get(id);
      return destination ? `${labels.decideFor} ${plan.nodes[destination]?.title ?? destination}` : plan.nodes[id]?.title ?? id;
    };
    const dated = new Set(included.flatMap((entry) => entry.node ?? []));
    const undated = [...new Set([...summary.decisions.keys(), ...summary.decisions.values()])]
      .filter((id) => !dated.has(id))
      .map((id) => ({ id, label: labelOf(id) }));
    return {
      entries: included.map((entry) => entry.node && summary.decisions.has(entry.node) ? { ...entry, label: labelOf(entry.node) } : entry),
      undated,
    };
  }, [plan, ev, outside, confirmed, labels.decideFor]);

  const shown = useMemo((): Shown => {
    // A step whose change is still being confirmed is not «failed» until the result is known
    const groupOf = (e: AgendaEvent): CalendarGroup | null => (e.group === 'failed' && e.node && busy[plan.nodes[e.node]?.uid ?? ''] ? 'overdue' : e.group);
    const counts: Partial<Record<CalendarGroup, number>> = {};
    let visible = 0;
    const hide = new Set(hidden);
    for (const e of agendaEvents(entries, plan, ev)) {
      const g = groupOf(e);
      if (g) counts[g] = (counts[g] ?? 0) + 1;
      if (!g || !hide.has(g)) visible++;
    }
    return {
      keep: (e) => {
        const g = groupOf(e);
        return !g || !hide.has(g);
      },
      filters: { hidden, onChange: setHidden, counts },
      allHidden: visible === 0 && entries.length > 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setHidden is stable in what it does
  }, [entries, plan, ev, hidden, busy]);

  return (
    <ShownContext.Provider value={shown}>
      <div ref={root} className={`agenda ${compact ? 'agenda-compact' : ''}`} style={{ paddingRight: right }}
        onScrollCapture={(event) => {
          const region = event.target;
          if (account && region instanceof HTMLElement && region.matches(SCROLL_REGIONS)) rememberScroll(`${scrollKey}:${region.className}`, region.scrollTop);
        }}
        onContextMenu={(event) => {
          if (readOnly) return;
          const target = getAgendaTarget(event.target, event.clientX, event.clientY);
          if (!target) return;
          event.preventDefault();
          clearPress();
          setMenu(target);
        }}
        onPointerDown={(event) => {
          if (press.current) { clearPress(); return; }
          if (readOnly || event.pointerType !== 'touch' || !event.isPrimary) return;
          const target = getAgendaTarget(event.target, event.clientX, event.clientY);
          if (!target) return;
          const timer = window.setTimeout(() => { press.current = null; setMenu(target); }, TOUCH_MENU_MS);
          press.current = { id: event.pointerId, target, timer };
        }}
        onPointerMove={(event) => {
          const hold = press.current;
          if (hold && hold.id === event.pointerId &&
            Math.hypot(event.clientX - hold.target.x, event.clientY - hold.target.y) > TOUCH_TOLERANCE_PX) clearPress();
        }}
        onPointerUp={clearPress} onPointerCancel={clearPress} onPointerLeave={clearPress}>
        {!readOnly && <div className="agenda-filter-row">
          <Segmented label={m.calendar.title} value={confirmed ? 'summary' : 'full'}
            options={[{ value: 'full', label: labels.full, icon: 'calendarMonth' }, { value: 'summary', label: labels.summary, icon: 'list' }]}
            onChange={(value) => {
              setConfirmed(value === 'summary');
              try { if (account) localStorage.setItem(`ap:agenda-summary:${scope}`, String(value === 'summary')); } catch { /* Storage is optional. */ }
            }} />
        </div>}
        {undated.length > 0 && <details className="agenda-undated">
          <summary>{labels.undated} ({undated.length})</summary>
          <ul>{undated.map((item) => <li key={item.id}><button type="button" className="link-btn"
            onClick={() => openNode(item.id, { sheet: true })}>{item.label}</button></li>)}</ul>
        </details>}
        {compact ? (
          <PhoneAgenda plan={plan} ev={ev} entries={entries} weekStart={weekStart} />
        ) : (
          <DesktopAgenda plan={plan} ev={ev} entries={entries} weekStart={weekStart} mode={mode} simple={simple} />
        )}
        {menu && <Menu anchor={menu} label={labels.newEvent} items={[{ icon: 'add', label: labels.newEvent, onSelect: () => createEvent(menu.date, menu.time) }]} onClose={() => setMenu(null)} />}
      </div>
    </ShownContext.Provider>
  );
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

type Entries = ReturnType<typeof buildTimeline>;

/* ───────────── Large screens ───────────── */

function DesktopAgenda({ plan, ev, entries, weekStart, mode, simple }: { plan: CompiledPlan; ev: Evaluation; entries: Entries; weekStart: number; mode: CalendarMode; simple: boolean }) {
  const { m, fmt, locale } = useI18n();
  const { keep, filters } = useShown();
  const [cursor, setCursor] = useCalendarCursor(plan, ev.now, 'desktop');
  const [selected, setSelected] = useCalendarCursor(plan, cursor, 'selected');
  const picked = toISODate(selected);
  const setPicked = (iso: string) => setSelected(fromIso(iso));
  const step = (dir: -1 | 1) => {
    const date = mode === 'month' ? new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1) :
      addDays(cursor, dir * (mode === 'week' ? DAYS_PER_WEEK : CALENDAR_UI.listDays));
    setCursor(date);
    setSelected(date);
  };
  const title = mode === 'month' ? monthName(cursor.getFullYear(), cursor.getMonth()) : mode === 'week' ? weekTitle(startOfWeek(cursor, weekStart), fmt.date) : cap(fmt.month(cursor.getFullYear(), cursor.getMonth()));
  const labels = {
    prev: mode === 'month' ? m.calendar.prevMonth : m.calendar.prevWeek,
    next: mode === 'month' ? m.calendar.nextMonth : m.calendar.nextWeek,
  };
  return (
    <div className="agenda-desk">
      <div className="agenda-bar">
        <IconButton icon="chevronLeft" label={labels.prev} onClick={() => step(-1)} />
        <IconButton icon="chevronRight" label={labels.next} onClick={() => step(1)} />
        <h2 className="agenda-title" aria-live="polite">
          {title}
        </h2>
        <button
          type="button"
          className="btn btn-tonal btn-sm"
          onClick={() => {
            setCursor(startOfDay(ev.now));
            setPicked(toISODate(ev.now));
          }}
        >
          <Icon name="myLocation" />
          {m.calendar.today}
        </button>
        <input type="date" aria-label={m.calendar.title} value={picked} onChange={(event) => {
          if (!event.target.value) return;
          setPicked(event.target.value);
          setCursor(fromIso(event.target.value));
        }} />
        {!simple && <IconButton icon="add" label={v8Messages(locale).schedule.newEvent} onClick={() => createEvent(picked)} />}
        {!simple && (
          <Segmented
            label={m.calendar.title}
            value={mode}
            onChange={(v) => setPrefs({ calendarMode: v })}
            options={[
              {
                value: 'month',
                label: m.calendar.month,
                icon: 'calendarMonth',
              },
              { value: 'week', label: m.calendar.week, icon: 'calendarWeek' },
              { value: 'list', label: m.calendar.list, icon: 'list' },
            ]}
          />
        )}
      </div>
      <CalendarFilterRow {...filters} />
      <AllHidden />
      {mode === 'month' ? (
        <MonthGrid plan={plan} ev={ev} entries={entries} weekStart={weekStart} cursor={cursor} picked={picked} onPick={setPicked} />
      ) : mode === 'week' ? (
        <WeekColumns plan={plan} ev={ev} entries={entries} weekStart={weekStart} cursor={cursor} />
      ) : (
        <div className="agenda-scroll scroll-area">
          <DayList days={agendaDays(addDays(cursor, -LIST_BEFORE_DAYS), CALENDAR_UI.listDays, entries, plan, ev, keep)} />
        </div>
      )}
    </div>
  );
}

function weekTitle(first: Date, date: (d: Date) => string): string {
  return `${date(first)} – ${date(addDays(first, DAYS_PER_WEEK - 1))}`;
}

/** Height of a range bar in the month grid (px) and the room for the day number */
const BAR_H = 20;
const BAR_GAP = 2;
const DAY_NUMBER_H = 34;

function MonthGrid({ plan, ev, entries, weekStart, cursor, picked, onPick }: { plan: CompiledPlan; ev: Evaluation; entries: Entries; weekStart: number; cursor: Date; picked: string; onPick: (iso: string) => void }) {
  const { m, fmt } = useI18n();
  const { keep } = useShown();
  const month = useMemo(() => agendaMonth(cursor.getFullYear(), cursor.getMonth(), entries, plan, ev, weekStart, keep), [cursor, entries, plan, ev, weekStart, keep]);
  const week = month.weeks.find((w) => w.days.some((d) => d.iso === picked)) ?? month.weeks[0];
  const dayEvents = week ? eventsOfDay(week, picked) : [];
  const shown = CALENDAR_UI.monthCellEvents;
  return (
    <div className="agenda-month">
      <div className="month-grid" role="grid" aria-label={monthName(cursor.getFullYear(), cursor.getMonth())}>
        <div className="month-head" role="row">
          {fmt.weekdays(weekStart).map((d, i) => (
            <div key={i} role="columnheader">
              {d}
            </div>
          ))}
        </div>
        {month.weeks.map((w, wi) => (
          <div
            key={wi}
            className="month-week"
            role="row"
            style={{
              minHeight: `calc(5.5rem + ${w.barRows * (BAR_H + BAR_GAP)}px)`,
            }}
          >
            {w.days.map((d) => (
              <button
                key={d.iso}
                type="button"
                data-agenda-date={d.iso}
                role="gridcell"
                aria-selected={picked === d.iso}
                aria-label={m.calendar.dayLabel({
                  date: d.iso,
                  n: eventsOfDay(w, d.iso).length,
                })}
                className={`month-day ${d.inMonth ? '' : 'out'} ${picked === d.iso ? 'picked' : ''}`}
                onClick={() => onPick(d.iso)}
              >
                <span className={`day-number ${d.today ? 'calendar' : ''}`}>{d.date.getDate()}</span>
                <span style={{ height: w.barRows * (BAR_H + BAR_GAP) }} aria-hidden="true" />
                <span className="day-events">
                  {d.events.slice(0, shown).map((e) => (
                    <span key={e.key} className={`ev-chip ${evClass(e)}`} style={laneColor(e)}>
                      {!e.allDay && <b>{fmt.time(e.start)}</b>} {e.label}
                    </span>
                  ))}
                  {d.events.length > shown && <span className="ev-more">{m.calendar.more({ n: d.events.length - shown })}</span>}
                </span>
              </button>
            ))}
            {w.bars.map((b, i) => (
              <span
                key={`${b.event.key}-${i}`}
                className={`ev-bar ${evClass(b.event)} ${b.continuesBefore ? 'cont-before' : ''} ${b.continuesAfter ? 'cont-after' : ''}`}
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

function WeekColumns({ plan, ev, entries, weekStart, cursor }: { plan: CompiledPlan; ev: Evaluation; entries: Entries; weekStart: number; cursor: Date }) {
  const { m, fmt, locale } = useI18n();
  const readOnly = useStore((s) => !!s.share);
  const { keep } = useShown();
  const week = useMemo(() => agendaWeek(cursor, entries, plan, ev, weekStart, keep), [cursor, entries, plan, ev, weekStart, keep]);
  return (
    <div className="week-cols scroll-area">
      {week.days.map((day) => {
        const events = eventsOfDay(week, day.iso);
        const hourly: AgendaEvent[][] = Array.from({ length: 24 }, () => []);
        for (const event of events) if (!event.allDay) {
          const hour = dayIdx(event.start) < dayIdx(day.date) ? 0 : event.start.getHours();
          hourly[hour]?.push(event);
        }
        return <section key={day.iso} data-agenda-date={day.iso} tabIndex={0} className={`week-col ${day.today ? 'calendar' : ''}`} aria-label={cap(fmt.day(day.date))}>
          <h3>
            <span>{fmt.weekdays(day.date.getDay(), 'short')[0]}</span>
            <span className={`day-number ${day.today ? 'calendar' : ''}`}>{day.date.getDate()}</span>
          </h3>
          <div className="calendar-all-day">
            <span className="small muted">{m.calendar.allDay}</span>
            <EventList events={events.filter((event) => event.allDay)} compact />
          </div>
          {!readOnly && <form className="row-wrap calendar-slot-create" onSubmit={(event) => {
            event.preventDefault();
            const time = new FormData(event.currentTarget).get('time');
            if (typeof time === 'string' && time) createEvent(day.iso, time);
          }}>
            <input aria-label={m.wizard.time} type="time" name="time" required defaultValue="09:00" />
            <IconButton icon="add" type="submit" label={v8Messages(locale).schedule.newEvent} />
          </form>}
          {hourly.map((atHour, hour) => {
            const at = new Date(day.date);
            at.setHours(hour, 0, 0, 0);
            const time = at.getHours() === hour ? `${String(hour).padStart(2, '0')}:00` : undefined;
            return <div className="calendar-hour" key={hour} data-agenda-time={time}>
              <span className="calendar-hour-label small muted">{time ? fmt.time(at) : '–'}</span>
              {atHour.length > 0 && <EventList events={atHour} compact />}
            </div>;
          })}
        </section>;
      })}
    </div>
  );
}

function EventList({ events, compact }: { events: AgendaEvent[]; compact?: boolean }) {
  const { m, fmt, locale } = useI18n();
  if (!events.length) return <p className="agenda-none">{m.calendar.noEvents}</p>;
  return (
    <ul className="event-list">
      {events.map((e) => (
        <li key={e.key} style={laneColor(e)}>
          <button type="button" className={`event-row ${evClass(e)}`} data-agenda-node={e.node ?? undefined} disabled={!e.node} onClick={() => e.node && openNode(e.node, { sheet: true })}>
            <span className="event-dot" aria-hidden="true" />
            <span className="event-main">
              <span className="event-title">{e.label}</span>
              <span className="event-sub">
                {e.eventStatus ? eventLabels(locale)[e.eventStatus] : m.calendar.kinds[e.kind]}
                {e.allDay ? (compact ? '' : ` · ${m.calendar.allDay}`) : ` · ${fmt.time(e.start)}`}
                {dayIdx(e.end) > dayIdx(e.start) ? ` · ${fmt.date(e.start)} – ${fmt.date(e.end)}` : ''}
                {e.impossible ? ` · ${m.status.impossible}` : e.risky ? ` · ${m.status.risk}` : e.upcoming && e.status !== 'done' ? ` · ${m.status.upcoming}` : ''}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function DayList({ days }: { days: ReturnType<typeof agendaDays> }) {
  const { m, fmt } = useI18n();
  if (!days.length) return <p className="agenda-none">{m.calendar.noEvents}</p>;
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

function PhoneAgenda({ plan, ev, entries, weekStart }: { plan: CompiledPlan; ev: Evaluation; entries: Entries; weekStart: number }) {
  const { m, fmt, locale } = useI18n();
  const { keep, filters } = useShown();
  const [day, setDay] = useCalendarCursor(plan, ev.now, 'phone');
  const readOnly = useStore((s) => !!s.share);
  const touch = useRef<number | null>(null);
  const week = useMemo(() => agendaWeek(day, entries, plan, ev, weekStart, keep), [day, entries, plan, ev, weekStart, keep]);
  const iso = toISODate(day);
  const today = eventsOfDay(week, iso);
  const next = useMemo(() => agendaDays(addDays(day, 1), CALENDAR_UI.phoneListDays, entries, plan, ev, keep), [day, entries, plan, ev, keep]);
  const move = (weeks: number) => setDay((d) => addDays(d, weeks * DAYS_PER_WEEK));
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
          {!readOnly && <IconButton icon="add" label={v8Messages(locale).schedule.newEvent} onClick={() => createEvent(iso)} />}
          <CalendarFilterMenu {...filters} />
        </div>
        <div className="week-days" role="listbox" aria-label={m.calendar.week}>
          {week.days.map((d, i) => {
            const n = eventsOfDay(week, d.iso);
            return (
              <button
                key={d.iso}
                type="button"
                role="option"
                data-agenda-date={d.iso}
                aria-selected={d.iso === iso}
                aria-label={m.calendar.dayLabel({ date: d.iso, n: n.length })}
                className={`week-day ${d.iso === iso ? 'picked' : ''} ${d.today ? 'calendar' : ''}`}
                onClick={() => setDay(d.date)}
              >
                <span className="wd-name">{fmt.weekdays(weekStart, 'narrow')[i]}</span>
                <span className="wd-num">{d.date.getDate()}</span>
                <span className="wd-dots" aria-hidden="true">
                  {n.slice(0, 3).map((e) => (
                    <span key={e.key} style={laneColor(e)} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="agenda-scroll scroll-area">
        <AllHidden />
        <section aria-label={cap(fmt.day(day))}>
          <h3 className="phone-day-title">{cap(fmt.day(day))}</h3>
          <EventList events={today} />
        </section>
        <h3 className="phone-day-title muted">{m.calendar.upcomingDays({ n: CALENDAR_UI.phoneListDays })}</h3>
        <DayList days={next} />
      </div>
    </div>
  );
}
