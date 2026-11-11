import type { LocaleCode } from '@plan/config';

/**
 * Formatting helpers given to every messages file, so sentences can format dates, numbers,
 * plurals and lists in their own language (Intl under the hood).
 */
export interface Fmt {
  locale: LocaleCode;
  /** BCP 47 tag of the locale (es-AR…) */
  tag: string;
  /** 12 or 24 hours used for times (null: the language's own) */
  hourCycle: 'h12' | 'h23' | null;
  /** «4 Nov 2026» (date only) */
  date: (value: string | Date) => string;
  /** «Wed 4 Nov» (short, with the weekday) */
  day: (value: string | Date) => string;
  /** «10:30» */
  time: (value: string | Date) => string;
  /** «4 Nov 2026, 10:30» — a text without a time is shown as a date */
  dateTime: (value: string | Date) => string;
  /** A plan date as written in a document: «YYYY-MM-DD» or «YYYY-MM-DD HH:MM» */
  planDate: (iso: string) => string;
  /** «in 3 days», «2 hours ago» */
  relative: (ms: number) => string;
  /** «November 2026» */
  month: (year: number, month: number) => string;
  /** Short weekday names starting on the given first day (0 = Sunday) */
  weekdays: (weekStart: number, style?: 'short' | 'narrow') => string[];
  number: (n: number) => string;
  percent: (fraction: number) => string;
  bytes: (n: number) => string;
  /** «A, B and C» */
  list: (items: readonly string[], type?: 'conjunction' | 'disjunction') => string;
  /** Plural form for `n` (CLDR rules of the locale) */
  plural: (n: number, forms: PluralForms) => string;
}

/** Forms by CLDR category; `other` is required. «#» is replaced by the formatted number */
export interface PluralForms {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}
