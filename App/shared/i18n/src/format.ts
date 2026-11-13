import { LOCALES, type LocaleCode } from '@plan/config';
import type { DueNotification } from '@plan/core';
import type { Fmt, PluralForms } from './types.ts';

const KIB = 1024;
const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
const MS = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_629_746_000, year: 31_556_952_000 } as const;
/** A Sunday (any one): weekday names are taken from the days that follow it */
const A_SUNDAY = new Date(2026, 10, 1);
const DAYS_PER_WEEK = 7;

/** A plan date without a zone («YYYY-MM-DD» or «YYYY-MM-DD HH:MM»): a local moment */
const LOCAL_STAMP = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/;

const toDate = (v: string | Date): Date => {
  if (v instanceof Date) return v;
  // «YYYY-MM-DD» is a local day, not UTC midnight; a stamp with a zone («…Z») is an instant
  const m = LOCAL_STAMP.exec(v);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
  return new Date(v);
};
const hasTime = (v: string | Date): boolean => v instanceof Date || /[T ]\d{2}:\d{2}/.test(v);

export function bcp47(locale: LocaleCode): string {
  return LOCALES.find((l) => l.code === locale)?.bcp47 ?? 'en-GB';
}

/** 12 or 24 hours for the times shown; absent: what the language uses */
export type HourCycle = 'h12' | 'h23';

export interface FmtOptions {
  /** The person's own 12 / 24 hours (APP_RELOJ): their device's format, or their choice */
  hourCycle?: HourCycle | null;
}

export function formatReminderWhen(fmt: Fmt, reminder: Pick<DueNotification, 'calendarDate' | 'target'>): string {
  return reminder.calendarDate ? fmt.day(reminder.calendarDate) : `${fmt.day(reminder.target)}, ${fmt.time(reminder.target)}`;
}

/**
 * Dates, numbers and lists of a locale. Times are local to the device (its time zone) and use the
 * 12 or 24 hours given, whatever the language (the language only decides the words and the order).
 */
export function makeFmt(locale: LocaleCode, opts: FmtOptions = {}): Fmt {
  const tag = bcp47(locale);
  const hc: Intl.DateTimeFormatOptions = opts.hourCycle ? { hourCycle: opts.hourCycle } : {};
  const dateF = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric' });
  const dayF = new Intl.DateTimeFormat(tag, { weekday: 'short', day: 'numeric', month: 'short' });
  const timeF = new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', ...hc });
  const dateTimeF = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', ...hc });
  const monthF = new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric' });
  const rel = new Intl.RelativeTimeFormat(tag, { numeric: 'auto' });
  const num = new Intl.NumberFormat(tag);
  const pct = new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 0 });
  const rules = new Intl.PluralRules(tag);
  const lists = { conjunction: new Intl.ListFormat(tag, { type: 'conjunction' }), disjunction: new Intl.ListFormat(tag, { type: 'disjunction' }) };
  // Plain bytes in words («595 bytes»: the short form of some languages says «595 byte»), the rest abbreviated
  const unitF = BYTE_UNITS.map((unit) => new Intl.NumberFormat(tag, { style: 'unit', unit, unitDisplay: unit === 'byte' ? 'long' : 'short', maximumFractionDigits: 1 }));

  return {
    locale,
    tag,
    hourCycle: opts.hourCycle ?? null,
    date: (v) => dateF.format(toDate(v)),
    day: (v) => dayF.format(toDate(v)),
    time: (v) => timeF.format(toDate(v)),
    dateTime: (v) => (hasTime(v) ? dateTimeF.format(toDate(v)) : dateF.format(toDate(v))),
    planDate: (iso) => (hasTime(iso) ? dateTimeF.format(toDate(iso)) : dateF.format(toDate(iso))),
    relative: (ms) => {
      const abs = Math.abs(ms);
      const steps: Array<[Intl.RelativeTimeFormatUnit, number]> = [
        ['year', MS.year],
        ['month', MS.month],
        ['week', MS.week],
        ['day', MS.day],
        ['hour', MS.hour],
        ['minute', MS.minute],
      ];
      for (const [unit, size] of steps) if (abs >= size) return rel.format(Math.round(ms / size), unit);
      return rel.format(Math.round(ms / MS.second), 'second');
    },
    month: (year, month) => monthF.format(new Date(year, month, 1)),
    weekdays: (weekStart, style = 'short') => {
      const f = new Intl.DateTimeFormat(tag, { weekday: style });
      return Array.from({ length: DAYS_PER_WEEK }, (_, i) => f.format(new Date(A_SUNDAY.getFullYear(), A_SUNDAY.getMonth(), A_SUNDAY.getDate() + ((weekStart + i) % DAYS_PER_WEEK))));
    },
    number: (n) => num.format(n),
    percent: (f) => pct.format(f),
    bytes: (n) => {
      let i = 0;
      let v = n;
      while (v >= KIB && i < BYTE_UNITS.length - 1) {
        v /= KIB;
        i++;
      }
      return (unitF[i] ?? unitF[0])!.format(v);
    },
    list: (items, type = 'conjunction') => lists[type].format(items),
    plural: (n, forms: PluralForms) => {
      const cat = n === 0 && forms.zero !== undefined ? 'zero' : rules.select(n);
      const form = forms[cat as keyof PluralForms] ?? forms.other;
      return form.replace(/#/g, num.format(n));
    },
  };
}
