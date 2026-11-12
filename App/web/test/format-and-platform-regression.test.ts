import { afterEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '@plan/config';

vi.mock('../src/i18n/index.ts', () => ({
  fmt: () => ({
    tag: 'es-CL',
    date: (d: Date) => `DATE:${d.toISOString().slice(0, 10)}`,
    day: (d: Date) => `DAY:${d.toISOString().slice(0, 10)}`,
    time: (d: Date) => `TIME:${d.getHours()}:${d.getMinutes()}`,
    dateTime: (d: Date) => `DATETIME:${d.toISOString()}`,
    relative: (ms: number) => `REL:${ms}`,
    month: () => 'noviembre',
  }),
  t: () => ({ chips: {
    now: 'now', inMinutes: ({ n }: { n: number }) => `${n}min`,
    inHours: ({ n }: { n: number }) => `${n}h`,
    inDays: ({ n }: { n: number }) => `${n}d`,
  } }),
}));
import { cap, dayTime, full, isoLocal, monthName, pct, relDays, relTime, short, time, untilShort } from '../src/lib/format.ts';
import { detectPlatform } from '../src/lib/platform.ts';

afterEach(() => vi.unstubAllGlobals());

describe('date labels, relative thresholds, and editor input', () => {
  const start = new Date(2026, 10, 11, 10, 5);
  const moment = { date: start, dateOnly: false };
  it('distinguishes date-only from an instant without inventing missing dates', () => {
    expect(short(null)).toBe('');
    expect(short({ date: start, dateOnly: true })).toBe('DATE:2026-11-11');
    expect(short(moment)).toContain('TIME:10:5');
    expect(full(start)).toBe('DAY:2026-11-11');
    expect(full(moment)).toContain('TIME:10:5');
    expect(dayTime('')).toBe('');
    expect(dayTime('not-a-date')).toBe('');
    expect(dayTime('2026-11-11T13:00:00Z')).toBe('DATETIME:2026-11-11T13:00:00.000Z');
    expect(time(start)).toBe('TIME:10:5');
    expect(monthName(2026, 10)).toBe('Noviembre');
    expect(cap('')).toBe('');
    expect(cap('junio')).toBe('Junio');
  });

  it('categorizes upcoming moments at the minute, hour and two-day boundaries', () => {
    const future = (ms: number) => new Date(start.getTime() + ms);
    expect(untilShort(start, start)).toBe('now');
    expect(untilShort(future(10_000), start)).toBe('1min');
    expect(untilShort(future(60_000), start)).toBe('1min');
    expect(untilShort(future(60 * 60_000), start)).toBe('1h');
    expect(untilShort(future(48 * 60 * 60_000), start)).toBe('2d');
    expect(relTime(future(DAY_MS).toISOString(), start)).toBe(`REL:${DAY_MS}`);
    expect(relDays({ date: new Date(2026, 10, 12), dateOnly: true }, start)).toBe(`REL:${DAY_MS}`);
  });

  it('formats numeric ratios and local date input without truncation', () => {
    expect(pct(0, 0)).toBe(0);
    expect(pct(1, 3)).toBe(33);
    expect(pct(3, 4)).toBe(75);
    expect(isoLocal(start)).toBe('2026-11-11T10:05');
  });
});

describe('PWA instructions per browser and device', () => {
  const platform = (ua: string, touchPoints = 0, standalone = false) => {
    vi.stubGlobal('navigator', { userAgent: ua, maxTouchPoints: touchPoints, standalone: false });
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: standalone && q.includes('standalone') }) });
    return detectPlatform();
  };

  it('differentiates real Safari, an embedded iOS browser and iPadOS', () => {
    const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
    expect(platform(ios)).toMatchObject({ ios: true, safari: true, iosOtherBrowser: false });
    expect(platform(`${ios} CriOS/100`)).toMatchObject({ ios: true, safari: false, iosOtherBrowser: true });
    expect(platform(`${ios} Instagram`)).toMatchObject({ inApp: true, safari: false });
    expect(platform('Mozilla/5.0 (Macintosh) AppleWebKit/605.1 Safari/605.1', 5)).toMatchObject({ ipadOs: true, ios: true });
  });

  it('does not mistake Chromium for Safari or desktop installation for mobile', () => {
    expect(platform('Mozilla/5.0 (X11; Linux) Chrome/156.0 Safari/537.36')).toMatchObject({ ios: false, safari: false, android: false });
    expect(platform('Mozilla/5.0 (Linux; Android 15) Chrome/156.0 Mobile')).toMatchObject({ android: true });
    expect(platform('Mozilla/5.0 (Macintosh) AppleWebKit/605.1 Safari/605.1', 0, true)).toMatchObject({ macSafari: true, standalone: true });
    expect(platform('Mozilla/5.0 Firefox/156.0')).toMatchObject({ firefox: true });
  });
});
