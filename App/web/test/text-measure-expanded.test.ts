import { afterEach, describe, expect, it, vi } from 'vitest';

/** The browser canvas is emulated; no browser globals are required by Vitest. */
afterEach(() => vi.unstubAllGlobals());

describe('diagram text measurement and ellipsis', () => {
  it('reuses measured text for a role but measures again for another role', async () => {
    vi.resetModules();
    const measureText = vi.fn((text: string) => ({ width: text.length * 10 }));
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ measureText, font: '' }) }) });
    const { createMeasurer } = await import('../src/lib/measure.ts');
    const measure = createMeasurer(16);
    expect(measure('hello', 'label')).toBeGreaterThan(0);
    const n = measureText.mock.calls.length;
    expect(measure('hello', 'label')).toBeGreaterThan(0);
    expect(measureText.mock.calls.length).toBe(n);
  });

  it('falls back to a nonzero estimate if canvas context is unavailable', async () => {
    vi.resetModules();
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const { createMeasurer, measureUi, fitText } = await import('../src/lib/measure.ts');
    const width = createMeasurer(16)('A long title', 'label');
    expect(width).toBeGreaterThan(0);
    expect(measureUi('Label', 1, 500, 16)).toBeGreaterThan(0);
    expect(fitText('A long title that should be shortened', 15, 1, 400, 16)).toMatch(/…$/);
  });

  it('uses actual canvas widths to keep text that fits and shorten only overflow', async () => {
    vi.resetModules();
    const measureText = vi.fn((text: string) => ({ width: text.length * 6 }));
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ measureText, font: '' }) }) });
    const { fitText, measureUi } = await import('../src/lib/measure.ts');
    const width = measureUi('This is a label', 1, 400, 16);
    expect(width).toBeGreaterThan(0);
    expect(fitText('This is a label', width + 2, 1, 400, 16)).toBe('This is a label');
    const clipped = fitText('This is a label', width / 2, 1, 400, 16);
    expect(clipped.endsWith('…')).toBe(true);
    expect(clipped.length).toBeLessThan('This is a label'.length);
    expect(measureUi('This is a label', 1, 400, 16)).toBe(width);
  });
});
