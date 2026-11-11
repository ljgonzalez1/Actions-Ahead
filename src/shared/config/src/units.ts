/**
 * Unit constants. These are the only "bare numbers" allowed outside this folder: they are
 * definitions (a second has 1000 milliseconds), not tunable values.
 */

export const KIB = 1024;
export const MIB = 1024 * KIB;
export const GIB = 1024 * MIB;
/** Decimal units (SI): a kilobyte has 1000 bytes and a megabyte a million (64 MB ≈ 61.04 MiB) */
export const KB = 1000;
export const MB = 1000 * KB;

export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export const MINUTE_S = 60;
export const HOUR_S = 60 * MINUTE_S;
export const DAY_S = 24 * HOUR_S;
export const YEAR_S = 365 * DAY_S;
export const WEEK_MS = 7 * DAY_MS;
