const DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let known = formatters.get(timeZone);
  if (!known) {
    known = new Intl.DateTimeFormat('en-GB', {
      timeZone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    if (formatters.size < 512) formatters.set(timeZone, known);
  }
  return known;
}

export function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 80 || !/^(?:UTC|[a-z_]+(?:\/[a-z0-9_+-]+)+)$/i.test(value)) return false;
  try {
    formatter(value);
    return true;
  } catch {
    return false;
  }
}

/** A UTC-shaped date used only to hold calendar fields. It is never the event's instant. */
export function wallDate(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(hour, minute, second, ms);
  return date;
}

export function wallAt(instant: Date, zone: string): Date {
  const parts = Object.fromEntries(formatter(zone).formatToParts(instant).map((part) => [part.type, Number(part.value)]));
  return wallDate(parts['year']!, parts['month']! - 1, parts['day']!, parts['hour'], parts['minute'], parts['second'], instant.getUTCMilliseconds());
}

/** Like a civil calendar: choose the earlier repeated instant and move forward across a gap. */
export function instantAt(wall: Date, zone: string): Date {
  const time = wall.getTime();
  if (zone === 'UTC' || !Number.isFinite(time)) return new Date(time);
  const offsets = new Set([-2, 0, 2].map((days) => {
    const stamp = time + days * DAY;
    return wallAt(new Date(stamp), zone).getTime() - stamp;
  }));
  const candidates = [...offsets].map((offset) => new Date(time - offset)).map((instant) => ({
    instant, distance: wallAt(instant, zone).getTime() - time,
  })).filter((candidate) => candidate.distance >= 0);
  candidates.sort((a, b) => a.distance - b.distance || a.instant.getTime() - b.instant.getTime());
  return candidates[0]?.instant ?? new Date(time);
}
