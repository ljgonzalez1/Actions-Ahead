import type { EventCategory } from '@plan/config';
import { startOfDay, toISODate } from '@plan/core';
import { getDevicePref, setDevicePref } from '../../app/device.ts';
import { sanitizeCategories } from '../../lib/categories.ts';
import { parseIsoDay, type CalendarView } from './calendarMath.ts';
import type { CalendarSummary } from './calendarData.ts';

/**
 * Where the calendar was (AP2_CALENDARIO_NODO: «al volver, conservar rango, filtros, mes y
 * desplazamiento»; section 4: «conservar el cursor de fecha por dispositivo»). The view, the day it
 * shows, the Completo/Resumido real toggle and the hidden categories are preferences of THIS device
 * (offline area's per-device record, key `calendar`: never another device's view). The picked day and
 * the scroll positions are kept while the page is open, so going to the diagram and back finds the
 * calendar exactly as it was.
 */

export interface CalendarPlace {
  view: CalendarView;
  /** The day the view is built around (local) */
  cursor: Date;
  /** The day picked in the month grid / the phone's strip («YYYY-MM-DD») */
  picked: string;
  summary: CalendarSummary;
  hidden: EventCategory[];
}

/** Scroll of each scrolling part of the calendar (by view), while the page is open */
const scrolls = new Map<string, number>();
let picked: string | null = null;
/** The last place of this page (also where no per-device record exists: a shared link, before a plan opens) */
let page: Partial<Omit<CalendarPlace, 'picked'>> = {};

export const rememberCalendarScroll = (key: string, top: number): void => void scrolls.set(key, top);
export const calendarScrollOf = (key: string): number | undefined => scrolls.get(key);

/** The place stored on this device; anything missing or invalid takes its default (today, month, Completo) */
export function readCalendarPlace(now: Date, fallbackView: CalendarView): CalendarPlace {
  const mem = getDevicePref('calendar');
  const cursor = page.cursor ?? (mem.cursor ? parseIsoDay(mem.cursor) : null) ?? startOfDay(now);
  return {
    view: page.view ?? mem.mode ?? fallbackView,
    cursor,
    picked: picked && parseIsoDay(picked) ? picked : toISODate(cursor),
    summary: page.summary ?? (mem.summary === 'real' ? 'real' : 'full'),
    hidden: page.hidden ?? sanitizeCategories(mem.hide),
  };
}

/** Saves what changed (the device preferences group and send it; offline it stays until the connection returns) */
export function saveCalendarPlace(patch: Partial<CalendarPlace>): void {
  if (patch.picked) picked = patch.picked;
  const { picked: _picked, ...rest } = patch;
  void _picked;
  page = { ...page, ...rest };
  const mem = getDevicePref('calendar');
  const next = { ...mem };
  if (patch.view) next.mode = patch.view;
  if (patch.cursor) next.cursor = toISODate(patch.cursor);
  if (patch.summary) next.summary = patch.summary;
  if (patch.hidden) next.hide = [...patch.hidden];
  if (JSON.stringify(next) !== JSON.stringify(mem)) setDevicePref('calendar', next);
}

/** Tests: forget what the page kept */
export function resetCalendarMemory(): void {
  scrolls.clear();
  picked = null;
  page = {};
}

/* ───────────── The occurrence chosen when an event opens its step (AP2_CALENDARIO_NODO) ───────────── */

let selectedOccurrence: { uid: string; key: string } | null = null;
const occurrenceListeners = new Set<() => void>();

/**
 * Integration point (sheet of a step, editor area): the occurrence of a series the calendar opened, so
 * the detail shows that date and that result. Cleared when another step is opened.
 */
export function setSelectedOccurrence(v: { uid: string; key: string } | null): void {
  selectedOccurrence = v;
  for (const l of occurrenceListeners) l();
}
export const getSelectedOccurrence = (uid: string): string | null => (selectedOccurrence?.uid === uid ? selectedOccurrence.key : null);
export function subscribeSelectedOccurrence(fn: () => void): () => void {
  occurrenceListeners.add(fn);
  return () => occurrenceListeners.delete(fn);
}
