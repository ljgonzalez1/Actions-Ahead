import { describe, expect, it } from 'vitest';
import {
  ACK, ATTACHMENT_KIND_ORDER, ATTACHMENT_KINDS, CALENDAR_GROUPS, DAY_MS, DAY_S,
  DEFAULT_LINE_PRIORITY, DOCUMENT_ACCEPT, FALLBACK_LOCALE, GIB, GOAL_COLOR, HOUR_MS, KB, KIB,
  LINE_CHROMA_GRAY, LOCALES, MB, MIB, MINUTE_MS, MORE_LOCALES, OTHER_LANGUAGES,
  PLAN_STEPS_DEFAULT, PRIORITY_WINDOW_HOURS, SECOND_MS, SERVER, SYNC, UID_PATTERN,
  USER_QUOTA_BYTES, USER_QUOTA_WARN_BYTES, YAML_PARTS, isCalendarGroup, isGoalHue, localeLabel,
  outsideGoalHue, previewViewport,
} from '../src/index.ts';

describe('shared configuration contracts', () => {
  it('distinguishes decimal byte units from binary units and seconds from milliseconds', () => {
    expect([KB, MB, KIB, MIB, GIB]).toEqual([1_000, 1_000_000, 1_024, 1_048_576, 1_073_741_824]);
    expect([SECOND_MS, MINUTE_MS, HOUR_MS, DAY_MS]).toEqual([1_000, 60_000, 3_600_000, 86_400_000]);
    expect(DAY_S * SECOND_MS).toBe(DAY_MS);
  });

  it('keeps a 64 MiB file budget inside a 128 MiB HTTP envelope', () => {
    expect(SERVER.yamlUploadMaxBytes).toBe(64 * MIB);
    expect(SERVER.yamlUploadMaxBytes * SERVER.yamlRequestFactor).toBe(128 * MIB);
    expect(SERVER.jsonBodyLimitBytes).toBeLessThan(SERVER.yamlUploadMaxBytes);
    expect(YAML_PARTS).toEqual({ splitAt: 10_001, declarationsPerFile: 16_384, max: 256 });
    expect(PLAN_STEPS_DEFAULT).toBe(1_048_576);
  });

  it('keeps acknowledgement, synchronization and storage defaults within their configured bounds', () => {
    expect(ACK.minorMs).toBeGreaterThanOrEqual(ACK.minMs);
    expect(ACK.majorMs).toBeGreaterThanOrEqual(ACK.minorMs);
    expect(ACK.majorMs).toBeLessThanOrEqual(ACK.maxMs);
    expect(SYNC.intervalMs).toBeGreaterThanOrEqual(SYNC.intervalMinMs);
    expect(SYNC.intervalMs).toBeLessThanOrEqual(SYNC.intervalMaxMs);
    expect(USER_QUOTA_WARN_BYTES).toBeLessThan(USER_QUOTA_BYTES);
    expect(DEFAULT_LINE_PRIORITY).toBe('normal');
    expect(['very_high', 'high', 'normal', 'low'].map((p) => PRIORITY_WINDOW_HOURS[p as keyof typeof PRIORITY_WINDOW_HOURS])).toEqual([168, 48, 24, 6]);
  });

  it('rejects invalid calendar group and UID values, including trailing invisible characters', () => {
    expect(CALENDAR_GROUPS.every(isCalendarGroup)).toBe(true);
    for (const value of ['available', 'Pending', 'done\u200b', null, 0]) expect(isCalendarGroup(value)).toBe(false);
    expect(UID_PATTERN.test('aZ09'.repeat(16))).toBe(true);
    for (const value of ['a'.repeat(63), 'a'.repeat(65), 'é'.repeat(64), `${'a'.repeat(63)}-`]) {
      expect(UID_PATTERN.test(value)).toBe(false);
    }
  });

  it('reserves the goal hue at both edges and preserves gray lines', () => {
    const { hue, band } = GOAL_COLOR;
    expect(isGoalHue(hue + 360)).toBe(true);
    expect(isGoalHue(hue - band)).toBe(false);
    expect(isGoalHue(hue + band)).toBe(false);
    expect(isGoalHue(hue, LINE_CHROMA_GRAY)).toBe(false);
    expect(outsideGoalHue(hue - 1)).toBe(hue - band);
    expect(outsideGoalHue(hue + 1)).toBe(hue + band);
    expect(outsideGoalHue(hue, LINE_CHROMA_GRAY)).toBe(hue);
  });

  it('exposes supported locale labels and keeps previews within the usable display area', () => {
    expect(localeLabel(FALLBACK_LOCALE)).toEqual({ name: 'English', flag: 'GB-ENG' });
    expect(localeLabel('fr_FR')).toEqual({ name: 'Français (France)', flag: 'FR' });
    expect(localeLabel('old' as never)).toEqual({ name: 'old', flag: '' });
    expect(MORE_LOCALES).not.toContain(OTHER_LANGUAGES.code);
    expect(new Set(LOCALES.map((entry) => entry.bcp47)).size).toBe(LOCALES.length);
    expect(previewViewport('phone')).toEqual({ w: 320, h: 460 });
    expect(previewViewport('desktop')).toEqual({ w: 1366, h: 587 });
  });

  it('keeps upload choices in their declared order and the accepted document types separate', () => {
    const kinds = ATTACHMENT_KIND_ORDER.map((kind) => ATTACHMENT_KINDS[kind]);
    expect(new Set(ATTACHMENT_KIND_ORDER).size).toBe(Object.keys(ATTACHMENT_KINDS).length);
    const priority = kinds.map((kind) => kind.thumbPriority);
    expect(priority).toEqual([...priority].sort((a, b) => a - b));
    expect(DOCUMENT_ACCEPT.split(',')).toEqual(expect.arrayContaining(['.pdf', '.md', '.txt']));
    expect(DOCUMENT_ACCEPT).not.toContain('image/');
  });
});
