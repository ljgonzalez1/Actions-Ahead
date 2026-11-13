import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

describe('accessible screen-reader announcements', () => {
  it('creates one polite live region and announces text on the next animation frame', async () => {
    vi.resetModules();
    const created: Array<Record<string, unknown>> = [];
    const appended: Array<Record<string, unknown>> = [];
    const frames: Array<() => void> = [];
    vi.stubGlobal('document', {
      createElement: () => {
        const attrs = new Map<string, string>();
        const element: Record<string, unknown> = {
          className: '', textContent: '', setAttribute: (k: string, v: string) => attrs.set(k, v), attrs,
        };
        created.push(element);
        return element;
      },
      body: { appendChild: (element: Record<string, unknown>) => appended.push(element) },
    });
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { frames.push(fn); return frames.length; });
    const { announce } = await import('../src/lib/announce.ts');
    announce('First');
    expect(created).toHaveLength(1);
    expect(appended).toHaveLength(1);
    expect(created[0]!.attrs).toEqual(new Map([['role', 'status'], ['aria-live', 'polite']]));
    expect(created[0]!.className).toBe('sr-only');
    expect(created[0]!.textContent).toBe('');
    frames.shift()!();
    expect(created[0]!.textContent).toBe('First');
    announce('Second');
    expect(created).toHaveLength(1);
    expect(created[0]!.textContent).toBe('');
    frames.shift()!();
    expect(created[0]!.textContent).toBe('Second');
  });
});
