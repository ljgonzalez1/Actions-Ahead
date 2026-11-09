import { CALENDAR_GROUPS, type CalendarGroup } from '@plan/config';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';

/**
 * Visibility filters of the calendar: one switch per group of events (pending, in progress,
 * overdue, done, blocked for good, cancelled, failed). They only hide or show: the plan and its
 * progress never change. Large screens: small switches next to the calendar. Phones: one compact
 * button (with a dot while something is hidden) that opens the list of switches.
 */

export interface FilterProps {
  hidden: readonly CalendarGroup[];
  onChange: (hidden: CalendarGroup[]) => void;
  /** Events of each group (the switch of «in progress» is offered only when there are some) */
  counts: Readonly<Partial<Record<CalendarGroup, number>>>;
}

/** Groups offered: «in progress» only while something is in progress (or it is hidden) */
const offered = (counts: FilterProps['counts'], hidden: readonly CalendarGroup[]): CalendarGroup[] => CALENDAR_GROUPS.filter((g) => g !== 'active' || (counts.active ?? 0) > 0 || hidden.includes('active'));

const toggleIn = (hidden: readonly CalendarGroup[], g: CalendarGroup): CalendarGroup[] => {
  const next = new Set(hidden);
  if (next.has(g)) next.delete(g);
  else next.add(g);
  return CALENDAR_GROUPS.filter((x) => next.has(x));
};

/** Large screens: a row of small switches */
export function CalendarFilterRow({ hidden, onChange, counts }: FilterProps) {
  const { m } = useI18n();
  const f = m.calendar.filters;
  return (
    <div className="cal-filters">
      <span className="cal-filters-label" id="cal-filters-label">
        <Icon name="filter" />
        {f.show}
      </span>
      <ScrollRow outerClassName="flex-1" className="chip-row scroll-x" role="group" aria-labelledby="cal-filters-label">
        {offered(counts, hidden).map((g) => {
          const on = !hidden.includes(g);
          return (
            <button key={g} type="button" className={`chip chip-sm cal-filter cal-filter-${g}`} aria-pressed={on} onClick={() => onChange(toggleIn(hidden, g))} title={f.hints[g]}>
              <span className="cal-filter-swatch" aria-hidden="true" />
              {f.groups[g]}
              <span className="chip-count" aria-label={m.common.count({ n: counts[g] ?? 0 })}>
                {m.common.count({ n: counts[g] ?? 0 })}
              </span>
            </button>
          );
        })}
      </ScrollRow>
      {hidden.length > 0 && (
        <button type="button" className="btn btn-text btn-sm" onClick={() => onChange([])}>
          <Icon name="visibility" />
          {f.showAll}
        </button>
      )}
    </div>
  );
}

/** Phones: one button that opens the switches (they never take the screen for good) */
export function CalendarFilterMenu({ hidden, onChange, counts }: FilterProps) {
  const { m } = useI18n();
  const f = m.calendar.filters;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const id = useId();
  const active = hidden.length > 0;

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (panel.current?.contains(t) || button.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus({ preventScroll: true });
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`icon-btn cal-filter-btn ${active ? 'is-active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={active ? f.buttonActive({ n: hidden.length }) : f.button}
        title={active ? f.buttonActive({ n: hidden.length }) : f.button}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="filter" />
        {active && <span className="cal-filter-dot" aria-hidden="true" />}
      </button>
      {open &&
        createPortal(
          <div ref={panel} id={id} role="dialog" aria-label={f.title} className="cal-filter-panel pop-in" style={pos ? { top: pos.top, right: pos.right } : { visibility: 'hidden' }}>
            <p className="cal-filter-title">{f.title}</p>
            <ul className="cal-filter-list">
              {offered(counts, hidden).map((g) => {
                const on = !hidden.includes(g);
                return (
                  <li key={g}>
                    <label className={`cal-filter-option cal-filter-${g}`}>
                      <input type="checkbox" role="switch" checked={on} onChange={() => onChange(toggleIn(hidden, g))} />
                      <span className="cal-filter-swatch" aria-hidden="true" />
                      <span className="cal-filter-text">
                        <span className="cal-filter-name">
                          {f.groups[g]} <span className="chip-count">{m.common.count({ n: counts[g] ?? 0 })}</span>
                        </span>
                        <span className="cal-filter-hint">{f.hints[g]}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="cal-filter-actions">
              <button type="button" className="btn btn-text" disabled={!active} onClick={() => onChange([])}>
                <Icon name="visibility" />
                {f.showAll}
              </button>
              <button type="button" className="btn btn-tonal" onClick={close}>
                {m.common.done}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
