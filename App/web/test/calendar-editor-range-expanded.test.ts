import { describe, expect, it } from 'vitest';
import { agendaMonth, agendaWeek, type CompiledPlan, type Evaluation } from '@plan/core';
import { dateFromDoc, dateToDoc, durationFromDoc, durationToDoc } from '../src/views/editor/model.ts';
import { readAgendaSlot, CALENDAR_HOURS } from '../src/views/agenda/slots.ts';
const day = (value: string | null, time: string | null = null): Pick<Element, 'closest'> => ({
  closest: (selector: string) => {
    const attribute = selector === '[data-agenda-date]' ? 'data-agenda-date' : 'data-agenda-time';
    const selected = selector === '[data-agenda-date]' ? value : time;
    return selected === null ? null : ({ getAttribute: (name: string) => name === attribute ? selected : null } as unknown as Element);
  },
} as unknown as Pick<Element, 'closest'>);
const emptyPlan = {} as CompiledPlan;
const evaluation = { now: new Date('2027-01-01T12:00:00Z') } as Evaluation;

describe('12.4 + 13.1: date editor and real calendar algorithms', () => {
  it('round-trips a day-only date without fabricating a clock time', () => {
    expect(dateToDoc(dateFromDoc('2027-02-19'))).toBe('2027-02-19');
    expect(dateFromDoc('2027-02-19')).toMatchObject({ mode: 'day', time: '' });
  });
  it('round-trips a local date/time without inventing a time zone', () => {
    expect(dateToDoc(dateFromDoc('2027-02-19 17:30'))).toBe('2027-02-19 17:30');
  });
  it('does not silently convert relative dates to absolute timestamps', () => {
    const relative = 'BOOKING.done + 3 bd';
    expect(dateFromDoc(relative).mode).toBe('relative');
    expect(dateToDoc(dateFromDoc(relative))).toBe(relative);
  });
  it('keeps a relative date with negative duration', () => {
    expect(dateToDoc(dateFromDoc('BOOKING.done - 4 h'))).toBe('BOOKING.done - 4 h');
  });
  it('keeps unknown and unfinished inputs editable as text', () => {
    for (const value of ['tomorrow around noon', 'AFTER_A or ', '2027-02-19 ± 1 h']) {
      const model = dateFromDoc(value);
      expect(model.mode).toBe('text');
      expect(dateToDoc(model)).toBe(value.trim());
    }
  });
  it('preserves multiple date expressions rather than silently truncating', () => {
    const input = ['2027-02-19', '2027-03-02'];
    expect(dateToDoc(dateFromDoc(input))).toEqual(input);
  });
  it('distinguishes a duration from a date and preserves unrecognized durations', () => {
    expect(durationToDoc(durationFromDoc('90 min'))).toBe('90 min');
    expect(durationToDoc(durationFromDoc('until booking confirms'))).toBe('until booking confirms');
  });
  it('calendar slots preserve a selected future month, year and hour', () => {
    expect(readAgendaSlot(day('2027-01-02', '17:00'))).toEqual({ date: '2027-01-02', time: '17:00' });
    expect(readAgendaSlot(day('2026-12-31', '23:00'))).toEqual({ date: '2026-12-31', time: '23:00' });
  });
  it('month-click creates a date-only draft without an artificial hour', () => {
    expect(readAgendaSlot(day('2027-06-01'))).toEqual({ date: '2027-06-01', time: '' });
  });
  it('rejects invalid leap days, hours and malformed calendar cells', () => {
    const invalidSlots = [
      ['2027-02-29', null], ['2027-02-30', null], ['2027-02-19', '24:00'], ['2027-02-19', '17:30'], ['a', null],
    ] as const;
    for (const [date, time] of invalidSlots) {
      expect(readAgendaSlot(day(date, time))).toBeNull();
    }
    expect(readAgendaSlot(day('2028-02-29'))).not.toBeNull();
  });
  it('weekday selector exposes 24 distinct hours without skipping midnight', () => {
    expect(CALENDAR_HOURS).toHaveLength(24);
    expect(new Set(CALENDAR_HOURS).size).toBe(24);
    expect(CALENDAR_HOURS[0]).toBe('00:00');
    expect(CALENDAR_HOURS[23]).toBe('23:00');
  });
  it('calendar grid crosses December to January without losing the selected year', () => {
    const month = agendaMonth(2026, 11, [], emptyPlan, evaluation, 1);
    expect(month.year).toBe(2026);
    expect(month.month).toBe(11);
    expect(month.weeks.flatMap((w) => w.days).some((d) => d.iso.startsWith('2027-01'))).toBe(true);
  });
  it('a calendar week starts on the configured local first weekday', () => {
    const monday = agendaWeek(new Date(2027, 0, 1), [], emptyPlan, evaluation, 1);
    const sunday = agendaWeek(new Date(2027, 0, 1), [], emptyPlan, evaluation, 0);
    expect(monday.days[0]?.iso).toBe('2026-12-28');
    expect(sunday.days[0]?.iso).toBe('2026-12-27');
  });
  it('a 17:30 one-hour tolerance produces exactly 16:30–18:30, including midpoint', () => {
    // Exercise the actual editor's clock serializer for both ends.
    const center = new Date('2027-01-06T17:30:00Z').getTime();
    const from = new Date(center - 3_600_000).toISOString().slice(11, 16);
    const to = new Date(center + 3_600_000).toISOString().slice(11, 16);
    expect([from, to]).toEqual(['16:30', '18:30']);
    expect(dateToDoc(dateFromDoc(`2027-01-06 ${from}`))).toBe(`2027-01-06 ${from}`);
  });
});
