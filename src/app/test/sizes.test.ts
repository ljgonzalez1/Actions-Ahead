import { previewViewport, TEXT_BASE, TEXT_SIZE_STEPS, TEXT_SIZES, UI_SIZES } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { mergePrefs, DEFAULT_PREFS, sizeRoot } from '../src/app/prefs.ts';

/** REQ_UI_*: five text sizes and five interface sizes per kind of screen, each chosen apart */
describe('text and interface sizes', () => {
  const px = (root: string) => (root.endsWith('%') ? (Number.parseFloat(root) * TEXT_BASE.browserPx) / 100 : Number.parseFloat(root));

  it('keep the text size whatever the interface size, and the other way round', () => {
    for (const kind of ['phone', 'desktop'] as const)
      for (const text of TEXT_SIZE_STEPS) {
        const want = (TEXT_SIZES[kind].percent[text] * TEXT_BASE.browserPx) / 100;
        for (const ui of TEXT_SIZE_STEPS) {
          const { root, tx } = sizeRoot(kind, text, ui, null);
          // The rem is the interface size; the text is rem × --tx
          expect(px(root)).toBeCloseTo((UI_SIZES[kind].percent[ui] * TEXT_BASE.browserPx) / 100, 5);
          expect(px(root) * tx).toBeCloseTo(want, 2);
        }
      }
  });

  it('make computers a little smaller than before (87.5 %) and follow iOS Dynamic Type', () => {
    expect(UI_SIZES.desktop.percent[UI_SIZES.desktop.default]).toBeLessThan(87.5);
    expect(UI_SIZES.phone.percent[UI_SIZES.phone.default]).toBe(TEXT_SIZES.phone.percent[TEXT_SIZES.phone.default]);
    // A larger system text on iOS (Dynamic Type 21 px instead of 17) makes everything larger
    const ios = sizeRoot('phone', 'm', 'm', 21);
    expect(px(ios.root)).toBeGreaterThan(px(sizeRoot('phone', 'm', 'm', null).root));
  });

  it('are kept apart per kind of screen, and unknown values are ignored', () => {
    const p = mergePrefs(DEFAULT_PREFS, { uiPhone: 'xl', uiDesktop: 'xs', textPhone: 's', hourCycle: 'h23', setup: 'sizes' });
    expect(p).toMatchObject({ uiPhone: 'xl', uiDesktop: 'xs', textPhone: 's', textDesktop: DEFAULT_PREFS.textDesktop, hourCycle: 'h23', setup: 'sizes' });
    const bad = mergePrefs(p, JSON.parse('{"uiPhone":"huge","hourCycle":"h25","setup":"later"}') as Record<string, never>);
    expect(bad).toMatchObject({ uiPhone: 'xl', hourCycle: 'h23', setup: 'sizes' });
    expect(mergePrefs(p, { setup: null }).setup).toBeNull();
  });

  it('preview the useful area of a small iPhone SE with Safari and of a PC of 1366 × 720', () => {
    expect(previewViewport('phone')).toEqual({ w: 320, h: 460 });
    expect(previewViewport('desktop')).toEqual({ w: 1366, h: 587 });
  });
});
