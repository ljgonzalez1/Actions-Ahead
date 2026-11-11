import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText, fileNameFrom, fileToBase64 } from '../src/lib/files.ts';
import { createMeasurer, fitText, measureUi } from '../src/lib/measure.ts';

afterEach(() => vi.unstubAllGlobals());

describe('file transport and safe download names', () => {
  it('prefers properly encoded filenames, tolerates malformed headers and uses the fallback', () => {
    expect(fileNameFrom(null, 'plan.yaml')).toBe('plan.yaml');
    expect(fileNameFrom('attachment; filename="plain.pdf"', 'fallback')).toBe('plain.pdf');
    expect(fileNameFrom("attachment; filename*=UTF-8''caf%C3%A9.pdf; filename=plain.pdf", 'fallback')).toBe('café.pdf');
    expect(fileNameFrom("attachment; filename*=UTF-8''bad%ZZ; filename=\"plain.txt\"", 'fallback')).toBe('plain.txt');
    expect(fileNameFrom('inline', 'fallback')).toBe('fallback');
  });

  it('converts binary file bytes exactly and supports native clipboard success and fallback', async () => {
    const file = new Blob([new Uint8Array([0, 1, 254, 255])]);
    expect(await fileToBase64(file)).toBe('AAH+/w==');
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyText('hello')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
    const select = vi.fn();
    const remove = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw Error('blocked'); } } });
    vi.stubGlobal('document', {
      createElement: () => ({ style: {}, setAttribute: vi.fn(), select, remove, value: '' }),
      body: { appendChild: vi.fn() },
      execCommand: (command: string) => command === 'copy',
    });
    expect(await copyText('fallback')).toBe(true);
    expect(select).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe('diagram text measurements', () => {
  it('keeps stable cached widths, applies a safety margin and clips overlong text', () => {
    const measureText = vi.fn((s: string) => ({ width: s.length * 12 }));
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ measureText, font: '' }) }) });
    const size = createMeasurer(16);
    const first = size('sample', 'label');
    expect(first).toBeGreaterThan(0);
    expect(size('sample', 'label')).toBe(first);
    expect(measureText).toHaveBeenCalledTimes(1);
    const wide = measureUi('long description', 1, 400, 16);
    expect(wide).toBeGreaterThan(0);
    expect(fitText('long description', wide, 1, 400, 16)).toBe('long description');
    const clipped = fitText('long description', wide / 2, 1, 400, 16);
    expect(clipped.endsWith('…')).toBe(true);
    expect(clipped.length).toBeLessThan('long description'.length);
  });
});
