import { EVENT_CATEGORIES, type EventCategory } from '@plan/config';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../i18n/index.ts';
import { categoryClass, toggleCategory } from '../../lib/categories.ts';
import { CategorySwatch } from '../ui/CategoryChip.tsx';
import { Icon } from '../ui/Icon.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';

/**
 * Visibility filters of the calendar: one switch per category of core's single classification (the
 * same eight categories, names and colours as the board, the Steps panel and the legend: owner's
 * request «Aplicar los mismos criterios en todas las vistas»). They only hide or show: the plan and its
 * progress never change. Large screens: small switches next to the calendar. Phones: one compact
 * button (with a dot while something is hidden) that opens the list of switches.
 */

export interface FilterProps {
  hidden: readonly EventCategory[];
  onChange: (hidden: EventCategory[]) => void;
  /** Events of each category in the interval shown */
  counts: Readonly<Partial<Record<EventCategory, number>>>;
}

/** Categories offered: those with events in view, and any hidden one (so it can be shown again) */
export const offeredCategories = (counts: FilterProps['counts'], hidden: readonly EventCategory[]): EventCategory[] => EVENT_CATEGORIES.filter((c) => (counts[c] ?? 0) > 0 || hidden.includes(c));

/** Large screens: a row of small switches */
export function CalendarFilterRow({ hidden, onChange, counts }: FilterProps) {
  const { m } = useI18n();
  const f = m.calendar.filters;
  const offered = offeredCategories(counts, hidden);
  if (!offered.length) return null;
  return (
    <div className="cal-filters">
      <span className="cal-filters-label" id="cal-filters-label">
        <Icon name="filter" />
        {f.show}
      </span>
      <ScrollRow outerClassName="flex-1" className="chip-row scroll-x" role="group" aria-labelledby="cal-filters-label">
        {offered.map((c) => {
          const on = !hidden.includes(c);
          return (
            <button key={c} type="button" className={`chip chip-sm cal-filter cat-filter ${categoryClass(c)}`} aria-pressed={on} onClick={() => onChange(toggleCategory(hidden, c))} title={m.areas.views.categoryHints[c]}>
              <CategorySwatch category={c} />
              {m.areas.core.categories[c]}
              <span className="chip-count" aria-label={m.common.count({ n: counts[c] ?? 0 })}>
                {m.common.count({ n: counts[c] ?? 0 })}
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
  const offered = offeredCategories(counts, hidden);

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
            {offered.length === 0 && <p className="muted small">{m.calendar.noEvents}</p>}
            <ul className="cal-filter-list">
              {offered.map((c) => {
                const on = !hidden.includes(c);
                return (
                  <li key={c}>
                    <label className={`cal-filter-option ${categoryClass(c)}`}>
                      <input type="checkbox" role="switch" checked={on} onChange={() => onChange(toggleCategory(hidden, c))} />
                      <CategorySwatch category={c} />
                      <span className="cal-filter-text">
                        <span className="cal-filter-name">
                          {m.areas.core.categories[c]} <span className="chip-count">{m.common.count({ n: counts[c] ?? 0 })}</span>
                        </span>
                        <span className="cal-filter-hint">{m.areas.views.categoryHints[c]}</span>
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
