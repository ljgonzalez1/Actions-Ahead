import { describe, expect, it } from 'vitest';
import { CALENDAR_HOURS, readAgendaSlot } from '../src/views/agenda/slots.ts';

/** A minimal DOM target with parent date and optional child time attributes. */
function cell(date: string | null, time: string | null = null): Pick<Element, 'closest'> {
  return {
    closest: (selector: string) => {
      const value = selector === '[data-agenda-date]' ? date : selector === '[data-agenda-time]' ? time : null;
      const attribute = selector === '[data-agenda-date]' ? 'data-agenda-date' : selector === '[data-agenda-time]' ? 'data-agenda-time' : null;
      return value === null ? null : ({ getAttribute: (name: string) => (name === attribute ? value : null) } as unknown as Element);
    },
  } as unknown as Pick<Element, 'closest'>;
}

describe('calendar creation context', () => {
  it('offers all twenty-four hours once, from midnight to 23:00', () => {
    expect(CALENDAR_HOURS).toHaveLength(24);
    expect(new Set(CALENDAR_HOURS).size).toBe(24);
    expect(CALENDAR_HOURS[0]).toBe('00:00');
    expect(CALENDAR_HOURS.at(-1)).toBe('23:00');
  });

  it('preserves the chosen future date and hour across a year boundary', () => {
    expect(readAgendaSlot(cell('2027-01-02', '17:00'))).toEqual({ date: '2027-01-02', time: '17:00' });
    expect(readAgendaSlot(cell('2026-12-31', '23:00'))).toEqual({ date: '2026-12-31', time: '23:00' });
  });

  it('keeps a month cell without an hour as an all-day draft', () => {
    expect(readAgendaSlot(cell('2027-04-18'))).toEqual({ date: '2027-04-18', time: '' });
  });

  it('does not open a creation flow for an invalid or absent cell', () => {
    expect(readAgendaSlot(cell(null))).toBeNull();
    expect(readAgendaSlot(cell('not-a-day', '08:00'))).toBeNull();
    expect(readAgendaSlot(cell('2027-04-18', '24:00'))).toBeNull();
    expect(readAgendaSlot(cell('2027-04-18', '08:59'))).toBeNull();
    expect(readAgendaSlot(cell('2027-02-30'))).toBeNull();
    expect(readAgendaSlot(cell('2027-02-29'))).toBeNull();
  });
});
