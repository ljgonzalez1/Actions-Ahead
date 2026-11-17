import { describe, expect, it } from 'vitest';
import workspace from '../../../package.json' with { type: 'json' };
import {
  APP_VERSION,
  DAY_MS,
  DAY_S,
  ERROR_REPORTS,
  EXAMPLE_FOLDERS,
  EXAMPLE_LANGUAGES,
  EXAMPLE_REFERENCE_LANGUAGE,
  GIB,
  GOAL_COLOR,
  HOUR_MS,
  KB,
  KIB,
  LINE_CHROMA_GRAY,
  MAIL_OUTBOX,
  MB,
  MIB,
  MINUTE_MS,
  NAMED_COLORS,
  SECOND_MS,
  YEAR_S,
  exampleFolderOf,
  exampleIdOf,
  isGoalHue,
  outsideGoalHue,
  previewViewport,
} from '../src/index.ts';

describe('units', () => {
  it('are definitions, not tunable values', () => {
    expect([KIB, MIB, GIB]).toEqual([1024, 1024 ** 2, 1024 ** 3]);
    expect([KB, MB]).toEqual([1000, 1_000_000]);
    expect(DAY_MS).toBe(24 * 60 * MINUTE_MS);
    expect(HOUR_MS).toBe(3600 * SECOND_MS);
    expect(YEAR_S).toBe(365 * DAY_S);
  });
});

describe('the version', () => {
  it('is the one of src/package.json, written as x.y.z', () => {
    expect(APP_VERSION).toBe(workspace.version);
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('the colour of goals', () => {
  it('covers the band around the goal hue, wrapping around 360°', () => {
    expect(isGoalHue(GOAL_COLOR.hue)).toBe(true);
    expect(isGoalHue(GOAL_COLOR.hue + GOAL_COLOR.band - 1)).toBe(true);
    expect(isGoalHue(GOAL_COLOR.hue - GOAL_COLOR.band)).toBe(false);
    expect(isGoalHue(GOAL_COLOR.hue + 360)).toBe(true);
    expect(isGoalHue(GOAL_COLOR.hue, LINE_CHROMA_GRAY)).toBe(false);
  });

  it('moves a hue inside the band to its nearest edge', () => {
    expect(outsideGoalHue(GOAL_COLOR.hue + 3)).toBe(GOAL_COLOR.hue + GOAL_COLOR.band);
    expect(outsideGoalHue(GOAL_COLOR.hue - 3)).toBe(GOAL_COLOR.hue - GOAL_COLOR.band);
    expect(outsideGoalHue(20)).toBe(20);
    expect(isGoalHue(outsideGoalHue(GOAL_COLOR.hue + 1))).toBe(false);
  });

  it('is never used by a named colour', () => {
    for (const [name, c] of Object.entries(NAMED_COLORS)) {
      const chroma = 'chroma' in c && typeof c.chroma === 'number' ? c.chroma : undefined;
      expect(isGoalHue(c.hue, chroma), name).toBe(false);
    }
  });
});

describe('examples', () => {
  it('exist in the reference language and map folders back to their identity', () => {
    for (const [id, folders] of Object.entries(EXAMPLE_FOLDERS)) {
      expect(folders[EXAMPLE_REFERENCE_LANGUAGE], id).toBeTruthy();
      for (const lang of EXAMPLE_LANGUAGES) {
        const folder = exampleFolderOf(id, lang);
        if (folder) expect(exampleIdOf(lang, folder)).toBe(id);
      }
    }
    expect(exampleFolderOf('no-such-example', 'en')).toBeNull();
    expect(exampleIdOf('en', 'no-such-folder')).toBeNull();
  });

  it('use one folder name once per language', () => {
    for (const lang of EXAMPLE_LANGUAGES) {
      const names = Object.values(EXAMPLE_FOLDERS).map((f) => f[lang]).filter(Boolean);
      expect(new Set(names).size, lang).toBe(names.length);
    }
  });
});

describe('screen previews', () => {
  it('leave the app the screen minus the bars of the system and of the browser', () => {
    expect(previewViewport('phone')).toEqual({ w: 320, h: 460 });
    expect(previewViewport('desktop')).toEqual({ w: 1366, h: 587 });
  });
});

describe('error e-mails', () => {
  it('have a default inside their bounds and a daily limit of their own', () => {
    expect(ERROR_REPORTS.dailyMaxMin).toBeLessThanOrEqual(ERROR_REPORTS.dailyMaxDefault);
    expect(ERROR_REPORTS.dailyMaxDefault).toBeLessThanOrEqual(ERROR_REPORTS.dailyMaxMax);
    expect(ERROR_REPORTS.dailyMaxDefault).toBe(10);
    expect(MAIL_OUTBOX.ownLimitKinds).toContain('error');
    expect(ERROR_REPORTS.messageMax).toBeLessThan(ERROR_REPORTS.stackMax);
  });
});
