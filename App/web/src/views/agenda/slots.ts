/** Hourly slots exposed by the desktop week calendar (24-hour local clock). */
export const CALENDAR_HOURS: readonly string[] = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);

/**
 * Resolve the date and optionally the exact selected hour without using pointer coordinates.
 * Day-only cells intentionally produce an all-day draft.
 */
export function readAgendaSlot(target: Pick<Element, 'closest'>): { date: string; time: string } | null {
  const date = target.closest('[data-agenda-date]')?.getAttribute('data-agenda-date') ?? '';
  const time = target.closest('[data-agenda-time]')?.getAttribute('data-agenda-time') ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (time && !/^([01]\d|2[0-3]):00$/.test(time))) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  return { date, time };
}
