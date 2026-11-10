import { parseLocal } from '@plan/core';

export const CALENDAR_HOURS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);

/** The right-click or long-press slot keeps its selected civil day and hour. */
export function readAgendaSlot(element: Pick<Element, 'closest'>): { date: string; time: string } | null {
  const date = element.closest('[data-agenda-date]')?.getAttribute('data-agenda-date');
  const time = element.closest('[data-agenda-time]')?.getAttribute('data-agenda-time') ?? '';
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !parseLocal(date, 'UTC')) return null;
  if (time && !CALENDAR_HOURS.includes(time)) return null;
  return { date, time };
}
