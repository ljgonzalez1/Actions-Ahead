import { describe, expect, it } from 'vitest';
import { ACK, ALL_DAY_NOTIFY_HOUR, AVATAR, FALLBACK_LOCALE, FORMAT_VERSION, LOCALES, MIB, NOTIFY_OFFSETS_HOURS, OPS, PLAN_LIMITS, PRIORITY_WINDOW_HOURS, YAML_PARTS, localeLabel } from '../src/index.ts';

describe('v8 configuration contracts', () => {
  it('keeps the shipped document format, split threshold and maximum expanded graph', () => {
    expect(FORMAT_VERSION).toBe(8);
    expect(YAML_PARTS).toMatchObject({ splitAt: 10_001, declarationsPerFile: 16_384 });
    expect(PLAN_LIMITS.steps).toBe(1_048_576);
    expect(YAML_PARTS.declarationsPerFile * YAML_PARTS.max).toBeGreaterThanOrEqual(PLAN_LIMITS.steps);
  });

  it.each([['low', 6], ['normal', 24], ['high', 48], ['very_high', 168]] as const)(
    'uses the %s priority window of %d hours',
    (priority, hours) => expect(PRIORITY_WINDOW_HOURS[priority]).toBe(hours),
  );

  it('provides distinct positive reminder offsets and an all-day reference in waking hours', () => {
    expect([...new Set(NOTIFY_OFFSETS_HOURS)]).toEqual(NOTIFY_OFFSETS_HOURS);
    expect(NOTIFY_OFFSETS_HOURS.every((offset) => offset > 0)).toBe(true);
    expect(ALL_DAY_NOTIFY_HOUR).toBe(9);
  });

  it('keeps the early acknowledgement below the proxy limit and the retry inside retention', () => {
    expect(ACK.serverMarginMs).toBeGreaterThan(0);
    expect(ACK.minorMs).toBeGreaterThan(ACK.serverMarginMs);
    expect(ACK.majorMs).toBeGreaterThan(ACK.minorMs);
    expect(OPS.earlyReplyMs).toBeLessThan(13_000);
    expect(OPS.pollMs).toBeLessThan(OPS.pollWindowMs);
    expect(ACK.majorMs + OPS.flexMs + OPS.pollWindowMs).toBeLessThan(OPS.keepMs);
  });

  it('uses bounded WebP avatars and an English fallback from the supported list', () => {
    expect(AVATAR).toMatchObject({ mime: 'image/webp', maxBytes: 3 * MIB, maxSide: 256 });
    expect(LOCALES).toContainEqual(expect.objectContaining({ code: FALLBACK_LOCALE, bcp47: 'en-GB' }));
    expect(localeLabel('pt_BR')).toEqual({ name: 'Português', flag: 'BR' });
  });
});
