import { MOTION } from '@plan/config';
import { describe, expect, it } from 'vitest';
import chevronJson from '../src/assets/lottie/chevron.json?raw';
import doneJson from '../src/assets/lottie/done.json?raw';
import emptyJson from '../src/assets/lottie/empty.json?raw';
import loadingJson from '../src/assets/lottie/loading.json?raw';
import menuJson from '../src/assets/lottie/menu.json?raw';
import splashJson from '../src/assets/lottie/splash.json?raw';
import { edgeStretch } from '../src/views/ui/ScrollRow.tsx';
import { slotColor } from '../src/views/ui/LottieIcon.tsx';

/** REQ_LOTTIES, REQ_ANIMATE_TABS: the icons that move and the elastic ends of the tabs */

const FILES: Record<string, string> = { chevron: chevronJson, menu: menuJson, splash: splashJson, done: doneJson, empty: emptyJson, loading: loadingJson };
const lottie = (name: string) => JSON.parse(FILES[name] ?? '{}') as Record<string, unknown>;

describe('elastic ends of the tabs', () => {
  it('give little, less and less, never past the limit, in the direction of the push', () => {
    expect(edgeStretch(0)).toBe(0);
    const a = edgeStretch(10);
    const b = edgeStretch(40);
    const c = edgeStretch(4000);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    // Less and less: the second 10 px give less than the first ones
    expect(edgeStretch(20) - a).toBeLessThan(a);
    expect(c).toBeLessThanOrEqual(MOTION.edgeStretchPx);
    expect(c).toBeGreaterThan(MOTION.edgeStretchPx * 0.99);
    expect(edgeStretch(-40)).toBeCloseTo(-b, 9);
    // A small push moves the bar a little less than the finger
    expect(a).toBeLessThan(10);
  });
});

describe('icons that move', () => {
  it('take the colour of the text around them', () => {
    expect(slotColor('rgb(255, 0, 51)')).toEqual([1, 0, 0.2, 1]);
    expect(slotColor('rgba(0, 0, 0, 0.5)')).toEqual([0, 0, 0, 0.5]);
    expect(slotColor('rgb(255 255 255 / 25%)')).toEqual([1, 1, 1, 0.25]);
    expect(slotColor('color(srgb 1 0 0)')).toBeNull();
    expect(slotColor('')).toBeNull();
  });

  it('are Lotties with their colour in the «ink» slot (chevron: one nudge; menu: open and close)', () => {
    for (const name of ['chevron', 'menu']) {
      const d = lottie(name);
      expect(d['slots']).toHaveProperty('ink');
      expect(JSON.stringify(d['layers'])).toContain('"sid":"ink"');
      expect(d['fr']).toBe(60);
    }
    expect(lottie('chevron')['op']).toBe(42);
    const menu = lottie('menu');
    expect(menu['op']).toBe(40);
    expect(menu['markers']).toEqual([
      { tm: 0, cm: 'open', dr: 20 },
      { tm: 20, cm: 'close', dr: 20 },
    ]);
    // The animations of before are still there
    for (const name of ['splash', 'done', 'empty', 'loading']) expect(Array.isArray(lottie(name)['layers'])).toBe(true);
  });
});
