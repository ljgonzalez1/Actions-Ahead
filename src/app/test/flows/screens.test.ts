// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { computeViewportVars, installViewportVars, KEYBOARD_MIN_PX } from '../../src/app/viewport.ts';
import { installMatchMedia, loadLanguage } from './dom.ts';

/**
 * AP2_UI_PANTALLAS (the visible space: keyboard, orientation, installed app) and AP2_UI_IDIOMAS (the
 * optional layout values of each language as CSS variables, the shared defaults otherwise).
 */

let i18n: Awaited<ReturnType<typeof loadLanguage>>;

beforeAll(async () => {
  installMatchMedia(new Set(['(display-mode: standalone)']));
  i18n = await loadLanguage('en_US');
});

describe('AP2_UI_PANTALLAS · the visible space', () => {
  it('tells a keyboard from the browser bars: just below, at and above the threshold', () => {
    const base = { innerWidth: 375, innerHeight: 667 };
    expect(computeViewportVars({ ...base, vvHeight: 667 })).toEqual({ vvh: 667, kb: 0, keyboard: false, orientation: 'portrait' });
    expect(computeViewportVars({ ...base, vvHeight: 667 - (KEYBOARD_MIN_PX - 1) }).keyboard).toBe(false);
    expect(computeViewportVars({ ...base, vvHeight: 667 - KEYBOARD_MIN_PX })).toMatchObject({ keyboard: true, kb: KEYBOARD_MIN_PX });
    expect(computeViewportVars({ ...base, vvHeight: 380 })).toMatchObject({ vvh: 380, kb: 287, keyboard: true });
    // A visual viewport scrolled down by the keyboard: only what it really covers
    expect(computeViewportVars({ ...base, vvHeight: 380, vvOffsetTop: 100 })).toMatchObject({ kb: 187 });
    // A pinch zoom is not a keyboard
    expect(computeViewportVars({ ...base, vvHeight: 300, scale: 2 }).keyboard).toBe(false);
    // Without a visual viewport (older browsers): the layout height
    expect(computeViewportVars({ innerWidth: 640, innerHeight: 360 })).toEqual({ vvh: 360, kb: 0, keyboard: false, orientation: 'landscape' });
  });

  it('writes the variables on <html> and marks the installed app', async () => {
    installViewportVars();
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--vvh')).toMatch(/^\d+px$/);
    expect(root.style.getPropertyValue('--kb')).toBe('0px');
    expect(root.getAttribute('data-orientation')).toMatch(/portrait|landscape/);
    expect(root.hasAttribute('data-standalone')).toBe(true);
  });
});

describe('AP2_UI_IDIOMAS · optional layout values per language', () => {
  it('applies the values of the language and the shared defaults for one without them', async () => {
    const root = document.documentElement;
    await i18n.setLocale('fr_CA');
    expect(root.style.getPropertyValue('--locale-label-scale')).toBe('0.96');
    expect(root.style.getPropertyValue('--locale-letter-spacing')).toBe('0em');
    await i18n.setLocale('es_CL');
    expect(root.style.getPropertyValue('--locale-label-scale')).toBe('1');
    await i18n.setLocale('pt_BR');
    expect(root.style.getPropertyValue('--locale-label-scale')).toBe('0.97');
    await i18n.setLocale('en_US');
    expect(root.style.getPropertyValue('--locale-label-scale')).toBe('1');
  });
});
