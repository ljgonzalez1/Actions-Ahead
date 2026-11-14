import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAdaptiveSvg, contrastRatio, glyphReach, ICON_FILES, ICON_SCALE, ICON_STYLES, ICON_SVGS, luminance, MANIFEST_ICONS } from '../../src/app/pwaIcons.ts';

/**
 * AP2_PWA_ICONOS_RECURSOS, AP2_PWA_ICONO_IPHONE, AP2_PWA_ICONOS_OTROS, AP2_PWA_MANIFEST (automated part of
 * AP2_PWA_QA): the icons come from one master vector, the light one has a white or near-white
 * background, the dark one a black or dark-grey one, the glyph keeps its contrast on each, the
 * maskable glyph stays inside the safe zone, and the manifest lists files that exist with the sizes
 * they say. What a real home screen does with them is checked by hand (docs/pwa.md).
 */

const PUBLIC = new URL('../../public/', import.meta.url);

/** Width and height of a PNG, from its IHDR chunk */
function pngSize(path: string): { w: number; h: number } {
  const b = readFileSync(new URL(path, PUBLIC));
  expect(b.subarray(1, 4).toString('ascii')).toBe('PNG');
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

describe('the palettes of the icons', () => {
  it('light: a white or near-white background; dark: a black or dark-grey one; contrast: readable on both home screens', () => {
    for (const c of ICON_STYLES.light.bg) expect(luminance(c)).toBeGreaterThan(0.85);
    for (const c of ICON_STYLES.dark.bg) expect(luminance(c)).toBeLessThan(0.02);
    // The fixed icon sits on light and on dark wallpapers: a mid tone, far from both ends
    for (const c of ICON_STYLES.contrast.bg) {
      expect(contrastRatio(c, '#ffffff')).toBeGreaterThan(3);
      expect(contrastRatio(c, '#000000')).toBeGreaterThan(3);
    }
  });

  it('the glyph keeps a contrast of at least 3:1 with its background (WCAG 1.4.11) in every style', () => {
    for (const style of ['light', 'dark', 'contrast'] as const) {
      const p = ICON_STYLES[style];
      for (const bg of p.bg) {
        for (const line of p.lines) expect(contrastRatio(line, bg)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(p.station, bg)).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('the maskable glyph stays inside the safe circle (80 % of the radius); the others use more of the square', () => {
    expect(glyphReach(ICON_SCALE.maskable)).toBeLessThanOrEqual(0.8);
    expect(glyphReach(ICON_SCALE.any)).toBeGreaterThan(glyphReach(ICON_SCALE.maskable));
  });

  it('the adaptive SVG switches with prefers-color-scheme in the same file', () => {
    const svg = buildAdaptiveSvg();
    expect(svg).toContain('@media (prefers-color-scheme: dark)');
    expect(svg).toContain(ICON_STYLES.light.bg[0]);
    expect(svg).toContain(ICON_STYLES.dark.bg[0]);
  });
});

describe('the files and the manifest', () => {
  it('every file of the list exists with its size (192 and 512 for each style, 180 apple-touch-icon, monochrome)', () => {
    for (const f of ICON_FILES) expect(pngSize(f.path), f.path).toEqual({ w: f.size, h: f.size });
    for (const s of ICON_SVGS) expect(existsSync(new URL(s.path, PUBLIC)), s.path).toBe(true);
    for (const style of ['light', 'dark', 'contrast']) {
      expect(pngSize(`icons/${style}/apple-touch-icon.png`)).toEqual({ w: 180, h: 180 });
      expect(pngSize(`icons/${style}/icon-192.png`)).toEqual({ w: 192, h: 192 });
      expect(pngSize(`icons/${style}/icon-512.png`)).toEqual({ w: 512, h: 512 });
    }
  });

  it('the manifest keeps a stable identity and lists any, maskable and monochrome icons that exist, with 192 and 512', () => {
    const m = JSON.parse(readFileSync(new URL('manifest.webmanifest', PUBLIC), 'utf8')) as { id: string; start_url: string; scope: string; display: string; icons: Array<{ src: string; sizes: string; type: string; purpose: string }> };
    expect([m.id, m.start_url, m.scope, m.display]).toEqual(['/', '/', '/', 'standalone']);
    expect(m.icons).toEqual(MANIFEST_ICONS);
    for (const i of m.icons) {
      const path = i.src.replace(/^\//, '');
      expect(existsSync(new URL(path, PUBLIC)), i.src).toBe(true);
      if (i.type === 'image/png') {
        const [w, h] = i.sizes.split('x').map(Number);
        expect(pngSize(path)).toEqual({ w, h });
        // The site server swaps light for dark in the manifest of a device in dark mode: both must exist
        if (path.includes('/light/')) expect(existsSync(new URL(path.replace('/light/', '/dark/'), PUBLIC))).toBe(true);
      }
    }
    const purposes = new Set(m.icons.map((i) => i.purpose));
    expect(purposes).toEqual(new Set(['any', 'maskable', 'monochrome']));
    for (const size of ['192x192', '512x512']) {
      expect(m.icons.some((i) => i.sizes === size && i.purpose === 'any')).toBe(true);
      expect(m.icons.some((i) => i.sizes === size && i.purpose === 'maskable')).toBe(true);
    }
  });

  it('index.html points at the apple-touch-icon (swapped for the dark one before the first paint) and the favicons', () => {
    const html = readFileSync(new URL('../index.html', PUBLIC), 'utf8');
    expect(html).toContain('<link rel="apple-touch-icon" href="/icons/light/apple-touch-icon.png" />');
    expect(html).toContain('/icons/favicon-32.png');
    expect(existsSync(new URL('favicon.svg', PUBLIC))).toBe(true);
    expect(pngSize('icons/favicon-32.png')).toEqual({ w: 32, h: 32 });
  });
});
